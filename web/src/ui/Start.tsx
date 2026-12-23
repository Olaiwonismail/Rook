import { useState, type FormEvent } from "react";
import { parseAmount } from "../core/money";
import { draftWallet, type Draft } from "../core/wallet";
import { MIN_PASSWORD } from "../core/vault";
import { Choice, Field, PasswordField, Problem, shorten, useAction } from "./parts";

const WAITS: [number, string][] = [
  [60, "1 minute, for trying it out"],
  [3_600, "1 hour"],
  [86_400, "1 day"],
  [172_800, "2 days"],
  [604_800, "7 days"],
];

export function Start({
  onDraft,
  accounts,
  onOpen,
}: {
  onDraft: (draft: Draft) => void;
  /** Accounts already on this device. */
  accounts: string[];
  onOpen: (account: string) => void;
}) {
  const [limit, setLimit] = useState("100");
  const [queueDelay, setQueueDelay] = useState(172_800);
  const [takeoverDelay, setTakeoverDelay] = useState(86_400);
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState({ limit: false, password: false });
  const { busy, error, run } = useAction();

  const dailyLimit = parseAmount(limit);
  const short = password.length < MIN_PASSWORD;
  const limitError = touched.limit && dailyLimit === null ? "Type an amount, such as 100." : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched({ limit: true, password: true });
    if (dailyLimit === null || short) return;
    void run("draft", async () =>
      onDraft(await draftWallet({ dailyLimit, queueDelay, takeoverDelay, password })),
    );
  }

  return (
    <div className="split">
      <section className="intro">
        <h1>Open an account you can take back from a thief</h1>
        <p>
          This device holds the key you spend with. You also print two backup cards. If someone
          copies your key, either card freezes the account and moves it to a new key.
        </p>
        <p>
          The thief can’t cancel that, because stopping a card takes two keys and they only have
          one.
        </p>
        <p>
          Not convinced? <a href="/take/">Try to rob one of ours</a>.
        </p>
        {accounts.length > 0 && (
          <div className="narrow">
            <h2>Already on this device</h2>
            {accounts.map((account) => (
              <button key={account} onClick={() => onOpen(account)}>
                Open <code>{shorten(account)}</code>
              </button>
            ))}
          </div>
        )}
      </section>
      <form onSubmit={submit} noValidate>
        <h2>Choose your limits</h2>
        <Field
          label="Daily limit in USDC"
          hint="The most a thief could take each day before you freeze the account."
          error={limitError}
          inputMode="decimal"
          autoComplete="off"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, limit: true }))}
        />
        <Choice
          label="Wait before bigger payments"
          hint="You need to notice and freeze a stolen payment within this time."
          value={queueDelay}
          onChange={setQueueDelay}
          options={WAITS}
        />
        <Choice
          label="Wait before a card takes over"
          hint="If a card is stolen, this is how long you have to stop it."
          value={takeoverDelay}
          onChange={setTakeoverDelay}
          options={WAITS}
        />
        <PasswordField
          isNew
          label="Password for this device"
          hint={`You’ll type it to spend. Use at least ${MIN_PASSWORD} characters. If you forget it, a backup card gets you back in.`}
          error={touched.password && short ? `Use at least ${MIN_PASSWORD} characters.` : null}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={() => password && setTouched((t) => ({ ...t, password: true }))}
        />
        <Problem>{error}</Problem>
        <button className="primary" disabled={busy !== null}>
          {busy ? "Making your cards…" : "Make my backup cards"}
        </button>
      </form>
    </div>
  );
}
