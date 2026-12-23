import { useCallback, useEffect, useState, type FormEvent } from "react";
import { readCardCode, type Card } from "../core/card";
import { formatAmount } from "../core/money";
import { otsKey } from "../core/ots";
import * as rook from "../core/rook";
import {
  choosePassword,
  confirmCard,
  dropTakeover,
  moveToWallet,
  newCardSeed,
  prepareTakeover,
  progressOf,
  savedTakeovers,
  sendTakeover,
  type SavedTakeover,
} from "../core/takeover";
import { MIN_PASSWORD } from "../core/vault";
import { Cards } from "./Cards";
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
import { Scanner } from "./Scanner";
import { Shell } from "./Shell";

const REFRESH_MS = 5_000;

export function Panic() {
  const [card, setCard] = useState<Card | null>(null);
  const [takeover, setTakeover] = useState<SavedTakeover | null>(
    () => savedTakeovers().at(-1) ?? null,
  );
  const [opened, setOpened] = useState(false);

  let screen;
  if (opened) {
    screen = (
      <div className="narrow">
        <h1>You have your account back</h1>
        <p>The new key is in charge and saved on this device. The old one can’t spend any more.</p>
        <a className="button" href="/">
          Open the wallet
        </a>
      </div>
    );
  } else if (takeover) {
    screen = (
      <Takeover
        takeover={takeover}
        onChange={setTakeover}
        onDone={() => {
          moveToWallet(takeover);
          setOpened(true);
        }}
        onDrop={() => {
          dropTakeover(takeover);
          setTakeover(null);
          setCard(null);
        }}
      />
    );
  } else if (card) {
    screen = <Ready card={card} onTakeover={setTakeover} onBack={() => setCard(null)} />;
  } else {
    screen = <ReadCard onCard={setCard} />;
  }
  return <Shell link={["/", "Open the wallet"]}>{screen}</Shell>;
}

function ReadCard({ onCard }: { onCard: (card: Card) => void }) {
  const [scanning, setScanning] = useState(false);
  const [account, setAccount] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      onCard(readCardCode(account.replace(/\s/g, "").toUpperCase(), code));
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  return (
    <div className="split">
      <section>
        <h1>Freeze your account with a backup card</h1>
        <p>
          Scan either card. You’ll see which account it belongs to first, and nothing is frozen
          until you say so.
        </p>
        {scanning ? (
          <Scanner onCard={onCard} onClose={() => setScanning(false)} />
        ) : (
          <button className="primary" onClick={() => setScanning(true)}>
            Scan the card
          </button>
        )}
      </section>
      <form onSubmit={submit} noValidate>
        <h2>Or type it in</h2>
        <Field
          label="Account"
          className="mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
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

/** Loads an account and keeps it fresh. */
function useAccount(account: string) {
  const [state, setState] = useState<rook.AccountState | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const [state, balance] = await Promise.all([
        rook.getState(account),
        rook.getBalance(account),
      ]);
      setState(state);
      setBalance(balance);
      setProblem(null);
    } catch (caught) {
      setProblem(messageOf(caught));
    }
  }, [account]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  return { state, balance, problem, refresh };
}

/** What a scanned card can do right now. Nothing is signed until the button. */
function Ready({
  card,
  onTakeover,
  onBack,
}: {
  card: Card;
  onTakeover: (takeover: SavedTakeover) => void;
  onBack: () => void;
}) {
  const { state, balance, problem } = useAccount(card.account);
  const { busy, error, run } = useAction();
  const left = useCountdown();
  const frozen = state?.status[0] === "Frozen";
  useFrozenLook(frozen);

  const back = (
    <button className="quiet" onClick={onBack} disabled={busy !== null}>
      Use a different card
    </button>
  );
  if (!state) {
    return (
      <div className="narrow">
        <h1>Checking the card</h1>
        {problem ? <Problem>{problem}</Problem> : <p role="status">Finding its account…</p>}
        {problem && back}
      </div>
    );
  }

  const slot = rook.slotOf(state, otsKey(card.seed));
  if (slot < 0) {
    return (
      <div className="narrow">
        <h1>This card has been replaced</h1>
        <p>
          It belongs to {shorten(card.account)}, but that account has newer cards now. This one
          can’t do anything, so you can destroy it.
        </p>
        {back}
      </div>
    );
  }

  const name = cardName(slot);
  if (state.status[0] === "Frozen") {
    const { slot: by, ready_at } = state.status[1];
    const wait = left(ready_at);
    return (
      <div className="narrow">
        <h1>This account is already frozen</h1>
        <p>
          {by === slot
            ? "This card froze it from another device. Go back to that device to finish."
            : `Card ${cardName(by)} froze it, so card ${name} can’t start another takeover.`}
        </p>
        <p>
          {wait > 0
            ? `The new key takes over in ${duration(wait)}, on ${when(ready_at)}.`
            : "The wait is over, so the new key can take charge."}
        </p>
        {back}
      </div>
    );
  }

  return (
    <div className="narrow">
      <h1>Card {name} works</h1>
      <p>
        It can freeze {shorten(card.account)}, which holds{" "}
        <strong className="readout">{formatAmount(balance ?? 0n)} USDC</strong>.
      </p>
      <p>
        Freezing stops every payment and drops any that are waiting. The account moves to a new key
        on this device {duration(Number(state.takeover_delay))} later. It uses up card {name}, and
        you’ll get a new one to print.
      </p>
      <Problem>{error}</Problem>
      <button
        className="primary"
        disabled={busy !== null}
        onClick={() =>
          void run("freeze", async () => {
            const takeover = await prepareTakeover(card, slot);
            // Once signed, the next screen takes over, whether or not it lands.
            await sendTakeover(takeover).catch((caught) => console.error(caught));
            onTakeover(takeover);
          })
        }
      >
        {busy ? "Freezing…" : "Freeze this account"}
      </button>
      {back}
    </div>
  );
}

function Takeover({
  takeover,
  onChange,
  onDone,
  onDrop,
}: {
  takeover: SavedTakeover;
  onChange: (takeover: SavedTakeover) => void;
  onDone: () => void;
  onDrop: () => void;
}) {
  const { state, problem, refresh } = useAccount(takeover.account);
  const { busy, error, run } = useAction();
  const left = useCountdown();
  const progress = state && progressOf(takeover, state);
  useFrozenLook(progress === "waiting");

  const ready = takeover.wallet !== null && takeover.cardSaved;
  useEffect(() => {
    if (progress === "in charge" && ready) onDone();
  }, [progress, ready, onDone]);

  if (!progress) {
    return (
      <div className="narrow">
        <h1>Your takeover</h1>
        {problem ? <Problem>{problem}</Problem> : <p role="status">Checking the account…</p>}
      </div>
    );
  }

  if (progress === "not sent") {
    return (
      <div className="narrow">
        <h1>Your account isn’t frozen yet</h1>
        <p>
          The card has signed, but the network doesn’t have it. It’s safe to send the same signature
          as many times as you need.
        </p>
        <Problem>{error ?? problem}</Problem>
        <button
          className="primary"
          disabled={busy !== null}
          onClick={() =>
            void run("send", async () => {
              await sendTakeover(takeover);
              await refresh();
            })
          }
        >
          {busy ? "Sending…" : "Send it again"}
        </button>
      </div>
    );
  }

  if (progress === "stopped" || progress === "another") {
    return (
      <div className="narrow">
        <h1>
          {progress === "stopped" ? "This takeover was stopped" : "Another card got there first"}
        </h1>
        <p>
          {progress === "stopped"
            ? "The spending key and the other card signed together to stop it. If that wasn’t you, someone else holds both."
            : "The account is frozen by the other card, so the new key made here won’t be used unless that takeover is stopped."}
        </p>
        {progress === "stopped" && <button onClick={onDrop}>Clear it from this device</button>}
      </div>
    );
  }

  const readyAt = state?.status[0] === "Frozen" ? state.status[1].ready_at : null;
  const wait = readyAt === null ? 0 : left(readyAt);
  const banner = (
    <section className="screen-only narrow" aria-label="Takeover">
      {progress === "in charge" ? (
        <>
          <h1>Your new key is in charge</h1>
          <p>Finish the steps below to use it.</p>
        </>
      ) : (
        <>
          <h1>Your account is frozen</h1>
          {wait > 0 ? (
            <p>
              Nobody can spend from it. Your new key takes over in{" "}
              <strong className="readout">{duration(wait)}</strong>, on {when(readyAt!)}.
            </p>
          ) : (
            <>
              <p>The wait is over, so your new key can take charge.</p>
              <button
                className={ready ? "primary" : ""}
                disabled={busy !== null}
                onClick={() =>
                  void run("finish", async () => {
                    await rook.finishTakeover(takeover.account);
                    await refresh();
                  })
                }
              >
                {busy ? "Finishing…" : "Finish the takeover"}
              </button>
            </>
          )}
        </>
      )}
      <Problem>{error ?? problem}</Problem>
    </section>
  );

  return (
    <div className="steps">
      {banner}
      {!takeover.wallet ? (
        <ChoosePassword takeover={takeover} onChange={onChange} />
      ) : !takeover.cardSaved ? (
        <ReplaceCard takeover={takeover} onChange={onChange} />
      ) : (
        <p>
          Your password is set and card {cardName(takeover.slot)} is printed. You can close this
          page and come back to it on this device when the wait ends.
        </p>
      )}
    </div>
  );
}

interface StepProps {
  takeover: SavedTakeover;
  onChange: (takeover: SavedTakeover) => void;
}

function ChoosePassword({ takeover, onChange }: StepProps) {
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const { busy, error, run } = useAction();
  const short = password.length < MIN_PASSWORD;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (short) return;
    void run("password", async () => onChange(await choosePassword(takeover, password)));
  }
  return (
    <form className="narrow" onSubmit={submit} noValidate>
      <h2>Choose a password for the new key</h2>
      <PasswordField
        isNew
        label="New password"
        hint="You’ll type it to spend from this device. Use at least 10 characters."
        error={touched && short ? `Use at least ${MIN_PASSWORD} characters.` : null}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Problem>{error}</Problem>
      <button className="primary" disabled={busy !== null}>
        {busy ? "Locking the key…" : "Set the password"}
      </button>
    </form>
  );
}

function ReplaceCard({ takeover, onChange }: StepProps) {
  const [seed, setSeed] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    newCardSeed(takeover).then(setSeed, (caught) => setError(messageOf(caught)));
  }, [takeover]);

  const name = cardName(takeover.slot);
  if (!seed) return error ? <Problem>{error}</Problem> : <p role="status">Making your card…</p>;
  return (
    <Cards
      account={takeover.account}
      cards={[{ name, seed }]}
      title={`Print your new card ${name}`}
      intro={`It replaces the one you just used, which won’t work again, so destroy that one. Card ${name === "A" ? "B" : "A"} stays the same.`}
      action="The card is right"
      onChecked={() => onChange(confirmCard(takeover))}
    />
  );
}
