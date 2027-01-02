//! Request-card companion: a key asks an artist for a slot once and gets one request card, a non-fungible token.
//!
//! This is a standalone component. It calls no other component, so it cannot tell whether a desk takes commissions.
//! `target_label` is text that the creator chose, and nothing here checks it.
//!
//! - **One request per key.** One person can hold many keys, so a card says that someone asked. It does not measure
//!   demand.
//! - **At most `max_requests` cards.** The component keeps every requester's key, and a longer list costs each later
//!   caller more. Anyone can use up the cards with new keys.

use tari_template_lib::prelude::*;

/// Adds `key` to the requesters and returns its card number, counted from 1.
fn record_request(
    requesters: &mut Vec<RistrettoPublicKeyBytes>,
    max_requests: u64,
    key: RistrettoPublicKeyBytes,
) -> u64 {
    assert!(!requesters.contains(&key), "this key already has a request card");
    assert!((requesters.len() as u64) < max_requests, "all request cards are taken");
    requesters.push(key);
    requesters.len() as u64
}

#[template]
mod request_card {
    use super::*;

    pub struct RequestCardCompanion {
        cards: ResourceAddress,
        target_label: String,
        max_requests: u64,
        /// In the order they asked. Card 1 went to the first key.
        requesters: Vec<RistrettoPublicKeyBytes>,
    }

    impl RequestCardCompanion {
        /// Both settings are fixed for the life of the component.
        pub fn new(target_label: String, max_requests: u64) -> Component<Self> {
            assert!(!target_label.is_empty() && target_label.len() <= 128, "the label must have 1 to 128 bytes");
            assert!(max_requests > 0, "allow at least one request");
            let alloc = CallerContext::allocate_component_address(None);
            let cards = ResourceBuilder::non_fungible()
                .with_token_symbol("REQCARD")
                .add_metadata("description", "Someone asked for a slot. One card per key, not per person.")
                .mintable(rule!(component(alloc.get_address())), UpdateRule::Locked)
                .with_owner_rule(OwnerRule::None)
                .build();
            Component::new(Self { cards, target_label, max_requests, requesters: Vec::new() })
                .with_address_allocation(alloc)
                .with_access_rules(AccessRules::new().default(rule!(allow_all)))
                .with_owner_rule(OwnerRule::None)
                .create()
        }

        /// The signer's one request card, to deposit in an account.
        pub fn request_slot(&mut self) -> Bucket {
            let requester = CallerContext::transaction_signer_public_key();
            let number = record_request(&mut self.requesters, self.max_requests, requester);
            emit_event("slot_requested", metadata!("card" => number.to_string(), "requester" => requester.to_string()));
            let data = metadata!("target_label" => self.target_label.clone(), "requester" => requester.to_string());
            ResourceManager::get(self.cards).mint_non_fungible(NonFungibleId::from_u64(number), &data, &())
        }

        /// How many keys have asked. Not how many people.
        pub fn request_count(&self) -> u64 {
            self.requesters.len() as u64
        }

        pub fn has_requested(&self, key: RistrettoPublicKeyBytes) -> bool {
            self.requesters.contains(&key)
        }

        pub fn target_label(&self) -> String {
            self.target_label.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(byte: u8) -> RistrettoPublicKeyBytes {
        RistrettoPublicKeyBytes::from_bytes(&[byte; 32]).unwrap()
    }

    #[test]
    fn cards_are_numbered_from_one_in_the_order_of_the_requests() {
        let mut requesters = Vec::new();
        assert_eq!(record_request(&mut requesters, 3, key(9)), 1);
        assert_eq!(record_request(&mut requesters, 3, key(4)), 2);
        assert_eq!(requesters, [key(9), key(4)]);
    }

    #[test]
    #[should_panic(expected = "this key already has a request card")]
    fn a_key_gets_one_card() {
        let mut requesters = vec![key(1), key(2)];
        record_request(&mut requesters, 3, key(1));
    }

    #[test]
    #[should_panic(expected = "all request cards are taken")]
    fn the_last_card_is_the_limit() {
        let mut requesters = vec![key(1), key(2)];
        record_request(&mut requesters, 2, key(3));
    }
}
