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

## Wallet, panic page and demo

`web` has three pages. `/` is the wallet: it makes the keys, prints the two
backup cards, pays, shows the queue, and replaces the cards. `/panic/` opens on any phone with no
login: scan a backup card to freeze the account and move it to a new key.
`/take/` is a public demo that gives each visitor the spending key to a fresh
account holding 1,000 test USDC. All three read `deployments/testnet.env`.

```sh
(cd relayer && npm install && npm start)    # pays the fees, on port 8787
(cd web && npm install && npm run dev)      # the pages, at http://localhost:5173
```

```sh
cd web
npm test                        # signers against the Rust ones, and encryption
npm run test:testnet            # pay, queue, freeze, take over, stop a thief, live
```

- **The spending key** is stored encrypted with a password (PBKDF2, then
  AES-256-GCM). It is only readable in memory, while the wallet is unlocked.
- **A card** holds the account address and a 32-byte seed, as a QR code and as
  56 typed characters with a checksum. Seeds made to replace a used card are
  kept, encrypted, until you confirm the printed copy. Then they are deleted.
- **Freezing doesn't wait for a password.** Until one is chosen, the new keys
  are encrypted with a key that the browser holds and scripts can't read out.
- **A card signs once.** The signed order is saved before it is sent, and trying
  again resends that copy. A browser also refuses to sign twice with one card.
- **A stolen card can be stopped.** If a thief starts a takeover with one card,
  the wallet stops it with the spending key and the other card. The same screen
  replaces a lost card. Both old cards stop working and two new ones are printed.
- **The demo's keys all sit in the visitor's tab**, backup cards included, since
  the visitor plays both thief and owner. It waits 10 minutes before a queued
  payment and 1 minute before a takeover.
- The camera needs HTTPS, except on `localhost`.
- `src/core` has the signers and transactions, with no interface code in it.
- `test/fixture.json` comes from `cargo run -p rook-tests --example sign fixture`.

## Relayer

`relayer` pays the network fee, so a takeover works from a phone with no
lumens. It has no power over any account: it can delay a call or refuse it, but
not change it. If it is down, the pages send directly with a fee key funded by
friendbot. Mainnet has no friendbot, so there you would need a second relayer.

It only pays for Rook calls: creating an account, sending the token, queueing
and cancelling, takeovers, two-key orders, and the test faucet. It never signs
an authorization itself. Each visitor gets 30 payments and 30 takeover calls a
minute, counted apart, and one fee account is always kept free for takeovers.

| Setting | What it does |
| --- | --- |
| `RELAYER_SECRET` | Makes the fee keys. The first run writes one to `relayer/.env` |
| `RELAYER_CHANNELS` | Number of fee accounts, 5 by default |
| `TRUST_PROXY=1` | Reads the visitor's address from the last `X-Forwarded-For` entry |
| `PORT`, `RPC_URL` | 8787 and Stellar's public testnet server by default |
| `VITE_RELAYER_URL` | Set when building `web`, if the relayer is on another host |

```sh
cd relayer && npm test          # what it allows, refuses and limits
```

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

## Licence

[MIT](LICENSE)

# Rook
