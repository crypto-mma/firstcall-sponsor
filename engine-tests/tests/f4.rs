//! F4: can a sponsor component call a partner and pay the fee, both in the fee intent of a user whose account is empty?
//!
//! Every test runs the real Ootle engine (`tari_template_test_tooling` 0.57) with fees on. The happy path starts from
//! a key that has no account at all.

use std::{path::Path, process::Command, sync::LazyLock};

use ootle_byte_type::ToByteType;
use ootle_network::Network;
use tari_crypto::ristretto::RistrettoSecretKey;
use tari_engine::wasm::WasmModule;
use tari_engine_types::{
    commit_result::{ExecuteResult, RejectReason},
    hashing::hash_template_code,
    substate::SubstateId,
    virtual_substate::{VirtualSubstate, VirtualSubstateId},
};
use tari_ootle_common_types::{sign_template_message_schnorr, TemplateSignatureBinding};
use tari_ootle_transaction::{args, Transaction};
use tari_template_lib_types::{
    constants::TARI_TOKEN,
    crypto::{NoSignatureDomain, RistrettoPublicKeyBytes, Signature, SignaturePayload},
    Amount, ComponentAddress, NonFungibleAddress, ResourceAddress, VaultId,
};
use tari_template_test_tooling::{Package, TemplateTest};

/// `limits::FREE_COMPUTE_GRACE_POINTS`: what a fee intent may use before anything is paid.
const FEE_INTENT_LIMIT: u64 = 32_000_000;
const CAMPAIGN: u64 = 7;
const CHIPS_PER_CLAIM: u64 = 1_000_000_000;
const LABEL: &str = "demo desk";
const MAX_REQUESTS: u64 = 100;
const DOMAIN: &[u8] = b"firstcall-sponsor.invite.v1";

/// The binaries from `scripts/build-wasm.sh`, which are also the ones `tools/live` publishes. Built once per test run.
static TEMPLATES: LazyLock<Package> = LazyLock::new(|| {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let built = Command::new(root.join("scripts/build-wasm.sh")).status().expect("run scripts/build-wasm.sh");
    assert!(built.success(), "the templates did not build");
    let mut package = Package::builder();
    package.add_all_builtin_templates();
    for name in ["firstcall_sponsor", "partner_chips", "hostile_partner", "request_card_companion"] {
        let code = std::fs::read(root.join(format!("target/wasm/wasm32-unknown-unknown/release/{name}.wasm"))).unwrap();
        // `validate_and_load` applies the network's admission rules.
        let template = WasmModule::validate_and_load(&code).expect("the network would admit the template");
        package.add_loaded_template(hash_template_code(&code), template);
    }
    package.build()
});

#[derive(Clone, Copy, PartialEq)]
enum Partner {
    Chips,
    Hostile,
    RequestCard,
}

#[derive(Clone)]
struct Config {
    max_fee: u64,
    epoch_cap: u64,
    total_cap: u64,
    expiry: u64,
    fund: u64,
    methods: Vec<String>,
    partner: Partner,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            max_fee: 20_000,
            epoch_cap: 1_000_000,
            total_cap: 10_000_000,
            expiry: 10,
            fund: 5_000_000,
            methods: vec!["claim".into()],
            partner: Partner::Chips,
        }
    }
}

#[derive(Clone)]
struct Invite {
    id: u64,
    campaign: u64,
    target: ComponentAddress,
    method: String,
    expiry: u64,
    sig: SignaturePayload,
}

impl Invite {
    fn signature(&self) -> Signature<NoSignatureDomain> {
        self.sig.clone().into()
    }
}

struct User {
    pk: RistrettoPublicKeyBytes,
    key: RistrettoSecretKey,
}

struct Campaign {
    test: TemplateTest,
    sponsor: ComponentAddress,
    vault: VaultId,
    partner: ComponentAddress,
    item: ResourceAddress,
    op_account: ComponentAddress,
    op_key: RistrettoSecretKey,
    op_proof: NonFungibleAddress,
    cfg: Config,
}

impl Campaign {
    fn new(cfg: Config) -> Self {
        let mut test = TemplateTest::from_package(TEMPLATES.clone());
        test.bootstrap_state();
        // The two rates where the network's table (`tari_ootle_app_utilities::fee_tables`) differs from the harness's.
        let mut fees = test.fee_table().clone();
        fees.per_template_load_cost_unit = 10;
        fees.per_substate_create_cost = 250;
        test.set_fee_table(fees);
        let (op_account, op_proof, op_key) = test.create_funded_account();
        let op_pk = op_proof_key(&op_key);

        let deploy = match cfg.partner {
            Partner::Hostile => {
                let template = test.get_template_address("HostilePartner");
                test.transaction()
                    .call_method(op_account, "withdraw", args![TARI_TOKEN, Amount::from(100u64)])
                    .put_last_instruction_output_on_workspace("tari")
                    .call_function(template, "new", args![Workspace("tari")])
            }
            Partner::Chips => {
                let template = test.get_template_address("OotlebookChips");
                test.transaction().call_function(template, "new", args![Amount::from(CHIPS_PER_CLAIM), 1_000u64])
            }
            Partner::RequestCard => {
                let template = test.get_template_address("RequestCardCompanion");
                test.transaction().call_function(template, "new", args![LABEL, MAX_REQUESTS])
            }
        };
        test.execute_expect_success(deploy.build_and_seal(&op_key), vec![op_proof.clone()]);
        let partner = created_component(&test);
        // Component state is an array in field order.
        let item = test.extract_component_value(partner, if cfg.partner == Partner::Hostile { "1" } else { "0" });

        let template = test.get_template_address("FirstCallSponsor");
        let tx = test
            .transaction()
            .call_method(op_account, "withdraw", args![TARI_TOKEN, Amount::from(cfg.fund)])
            .put_last_instruction_output_on_workspace("funds")
            .call_function(
                template,
                "new",
                args![
                    op_pk,
                    op_account,
                    CAMPAIGN,
                    partner,
                    cfg.methods.clone(),
                    Vec::<RistrettoPublicKeyBytes>::new(),
                    Amount::from(cfg.max_fee),
                    Amount::from(cfg.epoch_cap),
                    Amount::from(cfg.total_cap),
                    cfg.expiry,
                    Workspace("funds")
                ],
            )
            .build_and_seal(&op_key);
        test.execute_expect_success(tx, vec![op_proof.clone()]);
        let sponsor = created_component(&test);
        let vault = test.extract_component_value(sponsor, "0");
        test.enable_fees();
        Self { test, sponsor, vault, partner, item, op_account, op_key, op_proof, cfg }
    }

    fn user(&mut self, seed: u8) -> User {
        let (key, pk) = self.test.new_key_pair(seed);
        User { pk: pk.to_byte_type(), key }
    }

    fn set_epoch(&mut self, epoch: u64) {
        self.test.set_virtual_substate(VirtualSubstateId::CurrentEpoch, VirtualSubstate::CurrentEpoch(epoch));
    }

    fn sign(&self, id: u64, campaign: u64, target: ComponentAddress, method: &str, expiry: u64) -> Invite {
        let message = firstcall_sponsor::invite_message(id, campaign, &target, method, expiry);
        let binding = TemplateSignatureBinding::component(Network::LocalNet, self.sponsor);
        let sig = sign_template_message_schnorr(&self.op_key, &binding, DOMAIN, &message).into();
        Invite { id, campaign, target, method: method.into(), expiry, sig }
    }

    fn invite(&self, id: u64) -> Invite {
        self.sign(id, CAMPAIGN, self.partner, &self.cfg.methods[0], 10)
    }

    /// The user's transaction: create the account, take the sponsored call, keep what the partner returned.
    fn first_call_tx(&self, user: &User, invite: &Invite, fee: u64, extra_main: usize) -> Transaction {
        let i = invite.clone();
        let mut tx = self.test.transaction().with_fee_instructions_builder(|b| {
            b.create_account(user.pk)
                .put_last_instruction_output_on_workspace("account")
                .call_method(
                    self.sponsor,
                    "first_call",
                    args![i.id, i.campaign, i.target, i.method, i.expiry, i.signature(), Amount::from(fee)],
                )
                .put_last_instruction_output_on_workspace("item")
                .call_method("account", "deposit", args![Workspace("item")])
        });
        for _ in 0..extra_main {
            let chips = self.test.get_template_address("OotlebookChips");
            tx = tx.call_function(chips, "new", args![Amount::from(1u64), 1u64]);
        }
        tx.build_and_seal(&user.key)
    }

    fn first_call(&mut self, user: &User, invite: &Invite) -> ExecuteResult {
        let tx = self.first_call_tx(user, invite, self.cfg.max_fee, 0);
        self.test.execute_expect_success(tx, vec![])
    }

    /// Runs a first call that must be rejected as a whole, and checks that nothing at all would be stored.
    #[track_caller]
    fn refused(&mut self, user: &User, invite: &Invite, fee: u64, expected: &str) -> RejectReason {
        let tx = self.first_call_tx(user, invite, fee, 0);
        self.refused_tx(tx, expected)
    }

    #[track_caller]
    fn refused_tx(&mut self, tx: Transaction, expected: &str) -> RejectReason {
        let before = self.budget();
        let result = self.test.execute_and_commit_on_success(tx, vec![]);
        assert!(result.finalize.result.any_accept().is_none(), "a refused first call must leave no diff");
        let reason = result.expect_failure().clone();
        assert!(reason.to_string().contains(expected), "expected {expected:?}, got: {reason}");
        assert_eq!(self.budget(), before, "a refused first call must not touch the budget");
        reason
    }

    fn budget(&self) -> Amount {
        self.test.read_only_state_store().get_vault(&self.vault).unwrap().balance()
    }

    fn calls(&self) -> u64 {
        self.test.extract_component_value(self.sponsor, "15")
    }

    fn balance(&mut self, user: &User, resource: ResourceAddress) -> Amount {
        let account = self.account_of(user);
        self.test.disable_fees();
        let balance = self.test.call_method(account, "balance", args![resource], vec![]);
        self.test.enable_fees();
        balance
    }

    fn account_of(&self, user: &User) -> ComponentAddress {
        tari_engine_types::component::derive_component_address_from_public_key(
            &tari_template_lib_types::TemplateAddress::from_array([0; 32]),
            &user.pk,
        )
    }

    fn refund_tx(&self, key: &RistrettoSecretKey) -> Transaction {
        self.test.transaction().call_method(self.sponsor, "refund_expired", args![]).build_and_seal(key)
    }
}

fn op_proof_key(key: &RistrettoSecretKey) -> RistrettoPublicKeyBytes {
    use tari_crypto::{keys::PublicKey, ristretto::RistrettoPublicKey};
    RistrettoPublicKey::from_secret_key(key).to_byte_type()
}

fn created_component(test: &TemplateTest) -> ComponentAddress {
    *test.return_values().iter().rev().find_map(|v| v.component_addresses().first()).expect("a component was returned")
}

fn upped(result: &ExecuteResult) -> Vec<SubstateId> {
    let receipt = result.finalize.get_transaction_receipt().expect("receipt");
    receipt.diff_summary.upped.iter().map(|u| u.substate_id.clone()).collect()
}

// (1) and (8)
#[test]
fn a_key_with_no_account_and_no_tari_makes_its_first_partner_call() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let account = c.account_of(&user);
    assert!(c.test.read_only_state_store().get_component(account).is_err(), "the account must not exist yet");
    let before = c.budget();

    let result = c.first_call(&user, &c.invite(1));

    let points = c.test.last_execution_points();
    let fees = result.finalize.fee_receipt.clone();
    println!(
        "COMPUTE first_call wasm={} native={} total={} limit={FEE_INTENT_LIMIT}",
        points.wasm,
        points.native,
        points.total()
    );
    println!("FEE first_call paid={} offered={}", fees.total_fees_paid(), c.cfg.max_fee);
    assert!(points.total() < FEE_INTENT_LIMIT, "{} points", points.total());

    // The partner changed state, and the public receipt says so.
    let ups = upped(&result);
    assert!(ups.contains(&SubstateId::from(c.partner)), "receipt must list the partner: {ups:?}");
    assert!(ups.contains(&SubstateId::from(c.sponsor)));
    assert_eq!(c.test.extract_component_value::<u64>(c.partner, "5"), 1, "claims_in_epoch");

    // The sponsor paid exactly the network fee, all of it.
    assert!(fees.is_paid_in_full());
    assert_eq!(before - c.budget(), Amount::from(fees.total_fees_paid()));
    assert_eq!(c.calls(), 1);

    // The user holds the partner's item and no TARI.
    assert_eq!(c.balance(&user, c.item), Amount::from(CHIPS_PER_CLAIM));
    assert_eq!(c.balance(&user, TARI_TOKEN), Amount::zero());
}

#[test]
fn an_account_that_exists_but_is_empty_works_too() {
    let mut c = Campaign::new(Config::default());
    let (_, proof, key) = c.test.create_empty_account();
    let user = User { pk: op_proof_key(&key), key };
    let _ = proof;
    c.first_call(&user, &c.invite(1));
    assert_eq!(c.balance(&user, TARI_TOKEN), Amount::zero());
}

#[test]
fn the_partner_sees_the_users_key_through_the_sponsor() {
    let mut c =
        Campaign::new(Config { partner: Partner::Hostile, methods: vec!["record_signer".into()], ..Config::default() });
    let user = c.user(101);
    c.first_call(&user, &c.invite(1));
    let seen: RistrettoPublicKeyBytes = c.test.extract_component_value(c.partner, "2");
    assert_eq!(seen, user.pk);
}

// (2)
#[test]
fn a_used_invite_is_refused_for_another_user() {
    let mut c = Campaign::new(Config::default());
    let (a, b) = (c.user(101), c.user(102));
    let invite = c.invite(1);
    c.first_call(&a, &invite);
    c.refused(&b, &invite, 20_000, "Duplicate NFT token id: u64_1");
    // The same user is fine with an invite of their own, so it was the invite that failed.
    let own = c.invite(2);
    c.first_call(&b, &own);
}

// (3)
#[test]
fn the_same_user_is_refused_a_second_invite() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    c.first_call(&user, &c.invite(1));
    let second = c.invite(2);
    c.refused(&user, &second, 20_000, "Duplicate NFT token id: uuid_");
    assert_eq!(c.calls(), 1);
    // Invite 2 was not used up.
    let other = c.user(102);
    c.first_call(&other, &second);
}

// (4)
#[test]
fn an_unregistered_target_component_is_refused_even_if_the_operator_signed_it() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let invite = c.sign(1, CAMPAIGN, c.op_account, "claim", 10);
    c.refused(&user, &invite, 20_000, "target component is not registered");
}

#[test]
fn a_method_off_the_allowlist_is_refused_even_if_the_operator_signed_it() {
    let mut c =
        Campaign::new(Config { partner: Partner::Hostile, methods: vec!["record_signer".into()], ..Config::default() });
    let user = c.user(101);
    let invite = c.sign(1, CAMPAIGN, c.partner, "read_only", 10);
    c.refused(&user, &invite, 20_000, "target method is not allowlisted");
}

#[test]
fn an_altered_or_foreign_invite_is_refused() {
    let mut c = Campaign::new(Config {
        partner: Partner::Hostile,
        methods: vec!["record_signer".into(), "read_only".into()],
        ..Config::default()
    });
    let user = c.user(101);
    let bad = "invalid operator signature";

    let good = c.invite(1);
    c.refused(&user, &Invite { id: 2, ..good.clone() }, 20_000, bad);
    c.refused(&user, &Invite { method: "read_only".into(), ..good.clone() }, 20_000, bad);
    c.refused(&user, &Invite { expiry: 11, ..good.clone() }, 20_000, bad);
    c.refused(&user, &Invite { campaign: 8, ..good.clone() }, 20_000, "another campaign");

    // Signed by someone else.
    let stranger = c.user(150).key;
    let real = std::mem::replace(&mut c.op_key, stranger);
    let forged = c.invite(1);
    c.op_key = real;
    c.refused(&user, &forged, 20_000, bad);

    // Signed by the operator for another sponsor component.
    let partner = c.partner;
    let sponsor = std::mem::replace(&mut c.sponsor, partner);
    let elsewhere = c.invite(1);
    c.sponsor = sponsor;
    c.refused(&user, &elsewhere, 20_000, bad);

    c.first_call(&user, &good);
}

#[test]
fn the_operator_cannot_sponsor_itself() {
    let mut c = Campaign::new(Config::default());
    let operator = User { pk: op_proof_key(&c.op_key), key: c.op_key.clone() };
    let invite = c.invite(1);
    // The operator's account exists, so its transaction must not create one.
    let tx = c
        .test
        .transaction()
        .with_fee_instructions_builder(|b| {
            b.call_method(
                c.sponsor,
                "first_call",
                args![1u64, CAMPAIGN, c.partner, "claim", 10u64, invite.signature(), Amount::from(20_000u64)],
            )
            .put_last_instruction_output_on_workspace("item")
            .call_method(c.op_account, "deposit", args![Workspace("item")])
        })
        .build_and_seal(&operator.key);
    c.refused_tx(tx, "signer is excluded");
}

// (5)
#[test]
fn an_expired_invite_is_refused() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let invite = c.sign(1, CAMPAIGN, c.partner, "claim", 3);
    c.set_epoch(4);
    c.refused(&user, &invite, 20_000, "invite expired");
    c.set_epoch(3);
    c.first_call(&user, &invite);
}

#[test]
fn an_expired_campaign_is_refused() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let invite = c.sign(1, CAMPAIGN, c.partner, "claim", 99);
    c.set_epoch(11);
    c.refused(&user, &invite, 20_000, "campaign expired");
}

// (6)
#[test]
fn a_fee_over_the_per_call_cap_is_refused() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let invite = c.invite(1);
    c.refused(&user, &invite, 20_001, "per-call cap");
    c.refused(&user, &invite, 0, "per-call cap");
}

#[test]
fn the_epoch_cap_holds_and_resets_with_the_epoch() {
    let mut c = Campaign::new(Config { epoch_cap: 20_000, ..Config::default() });
    let (a, b) = (c.user(101), c.user(102));
    c.first_call(&a, &c.invite(1));
    let second = c.invite(2);
    c.refused(&b, &second, 20_000, "epoch cap");
    c.set_epoch(1);
    c.first_call(&b, &second);
}

#[test]
fn the_total_cap_holds_across_epochs() {
    let mut c = Campaign::new(Config { epoch_cap: 20_000, total_cap: 20_000, ..Config::default() });
    let (a, b) = (c.user(101), c.user(102));
    c.first_call(&a, &c.invite(1));
    c.set_epoch(1);
    let second = c.invite(2);
    c.refused(&b, &second, 20_000, "total cap");
}

// (7)
#[test]
fn only_the_operator_gets_the_refund_and_only_after_expiry() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    c.first_call(&user, &c.invite(1));
    let left = c.budget();
    assert!(left.is_positive());
    c.test.disable_fees();

    c.set_epoch(10);
    let tx = c.refund_tx(&c.op_key);
    let reason = c.test.execute_expect_failure(tx, vec![c.op_proof.clone()]).to_string();
    assert!(reason.contains("campaign has not expired"), "{reason}");

    c.set_epoch(11);
    let tx = c.refund_tx(&user.key);
    let reason = c.test.execute_expect_failure(tx, vec![]).to_string();
    println!("REFUND by a non-operator: {reason}");
    assert!(reason.to_lowercase().contains("denied"), "{reason}");
    assert_eq!(c.budget(), left);

    let before: Amount = c.test.call_method(c.op_account, "balance", args![TARI_TOKEN], vec![]);
    let tx = c.refund_tx(&c.op_key);
    c.test.execute_expect_success(tx, vec![c.op_proof.clone()]);
    let after: Amount = c.test.call_method(c.op_account, "balance", args![TARI_TOKEN], vec![]);
    assert_eq!(after - before, left);
    assert_eq!(c.budget(), Amount::zero());
}

// The engine rules the design leans on.
#[test]
fn a_failing_partner_leaves_the_budget_and_the_invite_untouched() {
    let mut c = Campaign::new(Config {
        partner: Partner::Hostile,
        methods: vec!["fail".into(), "record_signer".into()],
        ..Config::default()
    });
    let user = c.user(101);
    let failing = c.invite(1);
    c.refused(&user, &failing, 20_000, "partner refused");
    assert_eq!(c.calls(), 0);
    // Invite 1 and the user are both still unused.
    let retry = c.sign(1, CAMPAIGN, c.partner, "record_signer", 10);
    c.first_call(&user, &retry);
}

#[test]
fn a_partner_cannot_pass_tari_through_the_sponsor() {
    let mut c =
        Campaign::new(Config { partner: Partner::Hostile, methods: vec!["give_tari".into()], ..Config::default() });
    let user = c.user(101);
    let invite = c.invite(1);
    c.refused(&user, &invite, 20_000, "may not return TARI");
}

#[test]
fn a_partner_over_the_free_compute_limit_is_refused() {
    let mut c = Campaign::new(Config { partner: Partner::Hostile, methods: vec!["spin".into()], ..Config::default() });
    let user = c.user(101);
    let invite = c.invite(1);
    let reason = c.refused(&user, &invite, 20_000, "");
    println!("OVER LIMIT: {reason}");
    assert!(reason.to_string().contains("compute"), "{reason}");
}

#[test]
fn the_sponsor_does_not_pay_from_the_main_intent() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let i = c.invite(1);
    let before = c.budget();
    // The user's own account pays the fee intent, so the main intent is reached.
    let (payer, payer_proof, payer_key) = c.test.create_funded_account();
    let _ = payer_proof;
    let tx = c
        .test
        .transaction()
        .pay_fee_from_component(payer, Amount::from(20_000u64))
        .create_account(user.pk)
        .put_last_instruction_output_on_workspace("account")
        .call_method(
            c.sponsor,
            "first_call",
            args![i.id, i.campaign, i.target, i.method, i.expiry, i.signature(), Amount::from(20_000u64)],
        )
        .put_last_instruction_output_on_workspace("item")
        .call_method("account", "deposit", args![Workspace("item")])
        .build_and_seal(&payer_key);
    let result = c.test.execute_and_commit_on_success(tx, vec![]);
    let reason = result.expect_failure().to_string();
    println!("MAIN INTENT: {reason}");
    assert!(reason.contains("main intent") || reason.contains("FeePaymentInMainIntent"), "{reason}");
    assert_eq!(c.budget(), before);
}

#[test]
fn appended_main_instructions_cost_the_sponsor_at_most_the_offered_fee() {
    let mut c = Campaign::new(Config::default());
    let user = c.user(101);
    let before = c.budget();
    let tx = c.first_call_tx(&user, &c.invite(1), 20_000, 12);
    let result = c.test.execute_and_commit_on_success(tx, vec![]);
    let spent = before - c.budget();
    println!("APPENDED MAIN: full_accept={} spent={spent}", result.finalize.result.is_accept());
    assert!(spent.is_positive() && spent <= Amount::from(20_000u64), "spent {spent}");
    // The first call itself still stands: the fee intent had committed.
    assert_eq!(c.calls(), 1);
    assert_eq!(c.balance(&user, TARI_TOKEN), Amount::zero());
}

#[test]
fn a_read_only_partner_call_is_missing_from_the_receipt() {
    let mut c =
        Campaign::new(Config { partner: Partner::Hostile, methods: vec!["read_only".into()], ..Config::default() });
    let user = c.user(101);
    let result = c.first_call(&user, &c.invite(1));
    let ups = upped(&result);
    assert!(!ups.contains(&SubstateId::from(c.partner)), "an unchanged partner must not be listed: {ups:?}");
}

// The request-card companion.
fn request_card_campaign() -> Campaign {
    Campaign::new(Config { partner: Partner::RequestCard, methods: vec!["request_slot".into()], ..Config::default() })
}

impl Campaign {
    /// What the companion's read-only methods answer: the count, and whether `user` has asked.
    fn requests(&mut self, user: &User) -> (u64, bool) {
        self.test.disable_fees();
        let count = self.test.call_method(self.partner, "request_count", args![], vec![]);
        let asked = self.test.call_method(self.partner, "has_requested", args![user.pk], vec![]);
        self.test.enable_fees();
        (count, asked)
    }
}

#[test]
fn a_key_with_no_account_and_no_tari_gets_a_request_card() {
    let mut c = request_card_campaign();
    let user = c.user(101);
    let account = c.account_of(&user);
    assert!(c.test.read_only_state_store().get_component(account).is_err(), "the account must not exist yet");
    assert_eq!(c.requests(&user), (0, false));
    let before = c.budget();

    let result = c.first_call(&user, &c.invite(1));

    let fees = result.finalize.fee_receipt.clone();
    println!("REQUEST SLOT compute={} fee={}", c.test.last_execution_points().total(), fees.total_fees_paid());
    assert_eq!(before - c.budget(), Amount::from(fees.total_fees_paid()));
    assert!(fees.is_paid_in_full());
    assert!(upped(&result).contains(&SubstateId::from(c.partner)), "the companion must be in the receipt");
    assert_eq!(c.requests(&user), (1, true));

    // The account holds one vault, and the card is in it.
    let store = c.test.read_only_state_store();
    let state = store.get_component(account).unwrap().body.to_indexed_well_known_types().unwrap();
    let vaults: Vec<_> = state.referenced_substates().filter(|s| s.is_vault()).collect();
    assert_eq!(vaults.len(), 1, "{vaults:?}");
    assert_eq!(c.balance(&user, c.item), Amount::from(1u64));
    assert_eq!(c.balance(&user, TARI_TOKEN), Amount::zero());
}

#[test]
fn a_second_request_by_the_same_key_is_refused() {
    let mut c = request_card_campaign();
    let (user, other) = (c.user(101), c.user(102));
    c.first_call(&user, &c.invite(1));
    // In the same campaign the sponsor refuses first.
    let second = c.invite(2);
    c.refused(&user, &second, 20_000, "Duplicate NFT token id: uuid_");

    // The key pays for itself, so only the companion can refuse.
    let (account, _, key) = c.test.create_funded_account();
    let payer = User { pk: op_proof_key(&key), key };
    let request = |c: &Campaign| {
        c.test
            .transaction()
            .pay_fee_from_component(account, Amount::from(20_000u64))
            .call_method(c.partner, "request_slot", args![])
            .put_last_instruction_output_on_workspace("card")
            .call_method(account, "deposit", args![Workspace("card")])
            .build_and_seal(&payer.key)
    };
    let tx = request(&c);
    c.test.execute_expect_success(tx, vec![]);
    let tx = request(&c);
    let reason = c.test.execute_and_commit_on_success(tx, vec![]).expect_failure().to_string();
    assert!(reason.contains("this key already has a request card"), "{reason}");

    assert_eq!(c.requests(&payer), (2, true));
    assert_eq!(c.requests(&other), (2, false));
}

#[test]
fn the_companion_getters_match_the_requests() {
    let mut c = request_card_campaign();
    let (a, b, never) = (c.user(101), c.user(102), c.user(103));
    c.first_call(&a, &c.invite(1));
    assert_eq!(c.requests(&b), (1, false));
    c.first_call(&b, &c.invite(2));
    assert_eq!(c.requests(&a), (2, true));
    assert_eq!(c.requests(&b), (2, true));
    assert_eq!(c.requests(&never), (2, false));
    c.test.disable_fees();
    assert_eq!(c.test.call_method::<String>(c.partner, "target_label", args![], vec![]), LABEL);
}
