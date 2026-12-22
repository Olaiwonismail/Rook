//! One test for every row of the "what goes wrong" table in the product doc.
use rook_policy::RookError;
use rook_tests::*;
use rook_types::Action;
use soroban_sdk::{testutils::Address as _, Address};

#[test]
fn spending_key_stolen() {
    let w = World::new();
    let thief = Address::generate(&w.env);
    let stolen = w.spender.clone();

    // The thief tries for everything, and gets only the daily limit.
    refused(w.send(Some(&stolen), &thief, BALANCE), RookError::OverLimit);
    w.send(Some(&stolen), &thief, DAILY).unwrap();
    refused(w.send(Some(&stolen), &thief, 1), RookError::OverLimit);
    w.queue(Some(&stolen), &thief, BALANCE - DAILY).unwrap();
    assert_eq!(w.client().state(&w.account).queue.len(), 1);

    // The owner uses one backup. Spending stops and the queue is dropped.
    let fresh = w.new_spender(2);
    w.takeover(0, BACKUP_A, &fresh, 20).unwrap();
    assert!(w.client().state(&w.account).queue.is_empty());
    refused(w.send(Some(&stolen), &thief, 1), RookError::Frozen);
    refused(w.queue(Some(&stolen), &thief, 1), RookError::Frozen);

    // The thief cannot cancel with the spending key and a made-up backup.
    let keys = w.keys(&stolen, 90, 91);
    for slot in [0, 1] {
        assert!(w.two_keys(&stolen, (slot, 90), Action::Rotate, keys.clone()).is_err());
    }
    assert_eq!(w.finish(), Err(Some(RookError::TooEarly)));

    // Even after the queue delay has passed, the dropped payment is gone.
    w.wait(QUEUE_DELAY);
    refused(w.send(None, &thief, BALANCE - DAILY), RookError::Frozen);
    w.finish().unwrap();
    refused(w.send(None, &thief, BALANCE - DAILY), RookError::OverLimit);

    // The new key is in charge and the stolen one is dead.
    assert!(w.send(Some(&stolen), &thief, 1).is_err());
    let shop = Address::generate(&w.env);
    w.send(Some(&fresh), &shop, 50).unwrap();
    assert_eq!(w.balance(&thief), DAILY);
    assert_eq!(w.balance(&w.account), BALANCE - DAILY - 50);
}

#[test]
fn spending_key_lost() {
    let w = World::new();
    let fresh = w.new_spender(2);
    w.takeover(1, BACKUP_B, &fresh, 20).unwrap();
    w.wait(TAKEOVER_DELAY - 1);
    assert_eq!(w.finish(), Err(Some(RookError::TooEarly)));
    w.wait(1);
    w.finish().unwrap();
    assert_eq!(w.balance(&w.account), BALANCE);
    assert_eq!(w.client().state(&w.account).keys, w.keys(&fresh, BACKUP_A, 20));
    w.send(Some(&fresh), &Address::generate(&w.env), 1).unwrap();
}

#[test]
fn one_backup_stolen() {
    let w = World::new();
    let thief_key = w.new_spender(66);
    w.takeover(1, BACKUP_B, &thief_key, 67).unwrap();

    // The other two keys beat it, and replace every key that was exposed.
    let next = w.keys(&w.spender, 20, 21);
    w.two_keys(&w.spender, (0, BACKUP_A), Action::Rotate, next.clone()).unwrap();
    assert_eq!(w.client().state(&w.account).keys, next);

    // The thief's takeover is over, and the stolen backup is worthless.
    w.wait(TAKEOVER_DELAY);
    assert_eq!(w.finish(), Err(Some(RookError::NotFrozen)));
    let replay = w.sign_takeover(BACKUP_B, &thief_key, 67);
    for slot in [0, 1] {
        assert_eq!(
            w.deliver_takeover(slot, &thief_key, 67, &replay),
            Err(Some(RookError::BadSignature))
        );
    }
    assert_eq!(w.balance(&w.account), BALANCE);
    w.send(Some(&w.spender), &Address::generate(&w.env), 1).unwrap();
}

#[test]
fn one_backup_lost() {
    let w = World::new();
    let next = w.keys(&w.spender, 20, 21);
    w.two_keys(&w.spender, (1, BACKUP_B), Action::Rotate, next).unwrap();
    // Whoever finds the lost card can do nothing with it.
    assert_eq!(w.takeover(0, BACKUP_A, &w.new_spender(66), 67), Err(Some(RookError::BadSignature)));
    // The replacement works.
    w.takeover(0, 20, &w.new_spender(2), 22).unwrap();
}

#[test]
fn ml_dsa_broken() {
    let w = World::new();
    // Move to a different kind of signature altogether.
    let verifier = w.env.register(Ed25519Verifier, ());
    let fresh = Spender::Ed25519(verifier, 3);
    w.takeover(0, BACKUP_A, &fresh, 20).unwrap();
    w.wait(TAKEOVER_DELAY);
    w.finish().unwrap();
    let shop = Address::generate(&w.env);
    assert!(w.send(Some(&w.spender), &shop, 1).is_err());
    w.send(Some(&fresh), &shop, 1).unwrap();
    assert_eq!(w.balance(&w.account), BALANCE - 1);
}

/// The documented limit of the design: with two keys, the thief wins.
#[test]
fn two_keys_stolen() {
    let w = World::new();
    let thief_key = w.new_spender(66);
    w.takeover(0, BACKUP_A, &w.new_spender(2), 20).unwrap();
    w.two_keys(&w.spender, (1, BACKUP_B), Action::Rotate, w.keys(&thief_key, 67, 68)).unwrap();
    let thief = Address::generate(&w.env);
    w.queue(Some(&thief_key), &thief, BALANCE).unwrap();
    w.wait(QUEUE_DELAY);
    w.send(None, &thief, BALANCE).unwrap();
    assert_eq!(w.balance(&w.account), 0);
}
