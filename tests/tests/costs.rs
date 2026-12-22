//! What the wasm costs to run, against the 400M instructions a transaction may
//! use. Shown by `./scripts/test.sh --test costs -- --nocapture`.
use rook_tests::{ots::OtsKey, *};
use soroban_sdk::{testutils::Address as _, vec, Address, Bytes, BytesN, IntoVal};
use stellar_accounts::verifiers::VerifierClient;

const TX_LIMIT: i64 = 400_000_000;

fn report(w: &World, what: &str) {
    let used = w.env.cost_estimate().resources();
    let (cpu, reads, writes) = (used.instructions, used.disk_read_bytes, used.write_bytes);
    let share = cpu as f64 * 100.0 / TX_LIMIT as f64;
    println!("{what}: {cpu} instructions ({share:.1}%), {reads} B read, {writes} B written");
    assert!(cpu < TX_LIMIT / 4, "{what} is too expensive");
}

#[test]
#[ignore = "needs the wasm build: run scripts/test.sh"]
fn costs() {
    let w = World::new();
    let e = &w.env;
    assert!(wasm("rook_policy").is_some(), "set ROOK_WASM_DIR");

    let id = e.register(wasm("rook_ots_verifier").unwrap().as_slice(), ());
    let ots = VerifierClient::new(e, &id);
    let mut all = Vec::new();
    for seed in 0..40u8 {
        let key = BytesN::from_array(e, &OtsKey::new(seed).public());
        let message = [seed; 32];
        let sig = Bytes::from_slice(e, &OtsKey::new(seed).sign(&message));
        assert!(ots.verify(&Bytes::from_array(e, &message), &key.into_val(e), &sig.into_val(e)));
        all.push(e.cost_estimate().resources().instructions);
    }
    println!(
        "one-time verify, 40 signatures: average {}, highest {}",
        all.iter().sum::<i64>() / 40,
        all.iter().max().unwrap()
    );

    let spend = w.spender.public(e);
    let message = [7u8; 32];
    let sig = w.spender.sign(e, &message);
    assert!(VerifierClient::new(e, &spend.verifier).verify(
        &Bytes::from_array(e, &message),
        &spend.key.into_val(e),
        &sig.into_val(e)
    ));
    report(&w, "ML-DSA-65 verify");

    let shop = Address::generate(e);
    w.send(Some(&w.spender), &shop, 1).unwrap();
    report(&w, "payment within the limit");
    w.queue(Some(&w.spender), &shop, 500).unwrap();
    report(&w, "queue a payment");
    w.takeover(0, BACKUP_A, &w.new_spender(2), 20).unwrap();
    report(&w, "start a takeover");
    let next = rook_types::Keys {
        spend: w.spender.public(e),
        backups: vec![e, w.backup(21), w.backup(22)],
    };
    w.two_keys(&w.spender, (1, BACKUP_B), rook_types::Action::Rotate, next).unwrap();
    report(&w, "beat a takeover");
}
