//! What the watcher listens to. `account` is always a topic.
use soroban_sdk::{contractevent, Address};

#[contractevent]
pub struct Installed {
    #[topic]
    pub account: Address,
}

#[contractevent]
pub struct Uninstalled {
    #[topic]
    pub account: Address,
}

#[contractevent]
pub struct PaymentQueued {
    #[topic]
    pub account: Address,
    pub id: u32,
    pub token: Address,
    pub to: Address,
    pub amount: i128,
    pub ready_at: u64,
}

#[contractevent]
pub struct PaymentCancelled {
    #[topic]
    pub account: Address,
    pub id: u32,
}

#[contractevent]
pub struct PaymentSent {
    #[topic]
    pub account: Address,
    pub id: u32,
}

/// The account is frozen until this takeover finishes or is beaten.
#[contractevent]
pub struct TakeoverStarted {
    #[topic]
    pub account: Address,
    pub slot: u32,
    pub ready_at: u64,
}

#[contractevent]
pub struct TakeoverFinished {
    #[topic]
    pub account: Address,
}

#[contractevent]
pub struct TakeoverBeaten {
    #[topic]
    pub account: Address,
}

/// A two-key order replaced keys, and may have changed a limit or a delay.
#[contractevent]
pub struct RulesChanged {
    #[topic]
    pub account: Address,
}
