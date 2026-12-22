//! Checks ML-DSA-65 signatures with the Protocol 30 host function.
//!
//! The account stores only the SHA-256 of the public key. The full key travels
//! with each signature: `sig_data = public key (1952) || signature (3309)`.
#![no_std]
use soroban_sdk::{contract, contractimpl, Bytes, BytesN, Env, Vec};
use stellar_accounts::verifiers::Verifier;

pub const PUBLIC_KEY_LEN: u32 = 1952;
pub const SIGNATURE_LEN: u32 = 3309;

#[contract]
pub struct MlDsaVerifier;

#[contractimpl]
impl Verifier for MlDsaVerifier {
    type KeyData = BytesN<32>;
    type SigData = Bytes;

    /// Returns false for the wrong key or a wrong length, and panics (as the
    /// host function does) when the signature itself is invalid.
    fn verify(e: &Env, hash: Bytes, key_data: BytesN<32>, sig_data: Bytes) -> bool {
        if sig_data.len() != PUBLIC_KEY_LEN + SIGNATURE_LEN {
            return false;
        }
        let public_key = sig_data.slice(..PUBLIC_KEY_LEN);
        if e.crypto().sha256(&public_key).to_bytes() != key_data {
            return false;
        }
        let public_key: BytesN<1952> = public_key.try_into().unwrap();
        let signature: BytesN<3309> = sig_data.slice(PUBLIC_KEY_LEN..).try_into().unwrap();
        e.crypto().ml_dsa_65_verify(&public_key, &hash, &signature, &Bytes::new(e));
        true
    }

    fn canonicalize_key(_e: &Env, key_data: BytesN<32>) -> Bytes {
        key_data.into()
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        Vec::from_iter(e, key_data.iter().map(Bytes::from))
    }
}
