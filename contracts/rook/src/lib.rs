//! Rook: the policy that lets an owner take an account back from a thief.
//!
//! An account has a spending key and two one-time backup keys.
//!
//! 1. The spending key pays up to a daily limit at once. Anything bigger waits
//!    in a queue.
//! 2. One backup freezes the account and starts a takeover. The queue is
//!    dropped, and the new keys take over when the wait ends.
//! 3. Two keys beat one: only the spending key and the other backup, signing
//!    together, can stop a takeover or change any rule.
//!
//! Rook plugs into an OpenZeppelin smart account twice. As the rule's *policy*
//! it decides which calls are allowed. As the rule's *signer* it looks up the
//! account's current spending key, so replacing that key never touches the
//! account's own rules. Keys sign takeover and two-key orders directly, so
//! anyone can deliver them, from any phone, with any fee payer.
#![no_std]
mod events;

use events::*;
use rook_types::{call_hash, Action, Keys, Message, Order, Params, SpendKey};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
    verifiers::{Verifier, VerifierClient},
};

pub const MIN_DELAY: u64 = 60;
pub const MAX_DELAY: u64 = 30 * 24 * 60 * 60;
/// Tokens that can have a daily limit. Others can still be sent by queue.
pub const MAX_TOKENS: u32 = 8;
pub const MAX_QUEUE: u32 = 16;

const HOUR: u64 = 60 * 60;
const WINDOW_HOURS: u64 = 24;
const DAY_IN_LEDGERS: u32 = 17280;
const TTL_EXTEND: u32 = 120 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = 90 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum RookError {
    /// Rook is not installed on this account.
    NotInstalled = 1,
    /// Rook is already installed on this account.
    AlreadyInstalled = 2,
    /// Rook must sit on a `Default` rule.
    WrongRule = 3,
    /// A takeover is pending, so nothing can be spent or queued.
    Frozen = 4,
    /// There is no takeover to finish.
    NotFrozen = 5,
    /// The takeover's wait has not ended.
    TooEarly = 6,
    /// The call is not one the spending key may make.
    NotAllowed = 7,
    /// The spending key did not sign.
    NotSigned = 8,
    /// Over the daily limit, and no matching queued payment is ready.
    OverLimit = 9,
    /// The amount is negative, or zero where a payment is required.
    BadAmount = 10,
    /// A signature does not match its key.
    BadSignature = 11,
    /// The keys are missing, repeated or already used.
    BadKeys = 12,
    /// That backup has already signed, so it cannot sign again.
    BackupUsed = 13,
    /// A delay is outside the allowed range.
    BadDelay = 14,
    /// Too many tokens have limits.
    TooManyTokens = 15,
    /// The payment queue is full.
    QueueFull = 16,
    /// No queued payment has this id.
    NoSuchPayment = 17,
}

/// A payment waiting in the queue.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Payment {
    pub id: u32,
    pub token: Address,
    pub to: Address,
    pub amount: i128,
    pub ready_at: u64,
}

/// A takeover waiting to finish.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Takeover {
    /// The backup slot that started it.
    pub slot: u32,
    pub spend: SpendKey,
    pub next_backup: BytesN<32>,
    pub ready_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)] // contract types cannot be boxed
pub enum Status {
    Normal,
    /// Nothing can be spent or queued until this takeover finishes or is beaten.
    Frozen(Takeover),
}

/// Amount spent in one clock hour.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Spent {
    pub hour: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limit {
    pub daily: i128,
    pub spent: Vec<Spent>,
}

/// Everything Rook knows about one account.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub rule_id: u32,
    pub keys: Keys,
    pub limits: Map<Address, Limit>,
    pub queue_delay: u64,
    pub takeover_delay: u64,
    pub queue: Vec<Payment>,
    pub next_payment: u32,
    pub status: Status,
    /// One call the two keys have approved, as a [`call_hash`].
    pub approved: Option<BytesN<32>>,
}

impl State {
    fn require_not_frozen(&self, e: &Env) {
        if self.status != Status::Normal {
            panic_with_error!(e, RookError::Frozen);
        }
    }
}

#[contracttype]
enum DataKey {
    OtsVerifier,
    State(Address),
}

#[contract]
pub struct Rook;

#[contractimpl]
impl Rook {
    pub fn __constructor(e: &Env, ots_verifier: Address) {
        e.storage().instance().set(&DataKey::OtsVerifier, &ots_verifier);
    }

    pub fn state(e: &Env, account: Address) -> State {
        load(e, &account)
    }

    /// Spent in the current rolling 24 hours, counted in whole clock hours.
    pub fn spent(e: &Env, account: Address, token: Address) -> i128 {
        load(e, &account).limits.get(token).map_or(0, |l| recent(e, &l.spent).1)
    }

    /// The bytes to sign for `order`. Wallets should compute this themselves
    /// and use this call only to compare.
    pub fn order_digest(e: &Env, account: Address, order: Order) -> BytesN<32> {
        digest(e, &account, order)
    }

    /// Queues a payment. The account must call this itself, through `execute`.
    /// Once the wait ends, anyone can submit the matching token transfer.
    pub fn queue_payment(
        e: &Env,
        account: Address,
        token: Address,
        to: Address,
        amount: i128,
    ) -> u32 {
        account.require_auth();
        let mut state = load(e, &account);
        state.require_not_frozen(e);
        if amount <= 0 {
            panic_with_error!(e, RookError::BadAmount);
        }
        if state.queue.len() >= MAX_QUEUE {
            panic_with_error!(e, RookError::QueueFull);
        }
        let id = state.next_payment;
        let ready_at = e.ledger().timestamp() + state.queue_delay;
        state.next_payment += 1;
        state.queue.push_back(Payment {
            id,
            token: token.clone(),
            to: to.clone(),
            amount,
            ready_at,
        });
        save(e, &account, &state);
        PaymentQueued { account, id, token, to, amount, ready_at }.publish(e);
        id
    }

    /// Drops a queued payment. The account must call this through `execute`.
    pub fn cancel_payment(e: &Env, account: Address, id: u32) {
        account.require_auth();
        let mut state = load(e, &account);
        let Some(index) = state.queue.iter().position(|p| p.id == id) else {
            panic_with_error!(e, RookError::NoSuchPayment);
        };
        state.queue.remove(index as u32);
        save(e, &account, &state);
        PaymentCancelled { account, id }.publish(e);
    }

    /// Freezes the account and starts a takeover, signed by one backup.
    /// Anyone can deliver it.
    ///
    /// `next_backup` replaces the backup in `slot`, which is now used up.
    pub fn start_takeover(
        e: &Env,
        account: Address,
        slot: u32,
        spend: SpendKey,
        next_backup: BytesN<32>,
        backup_sig: Bytes,
    ) {
        let mut state = load(e, &account);
        state.require_not_frozen(e);
        let order = Order::Takeover(spend.clone(), next_backup.clone());
        check_backup(e, &state, slot, &digest(e, &account, order), &backup_sig);
        if is_empty(&next_backup) || state.keys.backups.contains(&next_backup) {
            panic_with_error!(e, RookError::BadKeys);
        }

        let ready_at = e.ledger().timestamp() + state.takeover_delay;
        state.status = Status::Frozen(Takeover { slot, spend, next_backup, ready_at });
        state.queue = Vec::new(e);
        state.approved = None;
        save(e, &account, &state);
        TakeoverStarted { account, slot, ready_at }.publish(e);
    }

    /// Puts the new keys in charge once the wait has ended. Anyone can call it.
    pub fn finish_takeover(e: &Env, account: Address) {
        let mut state = load(e, &account);
        let Status::Frozen(takeover) = state.status else {
            panic_with_error!(e, RookError::NotFrozen);
        };
        if e.ledger().timestamp() < takeover.ready_at {
            panic_with_error!(e, RookError::TooEarly);
        }
        state.keys.spend = takeover.spend;
        state.keys.backups.set(takeover.slot, takeover.next_backup);
        state.status = Status::Normal;
        save(e, &account, &state);
        TakeoverFinished { account }.publish(e);
    }

    /// Carries out an order signed by the spending key and one backup, and
    /// beats any pending takeover. Anyone can deliver it.
    ///
    /// `next` is the full set of keys afterwards. The backup in `slot` is used
    /// up, so `next` must replace it. If `next` still lists the backup that
    /// started the pending takeover, that slot is left empty until another
    /// two-key order fills it. Refusing instead would let a thief void an
    /// order in flight and push the owner into signing twice with one key.
    pub fn two_keys(
        e: &Env,
        account: Address,
        action: Action,
        next: Keys,
        slot: u32,
        spend_sig: Bytes,
        backup_sig: Bytes,
    ) {
        let mut state = load(e, &account);
        let pending = match core::mem::replace(&mut state.status, Status::Normal) {
            Status::Frozen(takeover) => Some(takeover),
            Status::Normal => None,
        };
        if pending.as_ref().is_some_and(|t| t.slot == slot) {
            panic_with_error!(e, RookError::BackupUsed);
        }

        let message = digest(e, &account, Order::TwoKeys(action.clone(), next.clone()));
        check_backup(e, &state, slot, &message, &backup_sig);
        if !check_spend(e, &state.keys.spend, &message.into(), &spend_sig) {
            panic_with_error!(e, RookError::BadSignature);
        }

        let used = state.keys.backups.get_unchecked(slot);
        check_backups(e, &next.backups);
        if next.backups.contains(&used) {
            panic_with_error!(e, RookError::BadKeys);
        }
        let mut backups = next.backups;
        if let Some(takeover) = &pending {
            let stolen = state.keys.backups.get_unchecked(takeover.slot);
            if let Some(index) = backups.first_index_of(&stolen) {
                backups.set(index, BytesN::from_array(e, &[0; 32]));
            }
        }
        if next.spend != state.keys.spend {
            // The old key's payments go with it.
            state.queue = Vec::new(e);
        }
        state.keys = Keys { spend: next.spend, backups };

        match action {
            Action::Rotate => {}
            Action::SetLimit(token, daily) => set_limit(e, &mut state.limits, token, daily),
            Action::SetDelays(queue_delay, takeover_delay) => {
                check_delays(e, queue_delay, takeover_delay);
                state.queue_delay = queue_delay;
                state.takeover_delay = takeover_delay;
            }
            Action::Approve(call) => state.approved = Some(call),
        }
        save(e, &account, &state);
        if pending.is_some() {
            TakeoverBeaten { account: account.clone() }.publish(e);
        }
        RulesChanged { account }.publish(e);
    }
}

/// The signer side: "signed by Rook for account A" means signed by A's current
/// spending key. `key_data` is the account address as XDR.
#[contractimpl]
impl Verifier for Rook {
    type KeyData = Bytes;
    type SigData = Bytes;

    fn verify(e: &Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let Ok(account) = Address::from_xdr(e, &key_data) else {
            return false;
        };
        check_spend(e, &load(e, &account).keys.spend, &hash, &sig_data)
    }

    fn canonicalize_key(_e: &Env, key_data: Bytes) -> Bytes {
        key_data
    }

    fn batch_canonicalize_key(_e: &Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        key_data
    }
}

#[contractimpl]
impl Policy for Rook {
    type AccountParams = Params;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        let mut state = load(e, &smart_account);
        state.require_not_frozen(e);
        let Context::Contract(call) = context else {
            panic_with_error!(e, RookError::NotAllowed);
        };
        if context_rule.id != state.rule_id {
            panic_with_error!(e, RookError::WrongRule);
        }

        // A call both keys approved needs no further signature.
        if state.approved.is_some()
            && state.approved == Some(call_hash(e, &call.contract, &call.fn_name, &call.args))
        {
            state.approved = None;
            save(e, &smart_account, &state);
            return;
        }

        let signed = authenticated_signers.contains(rook_signer(e, &smart_account));

        if call.contract == smart_account {
            // The one thing the spending key may do on the account itself is
            // relay a queue request to Rook.
            if !is_queue_request(e, &call) {
                panic_with_error!(e, RookError::NotAllowed);
            }
            if !signed {
                panic_with_error!(e, RookError::NotSigned);
            }
            return;
        }

        let amount = transfer_amount(e, &call, &smart_account);
        if signed && spend_limit(e, &mut state.limits, &call.contract, amount) {
            save(e, &smart_account, &state);
            return;
        }
        // Otherwise it must be a queued payment whose wait has ended. The
        // spending key signed when it was queued, so anyone can submit it now.
        let id = take_ready_payment(e, &mut state.queue, &call, amount);
        save(e, &smart_account, &state);
        PaymentSent { account: smart_account, id }.publish(e);
    }

    fn install(e: &Env, install_params: Params, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        if e.storage().persistent().has(&DataKey::State(smart_account.clone())) {
            panic_with_error!(e, RookError::AlreadyInstalled);
        }
        if context_rule.context_type != ContextRuleType::Default
            || !context_rule.signers.contains(rook_signer(e, &smart_account))
        {
            panic_with_error!(e, RookError::WrongRule);
        }
        let Params { keys, limits: daily, queue_delay, takeover_delay } = install_params;
        check_backups(e, &keys.backups);
        check_delays(e, queue_delay, takeover_delay);
        let mut limits = Map::new(e);
        for (token, amount) in daily.iter() {
            set_limit(e, &mut limits, token, amount);
        }
        let state = State {
            rule_id: context_rule.id,
            keys,
            limits,
            queue_delay,
            takeover_delay,
            queue: Vec::new(e),
            next_payment: 0,
            status: Status::Normal,
            approved: None,
        };
        save(e, &smart_account, &state);
        Installed { account: smart_account }.publish(e);
    }

    /// Reachable only through a call both keys approved, because `enforce`
    /// refuses every other call on the account.
    fn uninstall(e: &Env, _context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        load(e, &smart_account);
        e.storage().persistent().remove(&DataKey::State(smart_account.clone()));
        Uninstalled { account: smart_account }.publish(e);
    }
}

// ---- storage ----

fn load(e: &Env, account: &Address) -> State {
    e.storage()
        .persistent()
        .get(&DataKey::State(account.clone()))
        .unwrap_or_else(|| panic_with_error!(e, RookError::NotInstalled))
}

fn save(e: &Env, account: &Address, state: &State) {
    let key = DataKey::State(account.clone());
    e.storage().persistent().set(&key, state);
    e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

// ---- signatures and keys ----

fn rook_signer(e: &Env, account: &Address) -> Signer {
    Signer::External(e.current_contract_address(), account.to_xdr(e))
}

fn digest(e: &Env, account: &Address, order: Order) -> BytesN<32> {
    let network = e.ledger().network_id();
    let rook = e.current_contract_address();
    Message { network, rook, account: account.clone(), order }.digest(e)
}

fn check_spend(e: &Env, key: &SpendKey, message: &Bytes, sig: &Bytes) -> bool {
    VerifierClient::new(e, &key.verifier).verify(message, &key.key.into_val(e), &sig.into_val(e))
}

fn check_backup(e: &Env, state: &State, slot: u32, message: &BytesN<32>, sig: &Bytes) {
    let Some(key) = state.keys.backups.get(slot) else {
        panic_with_error!(e, RookError::BadKeys);
    };
    if is_empty(&key) {
        panic_with_error!(e, RookError::BackupUsed);
    }
    let verifier: Address = e.storage().instance().get(&DataKey::OtsVerifier).unwrap();
    let message: Bytes = message.clone().into();
    if !VerifierClient::new(e, &verifier).verify(&message, &key.into_val(e), &sig.into_val(e)) {
        panic_with_error!(e, RookError::BadSignature);
    }
}

/// A slot whose key was used up without a replacement holds zeros.
fn is_empty(key: &BytesN<32>) -> bool {
    key.to_array() == [0; 32]
}

fn check_backups(e: &Env, backups: &Vec<BytesN<32>>) {
    if backups.len() != 2
        || backups.get(0) == backups.get(1)
        || backups.iter().any(|key| is_empty(&key))
    {
        panic_with_error!(e, RookError::BadKeys);
    }
}

fn check_delays(e: &Env, queue_delay: u64, takeover_delay: u64) {
    let allowed = MIN_DELAY..=MAX_DELAY;
    if !allowed.contains(&queue_delay) || !allowed.contains(&takeover_delay) {
        panic_with_error!(e, RookError::BadDelay);
    }
}

// ---- payments ----

fn set_limit(e: &Env, limits: &mut Map<Address, Limit>, token: Address, daily: i128) {
    if daily < 0 {
        panic_with_error!(e, RookError::BadAmount);
    }
    let spent = limits.get(token.clone()).map_or(Vec::new(e), |limit| limit.spent);
    limits.set(token, Limit { daily, spent });
    if limits.len() > MAX_TOKENS {
        panic_with_error!(e, RookError::TooManyTokens);
    }
}

/// The hours still inside the window, and their total. An hour counts until
/// every second of it is more than 24 hours old, so no 24-hour span can ever
/// exceed the limit.
fn recent(e: &Env, spent: &Vec<Spent>) -> (Vec<Spent>, i128) {
    let hour = e.ledger().timestamp() / HOUR;
    let kept = Vec::from_iter(e, spent.iter().filter(|s| s.hour + WINDOW_HOURS >= hour));
    let total = kept.iter().map(|s| s.amount).sum();
    (kept, total)
}

/// Counts `amount` against the token's limit if it fits.
fn spend_limit(e: &Env, limits: &mut Map<Address, Limit>, token: &Address, amount: i128) -> bool {
    let Some(limit) = limits.get(token.clone()) else {
        return false;
    };
    let (mut spent, total) = recent(e, &limit.spent);
    if total.checked_add(amount).is_none_or(|sum| sum > limit.daily) {
        return false;
    }
    let hour = e.ledger().timestamp() / HOUR;
    match spent.last() {
        Some(last) if last.hour == hour => {
            spent.set(spent.len() - 1, Spent { hour, amount: last.amount + amount });
        }
        _ => spent.push_back(Spent { hour, amount }),
    }
    limits.set(token.clone(), Limit { daily: limit.daily, spent });
    true
}

/// The amount of a `transfer(account, to, amount)`. Refuses any other call.
fn transfer_amount(e: &Env, call: &ContractContext, account: &Address) -> i128 {
    if call.fn_name != symbol_short!("transfer") || call.args.len() != 3 {
        panic_with_error!(e, RookError::NotAllowed);
    }
    let from = Address::try_from_val(e, &call.args.get_unchecked(0));
    let amount = i128::try_from_val(e, &call.args.get_unchecked(2));
    let (Ok(from), Ok(amount)) = (from, amount) else {
        panic_with_error!(e, RookError::NotAllowed);
    };
    if from != *account {
        panic_with_error!(e, RookError::NotAllowed);
    }
    if amount < 0 {
        panic_with_error!(e, RookError::BadAmount);
    }
    amount
}

fn take_ready_payment(
    e: &Env,
    queue: &mut Vec<Payment>,
    call: &ContractContext,
    amount: i128,
) -> u32 {
    let to = Address::try_from_val(e, &call.args.get_unchecked(1)).ok();
    let now = e.ledger().timestamp();
    let ready = queue.iter().position(|p| {
        p.token == call.contract
            && Some(&p.to) == to.as_ref()
            && p.amount == amount
            && now >= p.ready_at
    });
    let Some(index) = ready else {
        panic_with_error!(e, RookError::OverLimit);
    };
    let id = queue.get_unchecked(index as u32).id;
    queue.remove(index as u32);
    id
}

/// Is this `execute(rook, "queue_payment" | "cancel_payment", ..)`?
fn is_queue_request(e: &Env, call: &ContractContext) -> bool {
    if call.fn_name != symbol_short!("execute") || call.args.len() != 3 {
        return false;
    }
    let target = Address::try_from_val(e, &call.args.get_unchecked(0));
    let function = Symbol::try_from_val(e, &call.args.get_unchecked(1));
    let args = Vec::<Val>::try_from_val(e, &call.args.get_unchecked(2));
    let (Ok(target), Ok(function), Ok(_)) = (target, function, args) else {
        return false;
    };
    target == e.current_contract_address()
        && (function == Symbol::new(e, "queue_payment")
            || function == Symbol::new(e, "cancel_payment"))
}
