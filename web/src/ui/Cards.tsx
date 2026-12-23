import { useEffect, useState, type FormEvent } from "react";
import { cardCode, cardQr } from "../core/card";
import { Field, Qr } from "./parts";

export interface NewCard {
  name: string;
  seed: Uint8Array;
}

function Sheet({ account, seed, name }: NewCard & { account: string }) {
  const card = { account, seed };
  return (
    <article className="card" aria-label={`Backup card ${name}`}>
      <header>
        <h2>Rook backup card {name}</h2>
        <p>
          If your spending key is stolen or lost, open <strong>{location.host}/panic</strong> on any
          phone and scan this.
        </p>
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
        both card {name === "A" ? "B" : "A"} and the device you pay with.
      </p>
    </article>
  );
}

/** Shows new cards to print, then checks the paper before going on. */
export function Cards({
  account,
  cards,
  title,
  intro,
  action,
  onChecked,
  onBack,
  heading: Heading = "h1",
}: {
  account: string;
  cards: NewCard[];
  title: string;
  intro: string;
  action: string;
  onChecked: () => void;
  onBack?: () => void;
  /** "h2" when the page already has a main heading. */
  heading?: "h1" | "h2";
}) {
  const [printed, setPrinted] = useState(false);
  const [typed, setTyped] = useState(cards.map(() => ""));
  const [touched, setTouched] = useState(cards.map(() => false));

  // Until the paper is checked, closing the page could lose the cards.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const right = cards.map(
    ({ seed }, i) => typed[i]!.trim().toUpperCase() === cardCode({ account, seed }).at(-1),
  );
  const set = <T,>(list: T[], i: number, value: T) => list.map((old, j) => (j === i ? value : old));

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(cards.map(() => true));
    if (right.every(Boolean)) onChecked();
  }

  return (
    <div className="cards-page">
      <div className="screen-only narrow">
        <Heading>{title}</Heading>
        <p>{intro}</p>
        <div className="actions">
          <button
            type="button"
            className={printed ? "" : "primary"}
            onClick={() => {
              window.print();
              setPrinted(true);
            }}
          >
            {cards.length > 1 ? "Print both cards" : "Print the card"}
          </button>
          {onBack && (
            <button type="button" className="quiet" onClick={onBack}>
              Back to limits
            </button>
          )}
        </div>
      </div>

      <div className="cards">
        {cards.map((card) => (
          <Sheet key={card.name} account={account} {...card} />
        ))}
      </div>

      <form className="screen-only narrow" onSubmit={submit} noValidate>
        <h2>Check the paper</h2>
        <p>
          Read the last four characters of {cards.length > 1 ? "each" : "the"} card code from your
          printed copy.
        </p>
        <div className="pair">
          {cards.map(({ name }, i) => (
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
              error={touched[i] && !right[i] ? `That isn’t how card ${name}’s code ends.` : null}
            />
          ))}
        </div>
        <button className={printed ? "primary" : ""}>{action}</button>
      </form>
    </div>
  );
}
