//! Test harness: a Rook deployment with real signatures and no mocked auth.
//!
//! Contracts run natively by default. With `ROOK_WASM_DIR` set they run from
//! the built wasm instead, which is what `scripts/test.sh` does.
pub mod ots;
pub mod rfc;

use ed25519_dalek::Signer as _;
use ml_dsa::{EncodedSignature, Keypair, MlDsa65, SigningKey};
use ots::OtsKey;
use rook_policy::{Rook, RookClient, RookError};
use rook_types::{Action, Keys, Message, Order, Params, SpendKey};
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, ToXdr as _, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, TryFromVal, Val,
};
use stellar_accounts::{
    smart_account::{AuthDigestPreimage, AuthPayload, Signer},
    verifiers::Verifier,
};

pub const DAY: u64 = 86_400;
pub const QUEUE_DELAY: u64 = 2 * DAY;
pub const TAKEOVER_DELAY: u64 = DAY;
pub const DAILY: i128 = 100;
pub const BALANCE: i128 = 1_000;

/// Stands in for "a new type of signature" when ML-DSA is broken.
#[contract]
pub struct Ed25519Verifier;

#[contractimpl]
impl Verifier for Ed25519Verifier {
    type KeyData = BytesN<32>;
    type SigData = BytesN<64>;
    fn verify(e: &Env, hash: Bytes, key: BytesN<32>, sig: BytesN<64>) -> bool {
        e.crypto().ed25519_verify(&key, &hash, &sig);
        true
    }
    fn canonicalize_key(_e: &Env, key: BytesN<32>) -> Bytes {
        key.into()
    }
    fn batch_canonicalize_key(
        e: &Env,
        keys: soroban_sdk::Vec<BytesN<32>>,
    ) -> soroban_sdk::Vec<Bytes> {
        soroban_sdk::Vec::from_iter(e, keys.iter().map(Bytes::from))
    }
}

/// A spending key, and the contract that checks it.
#[derive(Clone)]
pub enum Spender {
    MlDsa(Address, u8),
    Ed25519(Address, u8),
}

impl Spender {
    fn ml_dsa(seed: u8) -> SigningKey<MlDsa65> {
        SigningKey::<MlDsa65>::from_seed(&[seed; 32].into())
    }

    pub fn public(&self, e: &Env) -> SpendKey {
        match self {
            Spender::MlDsa(verifier, seed) => {
                let pk = Self::ml_dsa(*seed).verifying_key().encode();
                let hash = e.crypto().sha256(&Bytes::from_slice(e, &pk));
                SpendKey { verifier: verifier.clone(), key: hash.to_bytes().into() }
            }
            Spender::Ed25519(verifier, seed) => {
                let pk = ed25519_dalek::SigningKey::from_bytes(&[*seed; 32]).verifying_key();
                SpendKey { verifier: verifier.clone(), key: Bytes::from_array(e, pk.as_bytes()) }
            }
        }
    }

    pub fn sign(&self, e: &Env, message: &[u8]) -> Bytes {
        match self {
            Spender::MlDsa(_, seed) => {
                let sk = Self::ml_dsa(*seed);
                let sig: EncodedSignature<MlDsa65> =
                    sk.expanded_key().sign_deterministic(message, &[]).unwrap().encode();
                let mut out = Bytes::from_slice(e, &sk.verifying_key().encode());
                out.extend_from_slice(&sig);
                out
            }
            Spender::Ed25519(_, seed) => {
                let sk = ed25519_dalek::SigningKey::from_bytes(&[*seed; 32]);
                Bytes::from_array(e, &sk.sign(message).to_bytes())
            }
        }
    }
}

/// An environment that does not write a snapshot file for every test.
pub fn new_env() -> Env {
    Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false })
}

pub fn wasm(name: &str) -> Option<Vec<u8>> {
    let dir = std::env::var("ROOK_WASM_DIR").ok()?;
    let path = format!("{dir}/{name}.wasm");
    Some(std::fs::read(&path).unwrap_or_else(|err| panic!("{path}: {err}")))
}

macro_rules! register {
    ($env:expr, $name:literal, $native:expr, $args:expr) => {
        match $crate::wasm($name) {
            Some(code) => $env.register(code.as_slice(), $args),
            None => $env.register($native, $args),
        }
    };
}

pub struct World {
    pub env: Env,
    pub rook: Address,
    pub ml_dsa: Address,
    pub token: Address,
    pub account: Address,
    pub spender: Spender,
}

/// Seeds of the two backups every test account starts with.
pub const BACKUP_A: u8 = 10;
pub const BACKUP_B: u8 = 11;

impl World {
    pub fn new() -> Self {
        let env = new_env();
        env.ledger().set_timestamp(1_766_400_000);
        let ots = register!(env, "rook_ots_verifier", rook_ots_verifier::OtsVerifier, ());
        let ml_dsa =
            register!(env, "rook_ml_dsa_verifier", rook_ml_dsa_verifier::MlDsaVerifier, ());
        let rook = register!(env, "rook_policy", Rook, (ots,));
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let spender = Spender::MlDsa(ml_dsa.clone(), 1);
        let mut world = World { account: rook.clone(), env, rook, ml_dsa, token, spender };
        world.account = world.new_account(BACKUP_A, BACKUP_B);
        world
    }

    pub fn new_account(&self, a: u8, b: u8) -> Address {
        let params = self.params(a, b);
        let args = (self.rook.clone(), params);
        let account = register!(self.env, "rook_account", rook_account::RookAccount, args);
        self.fund(&account);
        account
    }

    pub fn params(&self, a: u8, b: u8) -> Params {
        let e = &self.env;
        Params {
            keys: self.keys(&self.spender, a, b),
            limits: Map::from_array(e, [(self.token.clone(), DAILY)]),
            queue_delay: QUEUE_DELAY,
            takeover_delay: TAKEOVER_DELAY,
        }
    }

    pub fn fund(&self, account: &Address) {
        self.env.mock_all_auths();
        StellarAssetClient::new(&self.env, &self.token).mint(account, &BALANCE);
        self.env.set_auths(&[]);
    }

    pub fn keys(&self, spender: &Spender, a: u8, b: u8) -> Keys {
        let backups = vec![&self.env, self.backup(a), self.backup(b)];
        Keys { spend: spender.public(&self.env), backups }
    }

    pub fn backup(&self, seed: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &OtsKey::new(seed).public())
    }

    pub fn new_spender(&self, seed: u8) -> Spender {
        Spender::MlDsa(self.ml_dsa.clone(), seed)
    }

    pub fn client(&self) -> RookClient<'_> {
        RookClient::new(&self.env, &self.rook)
    }

    pub fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }

    pub fn wait(&self, seconds: u64) {
        self.env.ledger().with_mut(|l| l.timestamp += seconds);
    }

    /// Authorizes one call by the account, signed by `signer` if given.
    pub fn authorize(
        &self,
        signer: Option<&Spender>,
        contract: &Address,
        function: &str,
        args: soroban_sdk::Vec<Val>,
    ) {
        let e = &self.env;
        let sc_args: Vec<ScVal> =
            args.iter().map(|v| ScVal::try_from_val(e, &v).unwrap()).collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.into(),
                function_name: function.try_into().unwrap(),
                args: sc_args.try_into().unwrap(),
            }),
            sub_invocations: Default::default(),
        };
        let nonce = i64::from(u32::from_be_bytes(BytesN::<4>::random_from(e)));
        let expires = e.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expires,
            invocation: invocation.clone(),
        });
        let payload =
            e.crypto().sha256(&Bytes::from_slice(e, &preimage.to_xdr(Limits::none()).unwrap()));
        let context_rule_ids = vec![e, 0u32];
        let digest = AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: payload.to_bytes(),
            context_rule_ids: context_rule_ids.clone(),
        }
        .digest(e);
        let mut signers = Map::new(e);
        if let Some(signer) = signer {
            signers.set(
                Signer::External(self.rook.clone(), self.account.clone().to_xdr(e)),
                signer.sign(e, &digest.to_array()),
            );
        }
        let signature: Val = AuthPayload { signers, context_rule_ids }.into_val(e);
        e.set_auths(&[SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.account).into(),
                nonce,
                signature_expiration_ledger: expires,
                signature: ScVal::try_from_val(e, &signature).unwrap(),
            }),
            root_invocation: invocation,
        }]);
    }

    /// The host's log of the latest call. It starts afresh on every call.
    fn diagnostics(&self) -> Vec<String> {
        let events = self.env.host().get_diagnostic_events().unwrap().0;
        events.iter().map(|event| event.to_string()).collect()
    }

    /// Calls any contract with the account's authorization. On failure returns
    /// the diagnostic log, which names the contract error.
    pub fn call(
        &self,
        signer: Option<&Spender>,
        contract: &Address,
        function: &str,
        args: soroban_sdk::Vec<Val>,
    ) -> Result<Val, String> {
        let e = &self.env;
        self.authorize(signer, contract, function, args.clone());
        let result = e.try_invoke_contract::<Val, soroban_sdk::Error>(
            contract,
            &Symbol::new(e, function),
            args,
        );
        e.set_auths(&[]);
        match result {
            Ok(value) => Ok(value.unwrap()),
            Err(_) => Err(self.diagnostics().join("\n")),
        }
    }

    pub fn send(
        &self,
        signer: Option<&Spender>,
        to: &Address,
        amount: i128,
    ) -> Result<Val, String> {
        let e = &self.env;
        let args = (self.account.clone(), to.clone(), amount).into_val(e);
        self.call(signer, &self.token, "transfer", args)
    }

    /// Calls a Rook function through the account's `execute`.
    pub fn execute(
        &self,
        signer: Option<&Spender>,
        target: &Address,
        function: &str,
        args: soroban_sdk::Vec<Val>,
    ) -> Result<Val, String> {
        let e = &self.env;
        let args = (target.clone(), Symbol::new(e, function), args).into_val(e);
        self.call(signer, &self.account, "execute", args)
    }

    pub fn queue(
        &self,
        signer: Option<&Spender>,
        to: &Address,
        amount: i128,
    ) -> Result<Val, String> {
        let e = &self.env;
        let args = (self.account.clone(), self.token.clone(), to.clone(), amount).into_val(e);
        self.execute(signer, &self.rook, "queue_payment", args)
    }

    /// The digest computed off chain, the way a wallet would.
    pub fn digest(&self, order: Order) -> [u8; 32] {
        let message = Message {
            network: self.env.ledger().network_id(),
            rook: self.rook.clone(),
            account: self.account.clone(),
            order,
        };
        message.digest(&self.env).to_array()
    }

    /// Signs a takeover with the backup from `seed`, without sending it.
    pub fn sign_takeover(&self, seed: u8, spend: &Spender, next_backup: u8) -> Bytes {
        let order = Order::Takeover(spend.public(&self.env), self.backup(next_backup));
        Bytes::from_slice(&self.env, &OtsKey::new(seed).sign(&self.digest(order)))
    }

    pub fn takeover(
        &self,
        slot: u32,
        seed: u8,
        spend: &Spender,
        next_backup: u8,
    ) -> Result<(), Refusal> {
        let sig = self.sign_takeover(seed, spend, next_backup);
        self.deliver_takeover(slot, spend, next_backup, &sig)
    }

    pub fn deliver_takeover(
        &self,
        slot: u32,
        spend: &Spender,
        next_backup: u8,
        sig: &Bytes,
    ) -> Result<(), Refusal> {
        flatten(self.client().try_start_takeover(
            &self.account,
            &slot,
            &spend.public(&self.env),
            &self.backup(next_backup),
            sig,
        ))
    }

    pub fn finish(&self) -> Result<(), Refusal> {
        flatten(self.client().try_finish_takeover(&self.account))
    }

    /// A two-key order signed by `spend` and the backup from `seed`.
    pub fn two_keys(
        &self,
        spend: &Spender,
        (slot, seed): (u32, u8),
        action: Action,
        next: Keys,
    ) -> Result<(), Refusal> {
        let e = &self.env;
        let digest = self.digest(Order::TwoKeys(action.clone(), next.clone()));
        flatten(self.client().try_two_keys(
            &self.account,
            &action,
            &next,
            &slot,
            &spend.sign(e, &digest),
            &Bytes::from_slice(e, &OtsKey::new(seed).sign(&digest)),
        ))
    }
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

type Call<C> = Result<Result<(), C>, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>;

/// Why Rook refused. `None` is a host failure, such as an invalid ML-DSA
/// signature, which the host function reports by trapping.
pub type Refusal = Option<RookError>;

fn flatten<C: std::fmt::Debug>(result: Call<C>) -> Result<(), Refusal> {
    match result {
        Ok(value) => {
            value.unwrap();
            Ok(())
        }
        Err(Ok(error)) => Err(RookError::try_from(error).ok()),
        Err(Err(_)) => Err(None),
    }
}

/// Checks that a call failed for the expected reason, not just any reason.
#[track_caller]
pub fn refused(result: Result<Val, String>, error: RookError) {
    let log = result.expect_err("the call should have been refused");
    let code = format!("Error(Contract, #{})", error as u32);
    assert!(log.contains(&code), "expected {error:?} ({code}), got:\n{log}");
}

trait RandomFrom {
    fn random_from(e: &Env) -> [u8; 4];
}
impl RandomFrom for BytesN<4> {
    fn random_from(e: &Env) -> [u8; 4] {
        use soroban_sdk::testutils::BytesN as _;
        BytesN::<4>::random(e).to_array()
    }
}
