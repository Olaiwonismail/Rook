//! Creates a Rook account and all its rules in one transaction.
//!
//! The address commits to every setup parameter, so nobody can claim it first
//! with different keys.
#![no_std]
use rook_types::{Keys, Params, SpendKey};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, xdr::ToXdr, Address, BytesN,
    ContractExecutable, Env, Map, Vec,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub account_wasm: BytesN<32>,
    pub rook: Address,
    pub ml_dsa_verifier: Address,
}

#[contracttype]
enum DataKey {
    Config,
}

/// What a wallet chooses for a new account.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Setup {
    /// SHA-256 of the ML-DSA-65 public key.
    pub spend_key: BytesN<32>,
    pub backups: Vec<BytesN<32>>,
    pub limits: Map<Address, i128>,
    pub queue_delay: u64,
    pub takeover_delay: u64,
    pub salt: BytesN<32>,
}

#[contractevent]
pub struct AccountCreated {
    #[topic]
    pub account: Address,
}

#[contract]
pub struct RookFactory;

#[contractimpl]
impl RookFactory {
    pub fn __constructor(e: &Env, config: Config) {
        e.storage().instance().set(&DataKey::Config, &config);
    }

    pub fn config(e: &Env) -> Config {
        e.storage().instance().get(&DataKey::Config).unwrap()
    }

    /// The address `create` will use for this setup.
    pub fn address_of(e: &Env, setup: Setup) -> Address {
        e.deployer().with_current_contract(chain_salt(e, &setup)).deployed_address()
    }

    pub fn create(e: &Env, setup: Setup) -> Address {
        let config = Self::config(e);
        let salt = chain_salt(e, &setup);
        let params = Params {
            keys: Keys {
                spend: SpendKey { verifier: config.ml_dsa_verifier, key: setup.spend_key.into() },
                backups: setup.backups,
            },
            limits: setup.limits,
            queue_delay: setup.queue_delay,
            takeover_delay: setup.takeover_delay,
        };
        let account = e
            .deployer()
            .with_current_contract(salt)
            .deploy_contract(ContractExecutable::Wasm(config.account_wasm), (config.rook, params));
        AccountCreated { account: account.clone() }.publish(e);
        account
    }
}

fn chain_salt(e: &Env, setup: &Setup) -> BytesN<32> {
    e.crypto().sha256(&setup.clone().to_xdr(e)).to_bytes()
}
