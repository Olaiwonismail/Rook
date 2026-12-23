import { useState, type FormEvent, type ReactNode } from "react";
import { readCardCode, type Card } from "../core/card";
import { Field, messageOf, Problem } from "./parts";
import { Scanner } from "./Scanner";

/** Takes a backup card from the camera or the keyboard. */
export function ReadCard({
  title,
  children,
  account: known,
  onCard,
}: {
  title: string;
  children: ReactNode;
  /** Set when only this account's cards will do. */
  account?: string;
  onCard: (card: Card) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [account, setAccount] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      onCard(readCardCode(known ?? account.replace(/\s/g, "").toUpperCase(), code));
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  return (
    <div className="split">
      <section>
        <h1>{title}</h1>
        {children}
        <Problem>{scanError}</Problem>
        {scanning ? (
          <Scanner
            onCard={(card) => {
              if (known && card.account !== known) {
                setScanError("That card belongs to a different account.");
                setScanning(false);
              } else {
                onCard(card);
              }
            }}
            onClose={() => setScanning(false)}
          />
        ) : (
          <button
            className="primary"
            onClick={() => {
              setScanError(null);
              setScanning(true);
            }}
          >
            Scan the card
          </button>
        )}
      </section>
      <form onSubmit={submit} noValidate>
        <h2>Or type it in</h2>
        {!known && (
          <Field
            label="Account"
            className="mono"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          />
        )}
        <Field
          label="Card code"
          hint="56 characters. Spaces and small letters are fine."
          className="mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Problem>{error}</Problem>
        <button>Check the card</button>
      </form>
    </div>
  );
}
