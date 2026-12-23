import { useEffect, useState, type FormEvent } from "react";
import { cardCode, cardQr } from "../core/card";
import type { Draft } from "../core/wallet";
import { Field, Qr } from "./parts";

const NAMES = ["A", "B"] as const;

function Card({ account, seed, name }: { account: string; seed: Uint8Array; name: string }) {
  const card = { account, seed };
  const other = name === "A" ? "B" : "A";
  return (
    <article className="card" aria-label={`Backup card ${name}`}>
      <header>
        <h2>Rook backup card {name}</h2>
        <p>If your spending key is stolen or lost, use this card to freeze the account.</p>
      </header>
      <Qr text={cardQr(card)} label={`QR code for backup card ${name}`} />
      <dl>
        <dt>Card code</dt>
        <dd className="code">
          {cardCode(card).map((group, i) => (
            <span key={i}>{group}</span>
          ))}
        </dd>
        <dt>Account</dt>
        <dd className="address">{account}</dd>
      </dl>
      <p className="keep">
        It works once. Anyone who has it can freeze your account, so keep it private, and away from
        both card {other} and the device you pay with.
      </p>
    </article>
  );
}

export function Cards({
  draft,
  onBack,
  onChecked,
}: {
  draft: Draft;
  onBack: () => void;
  onChecked: () => void;
}) {
  const [printed, setPrinted] = useState(false);
  const [typed, setTyped] = useState(["", ""]);
  const [touched, setTouched] = useState([false, false]);

  // The cards exist only on this page until the account is created.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const right = draft.backupSeeds.map(
    (seed, i) =>
      typed[i]!.trim().toUpperCase() === cardCode({ account: draft.account, seed }).at(-1),
  );
  const set = <T,>(list: T[], i: number, value: T) => list.map((old, j) => (j === i ? value : old));

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched([true, true]);
    if (right.every(Boolean)) onChecked();
  }

  return (
    <div className="cards-page">
      <div className="screen-only narrow">
        <h1>Print both cards before you go on</h1>
        <p>
          They are your only way back in, and this page won’t show them again. Nothing is saved on
          this device. If you have no printer, copy each code and the account by hand.
        </p>
        <div className="actions">
          <button
            type="button"
            className={printed ? "" : "primary"}
            onClick={() => {
              window.print();
              setPrinted(true);
            }}
          >
            Print both cards
          </button>
          <button type="button" className="quiet" onClick={onBack}>
            Back to limits
          </button>
        </div>
      </div>

      <div className="cards">
        {draft.backupSeeds.map((seed, i) => (
          <Card key={i} account={draft.account} seed={seed} name={NAMES[i]!} />
        ))}
      </div>

      <form className="screen-only narrow" onSubmit={submit} noValidate>
        <h2>Check the paper</h2>
        <p>Read the last four characters of each card code from your printed copy.</p>
        <div className="pair">
          {NAMES.map((name, i) => (
            <Field
              key={name}
              label={`Card ${name}, last four`}
              className="mono"
              maxLength={4}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={typed[i]}
              onChange={(e) => setTyped(set(typed, i, e.target.value))}
              onBlur={() => typed[i] && setTouched(set(touched, i, true))}
              error={
                touched[i] && !right[i] ? `That isn’t how card ${name}’s code ends.` : null
              }
            />
          ))}
        </div>
        <button className={printed ? "primary" : ""}>Create the account</button>
      </form>
    </div>
  );
}
