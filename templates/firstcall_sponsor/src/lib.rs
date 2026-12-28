//! FirstCall Sponsor: pays the network fee of a new user's first call to a partner's component.
//!
//! One component is one campaign. An operator funds it, names one partner component and the methods it may call, and
//! signs single-use invites off chain. A user with an empty account puts `first_call` in the fee intent of their own
//! transaction. In that one call the sponsor checks the invite, calls the partner and pays the fee from its vault.
//!
//! - **No TARI reaches the user.** The vault has two exits: `pay_fee`, whose unspent part the engine returns to the
//!   vault, and `refund_expired`, which pays the registered operator account.
//! - **The fee and the partner call share one intent.** If the partner call fails, the fee intent fails, the network
//!   rejects the transaction, and neither the budget nor the invite changes.
//! - **One invite, one call; one key, one call.** Each success mints and burns a receipt for the invite id and one for
//!   the signer's key. A burnt receipt keeps its id, so a second mint of the same id fails.

use tari_template_lib::prelude::*;

custom_signature_domain!(InviteDomain, b"firstcall-sponsor.invite.v1");

/// The bytes an operator signs for an invite. The signature is also bound to the network and to the sponsor component
/// (`Verifiable::verify_for_component`), so an invite is worthless in any other campaign.
pub fn invite_message(
    invite_id: u64,
    campaign_id: u64,
    target_component: &ComponentAddress,
    target_method: &str,
    expiry_epoch: u64,
) -> Vec<u8> {
    let mut m = Vec::with_capacity(24 + 32 + target_method.len());
    m.extend_from_slice(&invite_id.to_le_bytes());
    m.extend_from_slice(&campaign_id.to_le_bytes());
    m.extend_from_slice(&expiry_epoch.to_le_bytes());
    m.extend_from_slice(target_component.as_bytes());
    // The only variable-length field, so it goes last.
    m.extend_from_slice(target_method.as_bytes());
    m
}

#[template]
mod sponsor {
    use super::*;

    pub struct FirstCallSponsor {
        funds: Vault,
        /// One non-fungible id per used invite (`u64`) and per sponsored key (`u256`). Minted and burnt at once.
        receipts: ResourceAddress,
        operator_key: RistrettoPublicKeyBytes,
        operator_account: ComponentAddress,
        campaign_id: u64,
        target_component: ComponentAddress,
        allowed_methods: Vec<String>,
        /// Keys disclosed as the operator's own. They can never be sponsored.
        excluded_keys: Vec<RistrettoPublicKeyBytes>,
        max_fee_per_call: Amount,
        epoch_cap: Amount,
        total_cap: Amount,
        expiry_epoch: u64,
        /// All TARI ever put in. Spent so far = `funded` - the vault balance, which counts the engine's fee refunds.
        funded: Amount,
        epoch: u64,
        spent_before_epoch: Amount,
        calls: u64,
    }

    impl FirstCallSponsor {
        /// Every setting is fixed for the life of the campaign.
        #[allow(clippy::too_many_arguments)]
        pub fn new(
            operator_key: RistrettoPublicKeyBytes,
            operator_account: ComponentAddress,
            campaign_id: u64,
            target_component: ComponentAddress,
            allowed_methods: Vec<String>,
            excluded_keys: Vec<RistrettoPublicKeyBytes>,
            max_fee_per_call: Amount,
            epoch_cap: Amount,
            total_cap: Amount,
            expiry_epoch: u64,
            funds: Bucket,
        ) -> Component<Self> {
            assert!(funds.resource_address() == TARI_TOKEN, "fund the campaign with TARI");
            assert!(!allowed_methods.is_empty(), "allow at least one method");
            assert!(max_fee_per_call.is_positive(), "max_fee_per_call must be positive");
            assert!(max_fee_per_call <= epoch_cap && epoch_cap <= total_cap, "caps must nest: call, epoch, total");
            assert!(expiry_epoch > Consensus::current_epoch(), "the campaign must expire in the future");
            let account_template = BuiltinTemplate::Account.address();
            assert!(
                ComponentManager::get(target_component).get_template_address() != account_template,
                "an account is not a partner component"
            );
            assert!(
                ComponentManager::get(operator_account).get_template_address() == account_template,
                "refunds must go to an account"
            );

            let alloc = CallerContext::allocate_component_address(None);
            let this = rule!(component(alloc.get_address()));
            let receipts = ResourceBuilder::non_fungible()
                .with_token_symbol("FIRSTCALL")
                .mintable(this.clone(), UpdateRule::Locked)
                .burnable(this, UpdateRule::Locked)
                .withdrawable(rule!(deny_all), UpdateRule::Locked)
                .with_owner_rule(OwnerRule::None)
                .disable_total_supply_tracking()
                .build();
            let operator_badge = NonFungibleAddress::from_public_key(operator_key);
            let funded = funds.amount();
            Component::new(Self {
                funds: Vault::from_bucket(funds),
                receipts,
                operator_key,
                operator_account,
                campaign_id,
                target_component,
                allowed_methods,
                excluded_keys,
                max_fee_per_call,
                epoch_cap,
                total_cap,
                expiry_epoch,
                funded,
                epoch: Consensus::current_epoch(),
                spent_before_epoch: Amount::zero(),
                calls: 0,
            })
            .with_address_allocation(alloc)
            .with_access_rules(
                AccessRules::new()
                    .method("first_call", rule!(allow_all))
                    .method("fund", rule!(allow_all))
                    .method("refund_expired", rule!(non_fungible(operator_badge)))
                    .default(rule!(deny_all)),
            )
            // No owner: nobody can change the rules or the state from outside, the operator included.
            .with_owner_rule(OwnerRule::None)
            .create()
        }

        /// Runs the invited partner call and pays up to `fee` of this transaction's fee. Only works in the fee intent.
        ///
        /// Returns what the partner returned. The transaction must put it in the user's account in the same intent.
        #[allow(clippy::too_many_arguments)]
        pub fn first_call(
            &mut self,
            invite_id: u64,
            campaign_id: u64,
            target_component: ComponentAddress,
            target_method: String,
            invite_expiry_epoch: u64,
            operator_sig: Signature<InviteDomain>,
            fee: Amount,
        ) -> Bucket {
            let epoch = Consensus::current_epoch();
            assert!(epoch <= self.expiry_epoch, "campaign expired");
            assert!(epoch <= invite_expiry_epoch, "invite expired");
            assert!(campaign_id == self.campaign_id, "invite is for another campaign");
            assert!(target_component == self.target_component, "target component is not registered");
            assert!(self.allowed_methods.contains(&target_method), "target method is not allowlisted");
            let message =
                invite_message(invite_id, campaign_id, &target_component, &target_method, invite_expiry_epoch);
            assert!(
                operator_sig.verify_for_component(&self.operator_key.into(), &message),
                "invalid operator signature"
            );

            let user = CallerContext::transaction_signer_public_key();
            assert!(user != self.operator_key && !self.excluded_keys.contains(&user), "signer is excluded");

            self.check_budget(epoch, fee);

            let receipts = ResourceManager::get(self.receipts);
            receipts.mint_non_fungible(NonFungibleId::from_u64(invite_id), &(), &()).burn();
            receipts.mint_non_fungible(NonFungibleId::from_public_key(user), &(), &()).burn();
            self.calls += 1;

            let returned: Bucket = ComponentManager::get(target_component).call(target_method.as_str(), args![]);
            assert!(returned.resource_address() != TARI_TOKEN, "a partner call may not return TARI");

            self.funds.pay_fee(fee);
            emit_event(
                "first_call",
                metadata!(
                    "campaign_id" => campaign_id.to_string(),
                    "invite_id" => invite_id.to_string(),
                    "user" => user.to_string(),
                    "target_component" => target_component.to_string(),
                    "target_method" => target_method,
                ),
            );
            returned
        }

        /// Adds TARI to the budget. Anyone may; it can only leave as fees or as the operator's refund.
        pub fn fund(&mut self, funds: Bucket) {
            assert!(Consensus::current_epoch() <= self.expiry_epoch, "campaign expired");
            self.funded += funds.amount();
            self.funds.deposit(funds);
        }

        /// After expiry, sends what is left to the operator account registered at creation. Operator only.
        pub fn refund_expired(&mut self) {
            assert!(Consensus::current_epoch() > self.expiry_epoch, "campaign has not expired");
            let rest = self.funds.withdraw_all();
            self.funded -= rest.amount();
            ComponentManager::get(self.operator_account).invoke("deposit", args![rest]);
        }

        /// Counts the whole `fee` against the caps. What the engine refunds is back in the vault by the next call.
        fn check_budget(&mut self, epoch: u64, fee: Amount) {
            assert!(fee.is_positive() && fee <= self.max_fee_per_call, "fee is over the per-call cap");
            let spent = self.funded - self.funds.balance();
            if epoch != self.epoch {
                self.epoch = epoch;
                self.spent_before_epoch = spent;
            }
            assert!(spent - self.spent_before_epoch + fee <= self.epoch_cap, "epoch cap reached");
            assert!(spent + fee <= self.total_cap, "total cap reached");
        }
    }
}
