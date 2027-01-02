//! Runs a campaign on the Esmeralda testnet. One command is one transaction. The network is fixed: this tool cannot
//! sign for mainnet.
//!
//! Secret keys are created on first use, as `$FIRSTCALL_KEYS/<name>`, and never printed.

use std::{env, fs, io::Write, os::unix::fs::OpenOptionsExt, path::PathBuf, str::FromStr, time::Duration};

use anyhow::{anyhow, bail, Context, Result};
use ootle_byte_type::{FromByteType, ToByteType};
use ootle_network::Network;
use tari_crypto::{
    keys::PublicKey as _,
    ristretto::{RistrettoPublicKey, RistrettoSecretKey},
    tari_utilities::hex::Hex,
};
use tari_engine_types::{
    commit_result::ExecuteResult, component::derive_component_address_from_public_key,
    confidential::MinotariBurnClaimProof, substate::SubstateId,
};
use tari_indexer_client::{
    rest_api_client::IndexerRestApiClient,
    types::{
        GetSubstateRequest, GetTransactionResultRequest, IndexerTransactionFinalizedResult, SubmitTransactionRequest,
    },
};
use tari_ootle_common_types::{
    crypto::create_key_pair, sign_template_message_schnorr, Epoch, TemplateSignatureBinding,
};
use tari_ootle_transaction::{args, Transaction, TransactionBuilder, TransactionEnvelope};
use tari_ootle_wallet_crypto::kdfs::burn_claim_stealth_secret;
use tari_template_lib_types::{
    constants::{TARI, TARI_TOKEN, XTR_FAUCET_CLAIM_RESOURCE_ADDRESS, XTR_FAUCET_COMPONENT_ADDRESS},
    crypto::{NoSignatureDomain, RistrettoPublicKeyBytes, Signature},
    Amount, ComponentAddress, NonFungibleAddress, NonFungibleId, TemplateAddress,
};

const INDEXER: &str = "https://ootle-indexer-a.tari.com";
const DOMAIN: &[u8] = b"firstcall-sponsor.invite.v1";
const CAMPAIGN: u64 = 7;
/// What a payer offers for its own transactions. The unused part comes back.
const OWN_FEE: u64 = 6 * TARI;

const USAGE: &str = "usage: live <command>
  account  <key>                                       print the key's public key and account
  claim-burn <key> <proof.json>                        turn a Minotari Esmeralda burn into tTARI in the key's account
  faucet   <key>                                       take the testnet faucet's 1,000 tTARI
  publish  <key> <file.wasm>                           publish a template
  partner  <key> <template>                            create an OotlebookChips partner
  request-card <key> <template> <label> <max requests> create a request-card companion
  campaign <key> <sponsor template> <partner> <max fee> <epochs> [method=M] [excluded key]...
  first-call <user key> <operator key> <sponsor> <partner> <invite id> <fee> [method=M] [valid-epochs=N] [append=TEMPLATE] [signer=KEY] [declare=invite|user|both]
  claim    <key> <partner>                             call the partner without a sponsor
  transfer <key> <to key> <microtari>                  plain TARI transfer, creating the account if needed
  refund   <key> <sponsor>";

struct Key {
    secret: RistrettoSecretKey,
    public: RistrettoPublicKeyBytes,
    account: ComponentAddress,
}

fn key(name: &str) -> Result<Key> {
    let dir = PathBuf::from(env::var("FIRSTCALL_KEYS").context("set FIRSTCALL_KEYS to a directory outside the repo")?);
    let path = dir.join(name);
    if !path.exists() {
        fs::create_dir_all(&dir)?;
        let (secret, _) = create_key_pair();
        let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path)?;
        file.write_all(secret.to_hex().as_bytes())?;
    }
    let secret =
        RistrettoSecretKey::from_hex(fs::read_to_string(&path)?.trim()).map_err(|_| anyhow!("bad key file {name}"))?;
    let public = RistrettoPublicKey::from_secret_key(&secret).to_byte_type();
    let account = derive_component_address_from_public_key(&TemplateAddress::from_array([0; 32]), &public);
    Ok(Key { secret, public, account })
}

struct Live {
    client: IndexerRestApiClient,
    epoch: u64,
}

impl Live {
    fn tx(&self) -> TransactionBuilder {
        Transaction::builder(Network::Esmeralda, Epoch(self.epoch + 20)).add_input(SubstateId::from(TARI_TOKEN))
    }

    /// A component and the vaults and resources its state names.
    async fn with_state(&self, id: ComponentAddress) -> Result<Vec<SubstateId>> {
        let id = SubstateId::from(id);
        let request = GetSubstateRequest { version: None, local_search_only: false, include_proof: false };
        let value = self.client.get_substate(&id, request).await.with_context(|| format!("read {id}"))?;
        let value = value.into_substate_value().context("the component is down")?.decode()?;
        let component = value.into_component().context("not a component")?;
        let state = component.body.to_indexed_well_known_types()?;
        let mut ids: Vec<_> = state.referenced_substates().filter(|s| s.is_vault() || s.is_resource()).collect();
        ids.push(id);
        Ok(ids)
    }

    /// Submits, waits for the network's decision and prints it.
    async fn submit(&self, tx: Transaction) -> Result<ExecuteResult> {
        let transaction = TransactionEnvelope::encode(tx)?;
        let id = self.client.submit_transaction(SubmitTransactionRequest { transaction }).await?.transaction_id;
        println!("tx {id}");
        for _ in 0..90 {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let request = GetTransactionResultRequest { transaction_id: id, include_proof: false };
            let result = match self.client.get_transaction_result(request).await {
                Ok(response) => response.result,
                Err(e) if e.to_string().contains("404") => continue,
                Err(e) => return Err(e.into()),
            };
            match result {
                IndexerTransactionFinalizedResult::Pending => {}
                IndexerTransactionFinalizedResult::Rejected { details, .. } => bail!("not sequenced: {details}"),
                IndexerTransactionFinalizedResult::Finalized {
                    final_decision,
                    execution_result,
                    abort_details,
                    ..
                } => {
                    println!("decision {final_decision:?}");
                    if let Some(details) = abort_details {
                        println!("abort {details}");
                    }
                    let result = execution_result.context("no execution result")?.decode()?;
                    report(&result);
                    return Ok(result);
                }
            }
        }
        bail!("no decision after 180 s");
    }
}

fn report(result: &ExecuteResult) {
    println!(
        "compute wasm={} native={} total={}",
        result.wasm_execution_points,
        result.native_execution_points,
        result.total_execution_points()
    );
    let fees = &result.finalize.fee_receipt;
    println!("fee charged={} paid={}", fees.total_fees_charged(), fees.total_fees_paid());
    if let Some(reason) = result.finalize.result.any_reject() {
        println!("reject {reason}");
    }
    if let Some(diff) = result.finalize.any_accept() {
        for (id, _) in diff.up_iter() {
            println!("up {id}");
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let argv: Vec<String> = env::args().skip(1).collect();
    let a: Vec<&str> = argv.iter().map(String::as_str).collect();
    let client = IndexerRestApiClient::connect(INDEXER)?;
    let info = client.get_network_info().await?;
    let live = Live { epoch: info.epoch.0, client };
    println!("epoch {}", live.epoch);

    match a.as_slice() {
        ["account", name] => {
            let k = key(name)?;
            println!("public {}\naccount {}", k.public, k.account);
        }
        ["claim-burn", name, file] => {
            let k = key(name)?;
            #[derive(serde::Deserialize)]
            struct ProofFile {
                claim_proof: MinotariBurnClaimProof,
            }
            let ProofFile { claim_proof } = serde_json::from_slice(&fs::read(file)?)?;
            let nonce: RistrettoPublicKey = claim_proof
                .output
                .sender_offset_public_key
                .try_from_byte_type()
                .map_err(|_| anyhow!("bad sender offset public key"))?;
            // The burn names a one-time key as its claimant, and that key has to sign as well.
            let claimant = burn_claim_stealth_secret(&k.secret, &nonce);
            let tx = live
                .tx()
                .with_fee_instructions_builder(|b| {
                    b.claim_burn(claim_proof)
                        .put_last_instruction_output_on_workspace("burnt")
                        .create_account(k.public)
                        .put_last_instruction_output_on_workspace("account")
                        .call_method("account", "deposit", args![Workspace("burnt")])
                        .call_method("account", "pay_fee", args![Amount::from(OWN_FEE)])
                })
                .build_unsigned()
                .authorize(&k.public, [&claimant])
                .seal(&k.secret);
            live.submit(tx).await?;
        }
        ["faucet", name] => {
            let k = key(name)?;
            let tx = live
                .tx()
                .with_unversioned_inputs(live.with_state(XTR_FAUCET_COMPONENT_ADDRESS).await?)
                .add_input(SubstateId::from(XTR_FAUCET_CLAIM_RESOURCE_ADDRESS))
                .with_fee_instructions_builder(|b| {
                    b.create_account(k.public)
                        .put_last_instruction_output_on_workspace("account")
                        .call_method(XTR_FAUCET_COMPONENT_ADDRESS, "take", args![Workspace("account")])
                        .call_method("account", "pay_fee", args![Amount::from(100_000u64)])
                });
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["publish", name, file] => {
            let k = key(name)?;
            let code = fs::read(file)?;
            println!("code hash {}", tari_engine_types::hashing::hash_template_code(&code));
            let tx = own(&live, &k).await?.publish_template(code);
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["partner", name, template] => {
            let k = key(name)?;
            let args = args![Amount::from(1_000_000_000u64), 1_000u64];
            let tx = own(&live, &k).await?.call_function(TemplateAddress::from_str(template)?, "new", args);
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["request-card", name, template, label, max_requests] => {
            let k = key(name)?;
            let args = args![*label, max_requests.parse::<u64>()?];
            let tx = own(&live, &k).await?.call_function(TemplateAddress::from_str(template)?, "new", args);
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["campaign", name, template, partner, max_fee, epochs, rest @ ..] => {
            let k = key(name)?;
            let (method, excluded) = match rest {
                [first, excluded @ ..] if first.starts_with("method=") => (&first["method=".len()..], excluded),
                excluded => ("claim", excluded),
            };
            let max_fee: u64 = max_fee.parse()?;
            let excluded = excluded.iter().map(|n| Ok(key(n)?.public)).collect::<Result<Vec<_>>>()?;
            let partner = ComponentAddress::from_str(partner)?;
            let fund = Amount::from(5 * TARI);
            let tx = own(&live, &k)
                .await?
                .add_input(SubstateId::from(partner))
                .call_method(k.account, "withdraw", args![TARI_TOKEN, fund])
                .put_last_instruction_output_on_workspace("funds")
                .call_function(
                    TemplateAddress::from_str(template)?,
                    "new",
                    args![
                        k.public,
                        k.account,
                        CAMPAIGN,
                        partner,
                        vec![method.to_string()],
                        excluded,
                        Amount::from(max_fee),
                        Amount::from(TARI),
                        Amount::from(4 * TARI),
                        live.epoch + epochs.parse::<u64>()?,
                        Workspace("funds")
                    ],
                );
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["first-call", user, operator, sponsor, partner, invite, fee, options @ ..] => {
            let option = |name: &str| options.iter().find_map(|o| o.strip_prefix(name)?.strip_prefix('='));
            let (user, operator) = (key(user)?, key(option("signer").unwrap_or(operator))?);
            let (sponsor, partner) = (ComponentAddress::from_str(sponsor)?, ComponentAddress::from_str(partner)?);
            let (invite, fee): (u64, u64) = (invite.parse()?, fee.parse()?);
            let method = option("method").unwrap_or("claim").to_string();
            let expiry = live.epoch.saturating_add_signed(option("valid-epochs").unwrap_or("20").parse()?);

            let message = firstcall_sponsor::invite_message(invite, CAMPAIGN, &partner, &method, expiry);
            let binding = TemplateSignatureBinding::component(Network::Esmeralda, sponsor);
            let sig: Signature<NoSignatureDomain> =
                sign_template_message_schnorr(&operator.secret, &binding, DOMAIN, &message).into();
            let mut tx = live
                .tx()
                .with_unversioned_inputs(live.with_state(sponsor).await?)
                .with_unversioned_inputs(live.with_state(partner).await?);
            // A second attempt by the same user finds the account in place.
            if let Ok(account) = live.with_state(user.account).await {
                tx = tx.with_unversioned_inputs(account);
            }
            // The burnt receipts of an earlier use. Naming them must not help a replay.
            if let Some(kind) = option("declare") {
                let resource = |s: &SubstateId| s.as_resource_address().filter(|r| *r != TARI_TOKEN);
                let receipts = live.with_state(sponsor).await?.iter().find_map(resource).context("no receipts")?;
                let ids = match kind {
                    "invite" => vec![NonFungibleId::from_u64(invite)],
                    "user" => vec![NonFungibleId::from_public_key(user.public)],
                    "both" => vec![NonFungibleId::from_u64(invite), NonFungibleId::from_public_key(user.public)],
                    _ => bail!("{USAGE}"),
                };
                for id in ids {
                    tx = tx.add_input(SubstateId::from(NonFungibleAddress::new(receipts, id)));
                }
            }
            tx = tx.with_fee_instructions_builder(|b| {
                b.create_account(user.public)
                    .put_last_instruction_output_on_workspace("account")
                    .call_method(
                        sponsor,
                        "first_call",
                        args![invite, CAMPAIGN, partner, method, expiry, sig, Amount::from(fee)],
                    )
                    .put_last_instruction_output_on_workspace("item")
                    .call_method("account", "deposit", args![Workspace("item")])
            });
            if let Some(template) = option("append") {
                tx = tx.call_function(TemplateAddress::from_str(template)?, "new", args![Amount::from(1u64), 1u64]);
            }
            println!("user {}\naccount {}", user.public, user.account);
            live.submit(tx.build_and_seal(&user.secret)).await?;
        }
        ["claim", name, partner] => {
            let k = key(name)?;
            let partner = ComponentAddress::from_str(partner)?;
            let tx = own(&live, &k)
                .await?
                .with_unversioned_inputs(live.with_state(partner).await?)
                .call_method(partner, "claim", args![])
                .put_last_instruction_output_on_workspace("item")
                .call_method(k.account, "deposit", args![Workspace("item")]);
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["transfer", name, to, amount] => {
            let (k, to) = (key(name)?, key(to)?);
            let mut tx = own(&live, &k).await?;
            if to.account != k.account {
                if let Ok(account) = live.with_state(to.account).await {
                    tx = tx.with_unversioned_inputs(account);
                }
            }
            let tx = tx
                .create_account(to.public)
                .put_last_instruction_output_on_workspace("to")
                .call_method(k.account, "withdraw", args![TARI_TOKEN, Amount::from(amount.parse::<u64>()?)])
                .put_last_instruction_output_on_workspace("tari")
                .call_method("to", "deposit", args![Workspace("tari")]);
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        ["refund", name, sponsor] => {
            let k = key(name)?;
            let sponsor = ComponentAddress::from_str(sponsor)?;
            let tx = own(&live, &k).await?.with_unversioned_inputs(live.with_state(sponsor).await?).call_method(
                sponsor,
                "refund_expired",
                args![],
            );
            live.submit(tx.build_and_seal(&k.secret)).await?;
        }
        _ => bail!("{USAGE}"),
    }
    Ok(())
}

/// A transaction whose fee the key's own account pays.
async fn own(live: &Live, k: &Key) -> Result<TransactionBuilder> {
    Ok(live
        .tx()
        .with_unversioned_inputs(live.with_state(k.account).await?)
        .pay_fee_from_component(k.account, Amount::from(OWN_FEE)))
}
