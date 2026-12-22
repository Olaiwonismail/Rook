//! An OpenZeppelin smart account whose only rule is Rook.
//!
//! The constructor writes the rule itself, so an account cannot be created
//! with another rule that would let the spending key around the policy.
#![no_std]
use rook_types::Params;
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    map, vec,
    xdr::ToXdr,
    Address, BytesN, ContractExecutable, Env, IntoVal, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint,
    Signer, SmartAccount, SmartAccountError,
};

#[contract]
pub struct RookAccount;

#[contractimpl]
impl RookAccount {
    pub fn __constructor(e: &Env, rook: Address, params: Params) {
        // Rook is the signer: it looks up this account's current spending key.
        let signer = Signer::External(rook.clone(), e.current_contract_address().to_xdr(e));
        smart_account::add_context_rule(
            e,
            &ContextRuleType::Default,
            &String::from_str(e, "rook"),
            None,
            &vec![e, signer],
            &map![e, (rook, params.into_val(e))],
        );
    }

    /// Replaces the account's code. Needs a two-key approval, like every other
    /// call on the account itself.
    pub fn upgrade(e: &Env, wasm_hash: BytesN<32>) {
        e.current_contract_address().require_auth();
        e.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }
}

#[contractimpl]
impl CustomAccountInterface for RookAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for RookAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for RookAccount {}
