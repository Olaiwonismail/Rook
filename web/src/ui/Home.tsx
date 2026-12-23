import { StrKey } from "@stellar/stellar-sdk/base";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toHex } from "../core/bytes";
import { contracts } from "../core/config";
import { formatAmount, parseAmount } from "../core/money";
import * as rook from "../core/rook";
import type { SpendingKey } from "../core/spending";
import { savedTakeovers } from "../core/takeover";
import { unlockSpendingKey, type Wallet } from "../core/wallet";
import {
  cardName,
  duration,
  Field,
  messageOf,
  PasswordField,
  Problem,
  shorten,
  useAction,
  useCountdown,
  useFrozenLook,
  when,
} from "./parts";

const REFRESH_MS = 10_000;

interface View {
  state: rook.AccountState;
  balance: bigint;
  left: bigint;
}

async function look(account: string): Promise<View> {
  const [state, spent, balance] = await Promise.all([
    rook.getState(account),
    rook.getSpent(account),
    rook.getBalance(account),
  ]);
  const daily = state.limits[contracts.token]?.daily ?? 0n;
  return { state, balance, left: daily > spent ? daily - spent : 0n };
}

export function Home({
  wallet,
  spendingKey,
  onKey,
  accounts,
  onSwitch,
  onForget,
}: {
  wallet: Wallet;
  /** Null while it is locked. */
  spendingKey: SpendingKey | null;
  onKey: (key: SpendingKey | null) => void;
  accounts: string[];
  onSwitch: (account: string | null) => void;
  onForget: () => void;
}) {
  const { account } = wallet;
  const [view, setView] = useState<View | null>(null);
  const [offline, setOffline] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setView(await look(account));
      setOffline(null);
    } catch (caught) {
      setOffline(messageOf(caught));
    }
  }, [account]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const frozen = view?.state.status[0] === "Frozen";
  useFrozenLook(frozen);

  if (!view) {
    return offline ? (
      <div className="narrow">
        <h1>Can’t reach your account</h1>
        <Problem>{offline}</Problem>
        <button className="primary" onClick={() => void refresh()}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading your account…</p>
    );
  }

  const inCharge = toHex(new Uint8Array(view.state.keys.spend.key)) === wallet.keyHash;
  return (
    <div className="home">
      <section className="money" aria-label="Your money">
        <h1>
          <span className="figure">{formatAmount(view.balance)}</span> USDC
        </h1>
        {!frozen && inCharge && (
          <p>
            You can pay <strong className="readout">{formatAmount(view.left)}</strong> right away.
            Anything bigger waits {duration(Number(view.state.queue_delay))} first.
          </p>
        )}
        <Address account={account} />
        {offline && <Problem>These figures may be out of date. {offline}</Problem>}
      </section>

      {view.state.status[0] === "Frozen" ? (
        <Frozen wallet={wallet} takeover={view.state.status[1]} refresh={refresh} />
      ) : inCharge ? (
        <>
          {spendingKey ? (
            <Send
              wallet={wallet}
              spendingKey={spendingKey}
              view={view}
              refresh={refresh}
              onLock={() => onKey(null)}
            />
          ) : (
            <Unlock wallet={wallet} onKey={onKey} />
          )}
          <Queue wallet={wallet} spendingKey={spendingKey} view={view} refresh={refresh} />
        </>
      ) : (
        <section>
          <h2>This device can’t spend any more</h2>
          <p>
            A takeover finished and a new key is in charge. Use the device that holds the new key.
          </p>
          <button onClick={onForget}>Open a new account here</button>
        </section>
      )}
      <Accounts current={wallet.account} accounts={accounts} onSwitch={onSwitch} />
    </div>
  );
}

function Accounts({
  current,
  accounts,
  onSwitch,
}: {
  current: string;
  accounts: string[];
  onSwitch: (account: string | null) => void;
}) {
  const others = accounts.filter((account) => account !== current);
  return (
    <section>
      <h2>Other accounts</h2>
      <div className="actions">
        {others.map((account) => (
          <button key={account} onClick={() => onSwitch(account)}>
            Open <code>{shorten(account)}</code>
          </button>
        ))}
        <button onClick={() => onSwitch(null)}>Add an account</button>
      </div>
    </section>
  );
}

function Unlock({ wallet, onKey }: { wallet: Wallet; onKey: (key: SpendingKey) => void }) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (password) void run("unlock", async () => onKey(await unlockSpendingKey(wallet, password)));
  }
  return (
    <form className="send" onSubmit={submit} noValidate>
      <h2>Unlock to send</h2>
      <PasswordField
        label="Password"
        error={error}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button className="primary" disabled={busy !== null}>
        {busy ? "Unlocking…" : "Unlock"}
      </button>
      <p className="hint">
        Forgotten it? <a href="/panic/">Use a backup card</a> to move the account to a new key.
      </p>
    </form>
  );
}

function Address({ account }: { account: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <p className="own-address">
      <span>Your address</span>
      <code title={account}>{shorten(account)}</code>
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard.writeText(account).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
        }
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </p>
  );
}

function Send({
  wallet,
  spendingKey,
  view,
  refresh,
  onLock,
}: {
  wallet: Wallet;
  spendingKey: SpendingKey;
  view: View;
  refresh: () => Promise<void>;
  onLock: () => void;
}) {
  const [to, setTo] = useState("");
  const [typed, setTyped] = useState("");
  const [touched, setTouched] = useState({ to: false, amount: false });
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const address = to.trim();
  const amount = parseAmount(typed);
  const toError =
    StrKey.isValidContract(address) || StrKey.isValidEd25519PublicKey(address)
      ? address === wallet.account
        ? "That is this account."
        : null
      : "A Stellar address starts with G or C and has 56 characters.";
  const amountError =
    amount === null || amount === 0n
      ? "Type an amount, such as 25."
      : amount > view.balance
        ? `You have ${formatAmount(view.balance)} USDC.`
        : null;
  const waits = amount !== null && amount > view.left;
  const wait = duration(Number(view.state.queue_delay));

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched({ to: true, amount: true });
    if (toError || amountError || amount === null) return;
    setDone(null);
    void run(waits ? "queue" : "pay", async () => {
      const what = `${formatAmount(amount)} USDC to ${shorten(address)}`;
      if (waits) {
        await rook.queuePayment(wallet.account, spendingKey, address, amount);
      } else {
        await rook.pay(wallet.account, spendingKey, address, amount);
      }
      await refresh();
      setDone(waits ? `Added ${what} to the queue.` : `Paid ${what}.`);
      setTyped("");
      setTouched({ to: false, amount: false });
    });
  }

  let label = "Pay";
  if (busy) label = busy === "queue" ? "Queueing…" : "Paying…";
  else if (amount && !amountError) {
    label = waits ? `Queue ${formatAmount(amount)} USDC` : `Pay ${formatAmount(amount)} USDC now`;
  }

  return (
    <form className="send" onSubmit={submit} noValidate>
      <h2>Send USDC</h2>
      <Field
        label="To"
        className="mono"
        placeholder="G… or C…"
        autoComplete="off"
        spellCheck={false}
        value={to}
        onChange={(e) => setTo(e.target.value)}
        onBlur={() => to && setTouched((t) => ({ ...t, to: true }))}
        error={touched.to ? toError : null}
      />
      <Field
        label="Amount in USDC"
        inputMode="decimal"
        autoComplete="off"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => typed && setTouched((t) => ({ ...t, amount: true }))}
        error={touched.amount ? amountError : null}
        hint={
          waits && !amountError && !busy
            ? `That’s over what’s left today, so it will wait ${wait}. You can cancel it until it’s sent.`
            : undefined
        }
      />
      <Problem>{error}</Problem>
      <div className="actions">
        <button className="primary" disabled={busy !== null}>
          {label}
        </button>
        <button type="button" className="quiet" disabled={busy !== null} onClick={onLock}>
          Lock
        </button>
      </div>
      <p role="status" className="done">
        {done}
      </p>
    </form>
  );
}

function Queue({
  wallet,
  spendingKey,
  view,
  refresh,
}: {
  wallet: Wallet;
  spendingKey: SpendingKey | null;
  view: View;
  refresh: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const secondsTo = useCountdown();
  const { queue } = view.state;
  return (
    <section className="queue">
      <h2>Waiting to go out</h2>
      {queue.length === 0 ? (
        <p>Nothing is waiting. Payments over your limit show up here first.</p>
      ) : (
        <>
          <p>
            If you see a payment you didn’t make, <a href="/panic/">use a backup card</a> now to
            drop them all.{!spendingKey && " Unlock to cancel just one."}
          </p>
          <ul>
            {queue.map((payment) => {
              const left = secondsTo(payment.ready_at);
              const name = `${formatAmount(payment.amount)} USDC to ${shorten(payment.to)}`;
              return (
                <li key={payment.id}>
                  <div>
                    <p className="amount">{formatAmount(payment.amount)} USDC</p>
                    <p>
                      to <code title={payment.to}>{shorten(payment.to)}</code>
                    </p>
                    <p className="hint">
                      {left > 0
                        ? `Ready in ${duration(left)}, on ${when(payment.ready_at)}`
                        : "Ready to send"}
                    </p>
                  </div>
                  <div className="actions">
                    {left <= 0 && (
                      <button
                        className="primary"
                        disabled={busy !== null}
                        aria-label={`Send ${name}`}
                        onClick={() =>
                          void run(`send ${payment.id}`, async () => {
                            await rook.sendQueued(wallet.account, payment);
                            await refresh();
                          })
                        }
                      >
                        {busy === `send ${payment.id}` ? "Sending…" : "Send"}
                      </button>
                    )}
                    {spendingKey && (
                      <button
                        disabled={busy !== null}
                        aria-label={`Cancel ${name}`}
                        onClick={() =>
                          void run(`cancel ${payment.id}`, async () => {
                            await rook.cancelPayment(wallet.account, spendingKey, payment.id);
                            await refresh();
                          })
                        }
                      >
                        {busy === `cancel ${payment.id}` ? "Cancelling…" : "Cancel"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <Problem>{error}</Problem>
    </section>
  );
}

function Frozen({
  wallet,
  takeover,
  refresh,
}: {
  wallet: Wallet;
  takeover: rook.Takeover;
  refresh: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const left = useCountdown()(takeover.ready_at);
  const startedHere = savedTakeovers().some(
    (saved) => saved.spendHash === toHex(new Uint8Array(takeover.spend.key)),
  );
  return (
    <section className="frozen-note">
      <h2>This account is frozen</h2>
      <p>
        Backup card {cardName(takeover.slot)} was used. Nothing can be paid, and the waiting
        payments were dropped.
      </p>
      {startedHere && (
        <a className="button" href="/panic/">
          Continue your takeover
        </a>
      )}
      {left > 0 ? (
        <p>
          The new key takes over in <strong className="readout">{duration(left)}</strong>, on{" "}
          {when(takeover.ready_at)}.
        </p>
      ) : (
        <>
          <p>The wait is over, so the new key can take charge.</p>
          <Problem>{error}</Problem>
          <button
            disabled={busy !== null}
            onClick={() =>
              void run("finish", async () => {
                await rook.finishTakeover(wallet.account);
                await refresh();
              })
            }
          >
            {busy ? "Finishing…" : "Finish the takeover"}
          </button>
        </>
      )}
    </section>
  );
}
