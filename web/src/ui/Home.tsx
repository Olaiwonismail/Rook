import { StrKey } from "@stellar/stellar-sdk/base";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { equal } from "../core/bytes";
import { contracts } from "../core/config";
import { formatAmount, parseAmount } from "../core/money";
import * as rook from "../core/rook";
import type { Wallet } from "../core/wallet";
import { duration, Field, messageOf, Problem, shorten, useAction } from "./parts";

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

function useNow() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const when = (seconds: bigint) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
    Number(seconds) * 1000,
  );

/** The network's clock runs a few seconds behind this device. */
const CLOCK_SLACK = 6;

export function Home({ wallet, onForget }: { wallet: Wallet; onForget: () => void }) {
  const { account } = wallet;
  const [view, setView] = useState<View | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const now = useNow();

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
  useEffect(() => {
    document.documentElement.classList.toggle("frozen", frozen);
    return () => document.documentElement.classList.remove("frozen");
  }, [frozen]);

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

  const inCharge = equal(new Uint8Array(view.state.keys.spend.key), wallet.key.hash);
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
        <Frozen wallet={wallet} takeover={view.state.status[1]} now={now} refresh={refresh} />
      ) : inCharge ? (
        <>
          <Send wallet={wallet} view={view} refresh={refresh} />
          <Queue wallet={wallet} view={view} now={now} refresh={refresh} />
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
    </div>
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

function Send({ wallet, view, refresh }: { wallet: Wallet; view: View; refresh: () => Promise<void> }) {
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
        await rook.queuePayment(wallet.payer, wallet.account, wallet.key, address, amount);
      } else {
        await rook.pay(wallet.payer, wallet.account, wallet.key, address, amount);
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
      <button className="primary" disabled={busy !== null}>
        {label}
      </button>
      <p role="status" className="done">
        {done}
      </p>
    </form>
  );
}

function Queue({
  wallet,
  view,
  now,
  refresh,
}: {
  wallet: Wallet;
  view: View;
  now: number;
  refresh: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const { queue } = view.state;
  return (
    <section className="queue">
      <h2>Waiting to go out</h2>
      {queue.length === 0 ? (
        <p>Nothing is waiting. Payments over your limit show up here first.</p>
      ) : (
        <>
          <p>If you see a payment you didn’t make, use a backup card now to drop them all.</p>
          <ul>
            {queue.map((payment) => {
              const left = Number(payment.ready_at) + CLOCK_SLACK - now;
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
                            await rook.sendQueued(wallet.payer, wallet.account, payment);
                            await refresh();
                          })
                        }
                      >
                        {busy === `send ${payment.id}` ? "Sending…" : "Send"}
                      </button>
                    )}
                    <button
                      disabled={busy !== null}
                      aria-label={`Cancel ${name}`}
                      onClick={() =>
                        void run(`cancel ${payment.id}`, async () => {
                          await rook.cancelPayment(
                            wallet.payer,
                            wallet.account,
                            wallet.key,
                            payment.id,
                          );
                          await refresh();
                        })
                      }
                    >
                      {busy === `cancel ${payment.id}` ? "Cancelling…" : "Cancel"}
                    </button>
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
  now,
  refresh,
}: {
  wallet: Wallet;
  takeover: rook.Takeover;
  now: number;
  refresh: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const left = Number(takeover.ready_at) + CLOCK_SLACK - now;
  return (
    <section className="frozen-note">
      <h2>This account is frozen</h2>
      <p>
        Someone used backup card {takeover.slot === 0 ? "A" : "B"}. Nothing can be paid, and the
        waiting payments were dropped.
      </p>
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
            className="primary"
            disabled={busy !== null}
            onClick={() =>
              void run("finish", async () => {
                await rook.finishTakeover(wallet.payer, wallet.account);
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
