//! Signs with the throwaway test keys, for trying Rook on testnet by hand.
//!
//! Every key here comes from a public one-byte seed. Never fund one for real.
//!
//!   sign ots-public <seed>            sign ots <seed> <digest hex>
//!   sign ml-dsa-public <seed>         sign ml-dsa <seed> <digest hex>
//!   sign fixture                      JSON for web/test/fixture.json
//!   sign rfc                          key, message and signature from RFC 8554
use rook_tests::{new_env, ots::OtsKey, rfc, Spender};
use rook_types::{Action, Keys, Message, Order, SpendKey};
use soroban_sdk::{testutils::Address as _, vec, Address, Bytes, BytesN, Env};

/// Values the TypeScript signer must reproduce exactly.
fn fixture(e: &Env) -> String {
    let message = [7u8; 32];
    let (id, secret) = OtsKey::new(1).parts();
    let sig = OtsKey::new(1).sign(&message);
    let spender = Spender::MlDsa(Address::generate(e), 1);

    let contract = |byte| Address::from_string_bytes(&strkey(e, byte));
    let spend = SpendKey { verifier: contract(3), key: Bytes::from_array(e, &[4; 32]) };
    let backup = |byte| BytesN::from_array(e, &[byte; 32]);
    let next = Keys { spend: spend.clone(), backups: vec![e, backup(5), backup(6)] };
    let digest = |order| {
        let network =
            e.crypto().sha256(&Bytes::from_slice(e, b"Test SDF Network ; September 2015"));
        let message =
            Message { network: network.to_bytes(), rook: contract(1), account: contract(2), order };
        hex::encode(message.digest(e).to_array())
    };
    let fields = [
        ("message", hex::encode(message)),
        ("otsId", hex::encode(id)),
        ("otsSecret", hex::encode(secret)),
        ("otsPublic", hex::encode(OtsKey::new(1).public())),
        ("otsSignature", hex::encode(sig)),
        ("mlDsaSeed", hex::encode([1u8; 32])),
        ("mlDsaHash", hex::encode(spender.public(e).key.to_alloc_vec())),
        ("mlDsaSignature", hex::encode(spender.sign(e, &message).to_alloc_vec())),
        ("takeover", digest(Order::Takeover(spend, backup(5)))),
        ("rotate", digest(Order::TwoKeys(Action::Rotate, next.clone()))),
        ("setLimit", digest(Order::TwoKeys(Action::SetLimit(contract(7), 1 << 70), next.clone()))),
        ("setDelays", digest(Order::TwoKeys(Action::SetDelays(60, 3600), next))),
    ];
    let lines: Vec<String> = fields.iter().map(|(k, v)| format!("  \"{k}\": \"{v}\"")).collect();
    format!("{{\n{}\n}}", lines.join(",\n"))
}

/// The address of the contract whose id is `byte` repeated.
fn strkey(e: &Env, byte: u8) -> Bytes {
    let id = soroban_sdk::xdr::ContractId(soroban_sdk::xdr::Hash([byte; 32]));
    let text = soroban_sdk::xdr::ScAddress::Contract(id).to_string();
    Bytes::from_slice(e, text.as_bytes())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let seed = || args[1].parse::<u8>().expect("seed is a number from 0 to 255");
    let digest = || hex::decode(&args[2]).expect("digest is hex");
    let e = new_env();
    let spender = |seed| Spender::MlDsa(Address::generate(&e), seed);
    match args.first().map(String::as_str) {
        Some("ots-public") => println!("{}", hex::encode(OtsKey::new(seed()).public())),
        Some("ots") => println!("{}", hex::encode(OtsKey::new(seed()).sign(&digest()))),
        Some("ml-dsa-public") => {
            println!("{}", hex::encode(spender(seed()).public(&e).key.to_alloc_vec()))
        }
        Some("ml-dsa") => {
            println!("{}", hex::encode(spender(seed()).sign(&e, &digest()).to_alloc_vec()))
        }
        Some("fixture") => println!("{}", fixture(&e)),
        Some("rfc") => println!(
            "{} {} {}",
            hex::encode(rfc::public_key(&e)),
            rfc::MESSAGE,
            hex::encode(rfc::signature())
        ),
        _ => panic!("usage: see the top of tests/examples/sign.rs"),
    }
}
