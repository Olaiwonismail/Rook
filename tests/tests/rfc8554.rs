//! RFC 8554, appendix F, test case 2: the top-level LMS signature, which uses
//! the same parameter set as the backups (LMOTS_SHA256_N32_W4).
//!
//! The RFC publishes the root of a tree of one-time keys, not each key. So the
//! test takes the key the contract code recovers, climbs the published path,
//! and checks that it reaches the published root.
use rook_ots_verifier::{OtsVerifier, OtsVerifierClient, SIG_LEN};
use rook_tests::{
    ots::OtsKey,
    rfc::{public_key, I, PATH, Q, ROOT},
};
use sha2::{Digest, Sha256};
use soroban_sdk::{Bytes, BytesN, IntoVal};

#[test]
fn rfc_vector_reaches_the_published_root() {
    let e = rook_tests::new_env();
    let key = public_key(&e);

    let id = hex::decode(I).unwrap();
    let hash = |node: u32, tag: [u8; 2], parts: &[&[u8]]| -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(&id);
        h.update(node.to_be_bytes());
        h.update(tag);
        parts.iter().for_each(|p| h.update(p));
        h.finalize().into()
    };
    let mut node = (1 << PATH.len()) + u32::from_str_radix(Q, 16).unwrap();
    let mut value = hash(node, [0x82, 0x82], &[&key]);
    for sibling in PATH {
        let sibling = hex::decode(sibling).unwrap();
        let pair: [&[u8]; 2] = if node % 2 == 1 { [&sibling, &value] } else { [&value, &sibling] };
        node /= 2;
        value = hash(node, [0x83, 0x83], &pair);
    }
    assert_eq!(hex::encode(value), ROOT);
}

#[test]
fn verifier_accepts_the_key_and_rejects_any_change() {
    let e = rook_tests::new_env();
    let id = match rook_tests::wasm("rook_ots_verifier") {
        Some(code) => e.register(code.as_slice(), ()),
        None => e.register(OtsVerifier, ()),
    };
    let client = OtsVerifierClient::new(&e, &id);
    let message = Bytes::from_array(&e, &[42; 32]);
    let public = BytesN::from_array(&e, &OtsKey::new(1).public());
    let sig = OtsKey::new(1).sign(&[42; 32]);
    let check = |m: &Bytes, k: &BytesN<32>, s: &[u8]| {
        client.verify(m, k, &Bytes::from_slice(&e, s).into_val(&e))
    };
    assert!(check(&message, &public, &sig));
    // One flipped bit in each part: I, q, C, first, middle and last chain.
    for index in [0, 16, 20, 52, 1000, SIG_LEN - 1] {
        let mut bad = sig.clone();
        bad[index] ^= 1;
        assert!(!check(&message, &public, &bad), "byte {index}");
    }
    assert!(!check(&Bytes::from_array(&e, &[43; 32]), &public, &sig));
    assert!(!check(&message, &BytesN::from_array(&e, &OtsKey::new(2).public()), &sig));
    assert!(!check(&message, &public, &sig[..SIG_LEN - 1]));
    assert!(!check(&message, &public, &[]));
}
