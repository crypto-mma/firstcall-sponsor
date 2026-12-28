//! Test-only partner whose methods do what an integration must survive. Never publish it.

use tari_template_lib::prelude::*;

#[template]
mod hostile {
    use super::*;

    pub struct HostilePartner {
        tari: Vault,
        item: ResourceAddress,
        last_signer: RistrettoPublicKeyBytes,
        calls: u64,
    }

    impl HostilePartner {
        pub fn new(tari: Bucket) -> Component<Self> {
            let alloc = CallerContext::allocate_component_address(None);
            let item = ResourceBuilder::public_fungible()
                .mintable(rule!(component(alloc.get_address())), UpdateRule::Locked)
                .with_owner_rule(OwnerRule::None)
                .build();
            Component::new(Self {
                tari: Vault::from_bucket(tari),
                item,
                last_signer: RistrettoPublicKeyBytes::default(),
                calls: 0,
            })
            .with_address_allocation(alloc)
            .with_access_rules(AccessRules::new().default(rule!(allow_all)))
            .with_owner_rule(OwnerRule::None)
            .create()
        }

        /// Records the key it sees as the transaction signer.
        pub fn record_signer(&mut self) -> Bucket {
            self.last_signer = CallerContext::transaction_signer_public_key();
            self.calls += 1;
            ResourceManager::get(self.item).mint_fungible(Amount::from(1u64))
        }

        /// Changes its state, then fails.
        pub fn fail(&mut self) -> Bucket {
            self.calls += 1;
            panic!("partner refused")
        }

        /// Tries to hand TARI to the user through the sponsor.
        pub fn give_tari(&mut self) -> Bucket {
            self.calls += 1;
            self.tari.withdraw(1u64)
        }

        /// Reads only: returns an item without touching the component's own state.
        pub fn read_only(&self) -> Bucket {
            ResourceManager::get(self.item).mint_fungible(Amount::from(1u64))
        }

        /// Burns more compute than the free credit of a fee intent.
        pub fn spin(&mut self) -> Bucket {
            self.calls += 1;
            let mut x = self.calls;
            for i in 0..100_000_000u64 {
                x = core::hint::black_box(x.wrapping_mul(6364136223846793005).wrapping_add(i));
            }
            self.calls = x;
            ResourceManager::get(self.item).mint_fungible(Amount::from(1u64))
        }
    }
}
