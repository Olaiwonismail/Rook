//! The factory deploys the account from wasm, so these need a wasm build.
//! `scripts/test.sh` makes one and runs them; plain `cargo test` skips them.
use rook_account::RookAccountClient;
use rook_factory::{Config, RookFactoryClient, Setup};
use rook_policy::RookError;
use rook_tests::*;
use soroban_sdk::{testutils::Address as _, vec, Address, BytesN, Map};
use stellar_accounts::smart_account::ContextRuleType;

fn factory(w: &World) -> RookFactoryClient<'_> {
    let code = wasm("rook_account").expect("set ROOK_WASM_DIR");
    let config = Config {
        account_wasm: w.env.deployer().upload_contract_wasm(code.as_slice()),
        rook: w.rook.clone(),
        ml_dsa_verifier: w.ml_dsa.clone(),
    };
    let factory = wasm("rook_factory").unwrap();
    let id = w.env.register(factory.as_slice(), (config,));
    RookFactoryClient::new(&w.env, &id)
}

fn setup(w: &World) -> Setup {
    Setup {
        spend_key: w.spender.public(&w.env).key.try_into().unwrap(),
        backups: vec![&w.env, w.backup(BACKUP_A), w.backup(BACKUP_B)],
        limits: Map::from_array(&w.env, [(w.token.clone(), DAILY)]),
        queue_delay: QUEUE_DELAY,
        takeover_delay: TAKEOVER_DELAY,
        salt: BytesN::from_array(&w.env, &[0; 32]),
    }
}

#[test]
#[ignore = "needs the wasm build: run scripts/test.sh"]
fn factory_account_has_one_rule_and_works() {
    let mut w = World::new();
    let account = {
        let factory = factory(&w);
        let setup = setup(&w);
        let predicted = factory.address_of(&setup);
        assert_eq!(factory.create(&setup), predicted);
        // Different keys get a different address, so nobody can squat on it.
        let other = Setup { spend_key: BytesN::from_array(&w.env, &[9; 32]), ..setup };
        assert_ne!(factory.address_of(&other), predicted);
        predicted
    };
    w.fund(&account);
    w.account = account;

    let client = RookAccountClient::new(&w.env, &w.account);
    assert_eq!(client.get_context_rules_count(), 1);
    let rule = client.get_context_rule(&0);
    assert_eq!(rule.context_type, ContextRuleType::Default);
    assert_eq!(rule.policies, vec![&w.env, w.rook.clone()]);
    assert_eq!(rule.signers.len(), 1);

    let shop = Address::generate(&w.env);
    w.send(Some(&w.spender), &shop, DAILY).unwrap();
    refused(w.send(Some(&w.spender), &shop, 1), RookError::OverLimit);
    w.takeover(0, BACKUP_A, &w.new_spender(2), 20).unwrap();
    refused(w.send(Some(&w.spender), &shop, 0), RookError::Frozen);
}

#[test]
#[ignore = "needs the wasm build: run scripts/test.sh"]
fn factory_refuses_bad_backups() {
    let w = World::new();
    let factory = factory(&w);
    let twice = vec![&w.env, w.backup(BACKUP_A), w.backup(BACKUP_A)];
    assert!(factory.try_create(&Setup { backups: twice, ..setup(&w) }).is_err());
    let one = vec![&w.env, w.backup(BACKUP_A)];
    assert!(factory.try_create(&Setup { backups: one, ..setup(&w) }).is_err());
}
