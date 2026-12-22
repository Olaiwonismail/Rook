//! Testnet only: gives any address 1,000 test dollars. It must be the token's
//! admin. An address that already holds that much gets nothing more.
#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env};

/// 1,000 units of a token with 7 decimal places.
pub const AMOUNT: i128 = 1_000 * 10_000_000;

#[contracttype]
enum DataKey {
    Token,
}

#[contract]
pub struct TestFaucet;

#[contractimpl]
impl TestFaucet {
    pub fn __constructor(e: &Env, token: Address) {
        e.storage().instance().set(&DataKey::Token, &token);
    }

    /// Tops `to` up to 1,000.
    pub fn drip(e: &Env, to: Address) {
        let token: Address = e.storage().instance().get(&DataKey::Token).unwrap();
        let missing = AMOUNT - token::TokenClient::new(e, &token).balance(&to);
        if missing > 0 {
            token::StellarAssetClient::new(e, &token).mint(&to, &missing);
        }
    }
}
