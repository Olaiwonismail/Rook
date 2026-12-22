//! Types shared by the Rook contracts, and the exact bytes the keys sign.
#![no_std]
use soroban_sdk::{
    contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, Val, Vec,
};

/// A spending key: the contract that checks it, and what that contract needs
/// to recognise it. Naming the verifier here is what lets a takeover move the
/// account to a different kind of signature.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpendKey {
    pub verifier: Address,
    pub key: Bytes,
}

/// All three key slots. `backups` always holds two LM-OTS public keys.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Keys {
    pub spend: SpendKey,
    pub backups: Vec<BytesN<32>>,
}

/// Setup parameters. Delays are in seconds; limits are per token, per 24h.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Params {
    pub keys: Keys,
    pub limits: Map<Address, i128>,
    pub queue_delay: u64,
    pub takeover_delay: u64,
}

/// What the spending key and one backup can do together.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Only replace keys (and beat a takeover, as every two-key order does).
    Rotate,
    /// Set the daily limit for a token. Zero means everything is queued.
    SetLimit(Address, i128),
    /// Set the queue and takeover delays, in seconds.
    SetDelays(u64, u64),
    /// Allow one specific call by the account, once. See [`call_hash`].
    Approve(BytesN<32>),
}

/// An order signed by a backup key.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Order {
    /// Signed by one backup: the new spending key, and the backup that
    /// replaces the one being used.
    Takeover(SpendKey, BytesN<32>),
    /// Signed by the spending key and one backup: what to do, and the full set
    /// of keys afterwards.
    TwoKeys(Action, Keys),
}

/// Binds an order to one network, one Rook contract and one account.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub network: BytesN<32>,
    pub rook: Address,
    pub account: Address,
    pub order: Order,
}

const DOMAIN: &[u8] = b"ROOK-ORDER-V1";

impl Message {
    /// The 32 bytes that keys sign: `sha256("ROOK-ORDER-V1" || xdr(message))`.
    pub fn digest(&self, e: &Env) -> BytesN<32> {
        let mut bytes = Bytes::from_slice(e, DOMAIN);
        bytes.append(&self.clone().to_xdr(e));
        e.crypto().sha256(&bytes).to_bytes()
    }
}

/// Identifies one exact contract call, for [`Action::Approve`].
pub fn call_hash(e: &Env, contract: &Address, fn_name: &Symbol, args: &Vec<Val>) -> BytesN<32> {
    let call: Vec<Val> = (contract.clone(), fn_name.clone(), args.clone()).into_val(e);
    e.crypto().sha256(&call.to_xdr(e)).to_bytes()
}
