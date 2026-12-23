import { useCallback, useEffect, useState } from "react";
import { cardCode, cardQr } from "../core/card";
import { RookRefused } from "../core/chain";
import { contracts } from "../core/config";
import {
  collect,
  DAILY_LIMIT,
  endHeist,
  finish,
  freeze,
  lookAt,
  openHeist,
  orderAlone,
  ownersCard,
  queueIt,
  savedHeist,
  takeNow,
  type Heist,
  type Scene,
} from "../core/heist";
import { formatAmount } from "../core/money";
import { duration, messageOf, Problem, Qr, useAction, useCountdown, useFrozenLook } from "./parts";
import { Shell } from "./Shell";

const REFRESH_MS = 4_000;
const usd = (amount: bigint) => `${formatAmount(amount)} USDC`;

export function Take() {
  const [heist, setHeist] = useState<Heist | null>(savedHeist);
  return (
    <Shell link={["/", "Open your own account"]}>
      {heist ? (
        <Game
          key={heist.account}
          heist={heist}
          onRestart={() => {
            endHeist();
            setHeist(null);
          }}
        />
      ) : (
        <Invite onHeist={setHeist} />
      )}
    </Shell>
  );
}

function Invite({ onHeist }: { onHeist: (heist: Heist) => void }) {
  const [step, setStep] = useState("");
  const { busy, error, run } = useAction();
  return (
    <div className="split">
      <section>
        <h1>Take our money</h1>
        <p>
          We’ll open an account on Stellar’s test network, put 1,000 test dollars in it, and give
          you its key. On most wallets that’s all a thief needs.
        </p>
        <p>Take as much as you can. Then switch sides, and get the account back.</p>
        <Problem>{error}</Problem>
        <button
          className="primary"
          disabled={busy !== null}
          onClick={() => void run("open", async () => onHeist(await openHeist(setStep)))}
        >
          {busy ? "Opening the account…" : "Give me the key"}
        </button>
        <p role="status">{busy && step && `${step}…`}</p>
      </section>
      <section>
        <h2>What stands in your way</h2>
        <p>
          The key you get can pay {usd(DAILY_LIMIT)} a day. Anything bigger waits in a queue first.
        </p>
        <p>
          The owner also has two backup cards. One card freezes the account and moves it to a new
          key, and it takes two keys to stop that. You have one.
        </p>
      </section>
    </div>
  );
}

interface Try {
  id: number;
  what: string;
  /** True only when Rook said no, not when the connection dropped. */
  refused: boolean;
  result: string;
}

function Game({ heist, onRestart }: { heist: Heist; onRestart: () => void }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const [tries, setTries] = useState<Try[]>([]);
  const { busy, error, run } = useAction();
  const left = useCountdown();

  const refresh = useCallback(async () => {
    try {
      const next = await lookAt(heist);
      setScene(next);
      setOffline(null);
      return next;
    } catch (caught) {
      setOffline(messageOf(caught));
      return null;
    }
  }, [heist]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const status = scene?.state.status;
  const takeover = status?.[0] === "Frozen" ? status[1] : null;
  useFrozenLook(takeover !== null);

  if (!scene) {
    return offline ? <Problem>{offline}</Problem> : <p role="status">Loading the account…</p>;
  }

  /** Makes a real attempt and writes down how it went. */
  const attempt = (what: string, action: () => Promise<unknown>, success: string) =>
    run(what, async () => {
      let failure: unknown;
      await action().catch((caught) => (failure = caught));
      // The account may have changed hands since the last look.
      const now = (await refresh()) ?? scene;
      const refused = failure !== undefined && (failure instanceof RookRefused || now.recovered);
      const result = failure === undefined ? success : whyNot(failure, now);
      setTries((list) => [{ id: list.length, what, refused, result }, ...list]);
    });

  const waiting = scene.state.queue[0];
  const wait = takeover ? left(takeover.ready_at) : 0;
  const isBusy = busy !== null;

  return (
    <div className="home">
      <section className="money" aria-label="The money">
        <h1>
          <span className="figure">{formatAmount(scene.balance)}</span> USDC still there
        </h1>
        <p>
          You’ve taken <strong className="readout">{usd(scene.taken)}</strong>
          {scene.recovered && scene.balance > 0n && ", and that’s all you’ll get"}.
        </p>
        {offline && <Problem>These figures may be out of date. {offline}</Problem>}
      </section>

      <section>
        <h2>You’re the thief</h2>
        <p>
          {scene.recovered
            ? "Your key has been replaced. Try it and see."
            : takeover
              ? "The owner froze the account. Try to stop them, or keep taking."
              : "You hold the owner’s spending key. Every button makes a real attempt."}
        </p>
        <div className="tries">
          {scene.balance > 0n && (
            <button
              disabled={isBusy}
              onClick={() =>
                void attempt(
                  `Take all ${usd(scene.balance)}`,
                  () => takeNow(heist, scene.balance),
                  "Done. It’s yours.",
                )
              }
            >
              Take everything
            </button>
          )}
          {scene.left > 0n && scene.left < scene.balance && (
            <button
              disabled={isBusy}
              onClick={() =>
                void attempt(
                  `Take ${usd(scene.left)}`,
                  () => takeNow(heist, scene.left),
                  "Done. That’s the daily limit gone.",
                )
              }
            >
              Take the {usd(scene.left)} limit
            </button>
          )}
          {!waiting && scene.balance > 0n && !takeover && !scene.recovered && (
            <button
              disabled={isBusy}
              onClick={() =>
                void attempt(
                  `Queue ${usd(scene.balance)}`,
                  () => queueIt(heist, scene.balance),
                  "Queued. It’s yours if nobody stops it.",
                )
              }
            >
              Queue the rest
            </button>
          )}
          {takeover ? (
            <button
              disabled={isBusy}
              onClick={() =>
                void attempt(
                  "Stop the takeover",
                  () => orderAlone(heist, scene, "stop the takeover"),
                  "Stopped.",
                )
              }
            >
              Stop the takeover
            </button>
          ) : (
            <button
              disabled={isBusy}
              onClick={() =>
                void attempt(
                  "Raise the daily limit",
                  () => orderAlone(heist, scene, "raise the limit"),
                  "Raised.",
                )
              }
            >
              Raise the daily limit
            </button>
          )}
        </div>
        {waiting && (
          <p>
            {usd(waiting.amount)} is waiting to go to you.{" "}
            {left(waiting.ready_at) > 0
              ? `It leaves in ${duration(left(waiting.ready_at))}, unless the owner acts.`
              : "The owner didn’t act in time."}
          </p>
        )}
        {waiting && left(waiting.ready_at) <= 0 && (
          <button
            disabled={isBusy}
            onClick={() =>
              void attempt(
                `Collect ${usd(waiting.amount)}`,
                () => collect(heist, waiting),
                "Done. Real accounts wait 2 days by default, not 10 minutes.",
              )
            }
          >
            Collect {usd(waiting.amount)}
          </button>
        )}
        <div role="log" aria-label="What you tried" className="log">
          {busy && busy !== "owner" && <p>{busy}: trying…</p>}
          {tries.map((one) => (
            <p key={one.id}>
              <strong>{one.what}.</strong>{" "}
              {one.refused && <strong className="readout">Refused</strong>} {one.result}
            </p>
          ))}
        </div>
      </section>

      <section>
        <h2>You’re the owner</h2>
        {scene.recovered ? (
          <>
            <p>
              A new key is in charge, and {usd(scene.balance)} is still there. The thief got{" "}
              {usd(scene.taken)}.
            </p>
            <a className="button" href="/">
              Open your own account
            </a>
            <button onClick={onRestart}>Play again</button>
          </>
        ) : takeover ? (
          <>
            <p>
              The account is frozen, and anything in the queue is gone.{" "}
              {wait > 0 ? (
                <>
                  Your new key can take over in{" "}
                  <strong className="readout">{duration(wait)}</strong>. Until then, let the thief
                  try to stop it.
                </>
              ) : (
                "The wait is over, so your new key can take charge."
              )}
            </p>
            {wait <= 0 && (
              <button
                className="primary"
                disabled={isBusy}
                onClick={() =>
                  void run("owner", async () => {
                    await finish(heist);
                    await refresh();
                  })
                }
              >
                {busy === "owner" ? "Taking over…" : "Put the new key in charge"}
              </button>
            )}
          </>
        ) : (
          <>
            <p>
              {waiting
                ? `You get an alert: ${usd(waiting.amount)} is about to leave, and you didn’t send it. Your card is in a drawer.`
                : "Let the thief go first. When you’ve seen enough, get your backup card."}
            </p>
            <button
              className="primary"
              disabled={isBusy}
              onClick={() =>
                void run("owner", async () => {
                  await freeze(heist);
                  await refresh();
                })
              }
            >
              {busy === "owner" ? "Freezing…" : "Use backup card A"}
            </button>
            <PhoneCard heist={heist} />
          </>
        )}
        <Problem>{error}</Problem>
      </section>

      <Proof heist={heist} />
    </div>
  );
}

/** Why an attempt failed, for someone who has never heard of Rook. */
function whyNot(error: unknown, scene: Scene): string {
  if (scene.recovered) return "This key isn’t the account’s key any more.";
  if (error instanceof RookRefused) {
    if (error.code === 4) return "The account is frozen, so nobody can spend.";
    if (error.code === 9) return `Only ${usd(scene.left)} can leave right away today.`;
    if (error.code === 11) return "That takes two keys, and you only have one.";
  }
  return messageOf(error);
}

function PhoneCard({ heist }: { heist: Heist }) {
  const card = ownersCard(heist);
  return (
    <details>
      <summary>Do it from your phone instead</summary>
      <p>
        Open <strong>{location.host}/panic</strong> on your phone and scan card A. This page will
        see the freeze.
      </p>
      <Qr text={cardQr(card)} label="QR code for backup card A" />
      <p>
        Or type the code <code>{cardCode(card).join(" ")}</code>
      </p>
    </details>
  );
}

function Proof({ heist }: { heist: Heist }) {
  const explorer = `https://stellar.expert/explorer/testnet/contract/${heist.account}`;
  return (
    <section className="proof">
      <h2>Check it yourself</h2>
      <p>
        This is a live contract, and every payment, freeze and takeover is{" "}
        <a href={explorer} target="_blank" rel="noreferrer">
          on the public record
        </a>
        . Refused attempts aren’t, because the network turns them down before they’re sent.
      </p>
      <details>
        <summary>Attack it with your own tools</summary>
        <p>
          The spending key is ML-DSA-65, made from this seed. Both backup cards are in this tab too,
          because you play the owner.
        </p>
        <dl>
          <dt>Spending key seed</dt>
          <dd className="address">{heist.stolenSeed}</dd>
          <dt>Account</dt>
          <dd className="address">{heist.account}</dd>
          <dt>Rook contract</dt>
          <dd className="address">{contracts.rook}</dd>
        </dl>
      </details>
    </section>
  );
}
