# Rook

A Stellar smart account you can take back from a thief who holds your key.

You hold one spending key (ML-DSA-65) and two one-time backup keys (LM-OTS,
made only from SHA-256).

1. The spending key pays up to a daily limit at once. Anything bigger waits in
   a queue.
2. Any one backup freezes the account, drops the queue and starts a takeover.
3. Two keys beat one. Only the spending key and the other backup, signing
   together, can stop a takeover or change a rule.

Not audited. Testnet only.

## Contracts

| Folder | What it does |
| --- | --- |
| `contracts/rook` | The policy: limit, queue, freeze, takeover, two-key orders |
| `contracts/account` | OpenZeppelin smart account whose only rule is Rook |
| `contracts/factory` | Creates an account and its rules in one transaction |
| `contracts/ots-verifier` | Checks backup keys (LMOTS_SHA256_N32_W4, RFC 8554) |
| `contracts/ml-dsa-verifier` | Checks the spending key with the Protocol 30 host function |
| `contracts/test-faucet` | Testnet only: gives an account 1,000 test USDC |
| `contracts/types` | Shared types, and the exact bytes the keys sign |
| `tests` | Scenario tests with real signatures and no mocked auth |

## How a payment gets authorized

The account has one OpenZeppelin context rule. Its policy is Rook, and its
signer is also Rook: `External(rook, account address)`. Rook looks up the
account's current spending key and asks that key's verifier. A takeover
therefore changes one entry in Rook and never edits the account's own rules.

| Action | Who signs | How it is sent |
| --- | --- | --- |
| Payment within the limit | Spending key | `token.transfer` |
| Queue or cancel a payment | Spending key | `account.execute(rook, "queue_payment", ..)` |
| Send a queued payment after its wait | Nobody | `token.transfer`, with an empty signer map |
| Freeze and take over | One backup | `rook.start_takeover` |
| Finish a takeover | Nobody | `rook.finish_takeover` |
| Beat a takeover, replace keys, change a rule | Spending key and one backup | `rook.two_keys` |

Queue requests go through `execute` because Soroban does not let a contract be
re-entered: Rook cannot ask the account for authorization while Rook itself is
running.

## Build and test

Needs Rust 1.91+ and `stellar-cli` 30+. On Windows, run these in WSL.

```sh
./scripts/test.sh               # build the wasm, then test that wasm
cargo test -p rook-tests        # faster: contracts run natively, no wasm needed
./scripts/deploy-testnet.sh     # deploy, and write deployments/testnet.env
./scripts/smoke-testnet.sh      # freeze, take over and beat a thief on testnet
```

## Wallet

`web` is a wallet that makes the keys in the browser, prints the two backup
cards, pays, and shows the queue. It reads `deployments/testnet.env`.

```sh
cd web
npm install
npm run dev                     # the wallet, at http://localhost:5173
npm test                        # signers and order bytes against the Rust ones
npm run test:testnet            # pay, queue, cancel, freeze and take over, live
```

- `src/core` has the signers and transactions, with no interface code in it.
- A card holds the account address and a 32-byte seed, as a QR code and as 56
  typed characters with a checksum. Seeds are never stored in the browser.
- The spending key is stored in the browser **unencrypted**. That is only
  acceptable on testnet.
- `test/fixture.json` comes from `cargo run -p rook-tests --example sign fixture`.

## Costs

Measured on the wasm in local tests. One transaction may use 400M instructions.

| Step | Instructions |
| --- | --- |
| Check a one-time signature (average of 40) | 7.1M |
| Check an ML-DSA-65 signature | 2.9M |
| Payment within the limit | 5.6M |
| Queue a payment | 6.6M |
| Start a takeover | 8.1M |
| Beat a takeover | 11.7M |

## Rules for anyone writing a signer

- **A backup key signs one message, ever.** Save the signature before sending
  it, and only ever resend that copy.
- **Every two-key order uses up a backup**, including a limit change, and must
  name its replacement. Print the new card before sending the order.
- **A pre-signed takeover uses up its backup.** While it exists, that backup
  cannot also sign to beat a thief who holds the other one.
- **The queue delay is part of your safety margin.** A thief with the spending
  key can queue the whole balance. You must freeze before that wait ends.
# Rook
