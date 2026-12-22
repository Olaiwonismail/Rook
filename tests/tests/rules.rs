//! The rules behind the table: what each key can and cannot do.
use rook_policy::{RookError, Status};
use rook_tests::*;
use rook_types::{call_hash, Action};
use soroban_sdk::{
    contract, contractimpl, testutils::Address as _, vec, Address, BytesN, IntoVal, String, Symbol,
    Val,
};
use stellar_accounts::smart_account::{ContextRuleType, Signer};

#[test]
fn spending_key_cannot_touch_the_account() {
    let w = World::new();
    let e = &w.env;
    let me = Some(&w.spender);
    let evil = Signer::Delegated(Address::generate(e));
    let no_policies = soroban_sdk::Map::<Address, Val>::new(e);
    let calls: [(&str, soroban_sdk::Vec<Val>); 9] = [
        (
            "add_context_rule",
            (
                ContextRuleType::Default,
                String::from_str(e, "evil"),
                None::<u32>,
                vec![e, evil.clone()],
                no_policies,
            )
                .into_val(e),
        ),
        ("remove_context_rule", (0u32,).into_val(e)),
        ("update_context_rule_name", (0u32, String::from_str(e, "x")).into_val(e)),
        ("update_context_rule_valid_until", (0u32, Some(1u32)).into_val(e)),
        ("add_signer", (0u32, evil).into_val(e)),
        ("remove_signer", (0u32, 0u32).into_val(e)),
        ("add_policy", (0u32, w.token.clone(), ()).into_val(e)),
        ("remove_policy", (0u32, 0u32).into_val(e)),
        ("upgrade", (BytesN::from_array(e, &[7; 32]),).into_val(e)),
    ];
    for (function, args) in calls {
        for signer in [me, None] {
            refused(w.call(signer, &w.account, function, args.clone()), RookError::NotAllowed);
        }
    }

    // `execute` reaches only Rook's two queue functions.
    let thief = Address::generate(e);
    let transfer = (w.account.clone(), thief.clone(), BALANCE).into_val(e);
    refused(w.execute(me, &w.token, "transfer", transfer), RookError::NotAllowed);
    let rule = rook_account::RookAccountClient::new(e, &w.account).get_context_rule(&0);
    let uninstall = (rule, w.account.clone()).into_val(e);
    refused(w.execute(me, &w.rook, "uninstall", uninstall), RookError::NotAllowed);

    // Nor can it hand out an allowance, or move money through a nested call.
    let approve = (w.account.clone(), thief, BALANCE, 1000u32).into_val(e);
    refused(w.call(me, &w.token, "approve", approve), RookError::NotAllowed);
    assert_eq!(w.balance(&w.account), BALANCE);
}

#[test]
fn queue_needs_the_spending_key_then_only_time() {
    let w = World::new();
    let shop = Address::generate(&w.env);
    refused(w.queue(None, &shop, 500), RookError::NotSigned);
    assert!(w.queue(Some(&w.new_spender(9)), &shop, 500).is_err());

    w.queue(Some(&w.spender), &shop, 500).unwrap();
    w.wait(QUEUE_DELAY - 1);
    refused(w.send(None, &shop, 500), RookError::OverLimit);
    w.wait(1);
    // Only the exact payment goes through, and only once.
    refused(w.send(None, &shop, 499), RookError::OverLimit);
    refused(w.send(None, &Address::generate(&w.env), 500), RookError::OverLimit);
    w.send(None, &shop, 500).unwrap();
    refused(w.send(None, &shop, 500), RookError::OverLimit);
    assert_eq!(w.balance(&shop), 500);
    // Queued payments do not eat into the daily limit.
    assert_eq!(w.client().spent(&w.account, &w.token), 0);
}

#[test]
fn queued_payment_can_be_cancelled() {
    let w = World::new();
    let shop = Address::generate(&w.env);
    w.queue(Some(&w.spender), &shop, 500).unwrap();
    let cancel = (w.account.clone(), 0u32).into_val(&w.env);
    w.execute(Some(&w.spender), &w.rook, "cancel_payment", cancel).unwrap();
    w.wait(QUEUE_DELAY);
    refused(w.send(None, &shop, 500), RookError::OverLimit);
}

#[test]
fn daily_limit_holds_over_any_24_hours() {
    let w = World::new();
    let shop = Address::generate(&w.env);
    let me = Some(&w.spender);
    w.send(me, &shop, 60).unwrap();
    w.wait(DAY / 2);
    w.send(me, &shop, 40).unwrap();
    refused(w.send(me, &shop, 1), RookError::OverLimit);
    // Just under a day after the first payment, none of it has come back.
    w.wait(DAY / 2 - 1);
    refused(w.send(me, &shop, 1), RookError::OverLimit);
    // An hour later the first 60 has, and the 40 has not.
    w.wait(3601);
    refused(w.send(me, &shop, 61), RookError::OverLimit);
    w.send(me, &shop, 60).unwrap();
}

/// A token that does not check amounts itself.
#[contract]
struct CarelessToken;

#[contractimpl]
impl CarelessToken {
    pub fn transfer(from: Address, _to: Address, _amount: i128) {
        from.require_auth();
    }
}

/// Otherwise a negative payment could win back spent allowance.
#[test]
fn negative_amounts_are_refused() {
    let w = World::new();
    let token = w.env.register(CarelessToken, ());
    let args = (w.account.clone(), Address::generate(&w.env), -1i128).into_val(&w.env);
    refused(w.call(Some(&w.spender), &token, "transfer", args), RookError::BadAmount);
}

#[test]
fn takeover_cannot_be_altered_or_replayed() {
    let w = World::new();
    let owner_key = w.new_spender(2);
    let sig = w.sign_takeover(BACKUP_A, &owner_key, 20);
    // Someone who copies the signature cannot swap in their own keys.
    let thief_key = w.new_spender(66);
    assert_eq!(w.deliver_takeover(0, &thief_key, 20, &sig), Err(Some(RookError::BadSignature)));
    assert_eq!(w.deliver_takeover(0, &owner_key, 67, &sig), Err(Some(RookError::BadSignature)));
    assert_eq!(w.deliver_takeover(1, &owner_key, 20, &sig), Err(Some(RookError::BadSignature)));
    // Nor use it on another account with the very same backups.
    let twin = w.new_account(BACKUP_A, BACKUP_B);
    assert_eq!(
        w.client().try_start_takeover(&twin, &0, &owner_key.public(&w.env), &w.backup(20), &sig),
        Err(Ok(RookError::BadSignature.into()))
    );

    w.deliver_takeover(0, &owner_key, 20, &sig).unwrap();
    // A second takeover, even with the other backup, is one key against one.
    assert_eq!(w.takeover(1, BACKUP_B, &thief_key, 67), Err(Some(RookError::Frozen)));
    w.wait(TAKEOVER_DELAY);
    w.finish().unwrap();
    assert_eq!(w.deliver_takeover(0, &owner_key, 20, &sig), Err(Some(RookError::BadSignature)));
}

#[test]
fn takeover_must_replace_the_used_backup() {
    let w = World::new();
    let fresh = w.new_spender(2);
    assert_eq!(w.takeover(0, BACKUP_A, &fresh, BACKUP_A), Err(Some(RookError::BadKeys)));
    assert_eq!(w.takeover(0, BACKUP_A, &fresh, BACKUP_B), Err(Some(RookError::BadKeys)));
}

/// "Panic message": sign now, deliver much later, after other keys changed.
#[test]
fn presigned_takeover_survives_other_key_changes() {
    let w = World::new();
    let fresh = w.new_spender(2);
    let sig = w.sign_takeover(BACKUP_A, &fresh, 20);
    let next = w.keys(&w.new_spender(5), BACKUP_A, 21);
    w.two_keys(&w.spender, (1, BACKUP_B), Action::Rotate, next).unwrap();
    w.wait(300 * DAY);
    w.deliver_takeover(0, &fresh, 20, &sig).unwrap();
}

#[test]
fn the_starting_backup_cannot_beat_its_own_takeover() {
    let w = World::new();
    w.takeover(0, BACKUP_A, &w.new_spender(2), 20).unwrap();
    let next = w.keys(&w.spender, 21, BACKUP_B);
    assert_eq!(
        w.two_keys(&w.spender, (0, BACKUP_A), Action::Rotate, next),
        Err(Some(RookError::BackupUsed))
    );
}

#[test]
fn two_key_order_needs_both_and_a_new_backup() {
    let w = World::new();
    let raise = Action::SetLimit(w.token.clone(), BALANCE);
    let next = w.keys(&w.spender, 20, BACKUP_B);
    // Wrong spending key, wrong backup, and a used backup kept in place.
    assert!(w.two_keys(&w.new_spender(9), (0, BACKUP_A), raise.clone(), next.clone()).is_err());
    assert!(w.two_keys(&w.spender, (0, 99), raise.clone(), next.clone()).is_err());
    let kept = w.keys(&w.spender, BACKUP_A, 20);
    assert_eq!(
        w.two_keys(&w.spender, (0, BACKUP_A), raise.clone(), kept),
        Err(Some(RookError::BadKeys))
    );
    w.two_keys(&w.spender, (0, BACKUP_A), raise, next).unwrap();
    w.send(Some(&w.spender), &Address::generate(&w.env), BALANCE).unwrap();
}

/// A thief with one backup sees a two-key order coming and freezes first. The
/// order still wins, and the thief's backup is dropped instead of kept.
#[test]
fn front_running_an_order_does_not_void_it() {
    let w = World::new();
    w.takeover(1, BACKUP_B, &w.new_spender(66), 67).unwrap();
    let raise = Action::SetLimit(w.token.clone(), 200);
    let next = w.keys(&w.spender, 20, BACKUP_B);
    w.two_keys(&w.spender, (0, BACKUP_A), raise, next).unwrap();

    let state = w.client().state(&w.account);
    assert_eq!(state.status, Status::Normal);
    assert_eq!(state.keys.backups.get(1).unwrap().to_array(), [0; 32]);
    assert_eq!(state.limits.get(w.token.clone()).unwrap().daily, 200);
    assert_eq!(w.takeover(1, BACKUP_B, &w.new_spender(66), 67), Err(Some(RookError::BackupUsed)));
    // The owner fills the empty slot with the two keys they still hold.
    let next = w.keys(&w.spender, 21, 22);
    w.two_keys(&w.spender, (0, 20), Action::Rotate, next).unwrap();
}

#[test]
fn two_keys_can_approve_one_account_call() {
    let w = World::new();
    let e = &w.env;
    let rename = (0u32, String::from_str(e, "renamed")).into_val(e);
    let other = (0u32, String::from_str(e, "other")).into_val(e);
    let name = "update_context_rule_name";
    let call = call_hash(e, &w.account, &Symbol::new(e, name), &rename);
    let next = w.keys(&w.spender, 20, BACKUP_B);
    w.two_keys(&w.spender, (0, BACKUP_A), Action::Approve(call), next).unwrap();
    refused(w.call(None, &w.account, name, other), RookError::NotAllowed);
    w.call(None, &w.account, name, rename.clone()).unwrap();
    refused(w.call(None, &w.account, name, rename), RookError::NotAllowed);
}

#[test]
fn changing_the_spending_key_drops_the_queue() {
    let w = World::new();
    let thief = Address::generate(&w.env);
    w.queue(Some(&w.spender), &thief, 900).unwrap();
    let next = w.keys(&w.new_spender(2), 20, BACKUP_B);
    w.two_keys(&w.spender, (0, BACKUP_A), Action::Rotate, next).unwrap();
    w.wait(QUEUE_DELAY);
    refused(w.send(None, &thief, 900), RookError::OverLimit);
}

#[test]
fn delays_have_bounds() {
    let w = World::new();
    let next = w.keys(&w.spender, 20, BACKUP_B);
    let order = |action| w.two_keys(&w.spender, (0, BACKUP_A), action, next.clone());
    assert_eq!(order(Action::SetDelays(59, 60)), Err(Some(RookError::BadDelay)));
    assert_eq!(order(Action::SetDelays(60, 31 * DAY)), Err(Some(RookError::BadDelay)));
    order(Action::SetDelays(60, 60)).unwrap();
    assert_eq!(w.client().state(&w.account).takeover_delay, 60);
}

/// The contract and the off-chain signer agree on the bytes to sign.
#[test]
fn order_digest_matches() {
    let w = World::new();
    let order = rook_types::Order::TwoKeys(Action::Rotate, w.keys(&w.spender, 20, 21));
    let on_chain = w.client().order_digest(&w.account, &order).to_array();
    assert_eq!(on_chain, w.digest(order));
}
