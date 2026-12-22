//! Checks LM-OTS one-time signatures, LMOTS_SHA256_N32_W4 from RFC 8554.
//!
//! The stored key is the 32-byte `K` from section 4.3. `K` hashes the key's
//! identifiers `I` and `q`, so they can travel with the signature:
//! `sig_data = I (16) || q (4) || C (32) || y[0..67] (67 * 32)`.
//!
//! A one-time key must never sign two different messages. This contract is
//! stateless and cannot enforce that; Rook retires a key once it is used.
#![no_std]
use soroban_sdk::{contract, contractimpl, Bytes, BytesN, Env, Vec};
use stellar_accounts::verifiers::Verifier;

const N: usize = 32;
/// Number of hash chains: 64 for the digest and 3 for the checksum.
const P: usize = 67;
/// Last position in a chain, `2^w - 1`.
const CHAIN_END: u8 = 15;
/// `I || q`, the prefix of every hash.
const ID: usize = 20;
pub const SIG_LEN: usize = ID + N + P * N;

const D_PBLC: [u8; 2] = [0x80, 0x80];
const D_MESG: [u8; 2] = [0x81, 0x81];

#[contract]
pub struct OtsVerifier;

/// Computes the public key `K` that `sig` belongs to for `message` (RFC 8554,
/// algorithm 4b). The signature is valid if and only if it is the signer's `K`.
pub fn candidate_key(e: &Env, message: &Bytes, sig: &[u8; SIG_LEN]) -> BytesN<32> {
    let id = &sig[..ID];

    let mut preimage = Bytes::from_slice(e, id);
    preimage.extend_from_array(&D_MESG);
    preimage.extend_from_slice(&sig[ID..ID + N]);
    preimage.append(message);
    let q = e.crypto().sha256(&preimage).to_array();

    // Digest nibbles, then the top three nibbles of the 16-bit checksum.
    let mut digits = [0u8; P];
    let mut checksum = 0u16;
    for i in 0..2 * N {
        digits[i] = if i % 2 == 0 { q[i / 2] >> 4 } else { q[i / 2] & 0x0f };
        checksum += (CHAIN_END - digits[i]) as u16;
    }
    digits[64] = (checksum >> 8) as u8 & 0x0f;
    digits[65] = (checksum >> 4) as u8 & 0x0f;
    digits[66] = checksum as u8 & 0x0f;

    let mut key = Bytes::from_slice(e, id);
    key.extend_from_array(&D_PBLC);

    // One chain step hashes `I || q || i (2) || j (1) || previous (32)`.
    let mut step = [0u8; ID + 3 + N];
    step[..ID].copy_from_slice(id);
    for (i, digit) in digits.iter().enumerate() {
        let start = ID + N + i * N;
        step[ID..ID + 2].copy_from_slice(&(i as u16).to_be_bytes());
        step[ID + 3..].copy_from_slice(&sig[start..start + N]);
        for j in *digit..CHAIN_END {
            step[ID + 2] = j;
            let next = e.crypto().sha256(&Bytes::from_array(e, &step)).to_array();
            step[ID + 3..].copy_from_slice(&next);
        }
        key.extend_from_slice(&step[ID + 3..]);
    }
    e.crypto().sha256(&key).to_bytes()
}

#[contractimpl]
impl Verifier for OtsVerifier {
    type KeyData = BytesN<32>;
    type SigData = Bytes;

    fn verify(e: &Env, hash: Bytes, key_data: BytesN<32>, sig_data: Bytes) -> bool {
        if sig_data.len() as usize != SIG_LEN {
            return false;
        }
        let mut sig = [0u8; SIG_LEN];
        sig_data.copy_into_slice(&mut sig);
        candidate_key(e, &hash, &sig) == key_data
    }

    fn canonicalize_key(_e: &Env, key_data: BytesN<32>) -> Bytes {
        key_data.into()
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        Vec::from_iter(e, key_data.iter().map(Bytes::from))
    }
}
