import { useEffect, useState, type ReactNode } from "react";
import type { Card } from "../core/card";
import { otsKey } from "../core/ots";
import {
  dropRenewal,
  newCardSeeds,
  prepareRenewal,
  renewalProgress,
  savedRenewal,
  sendRenewal,
  type SavedRenewal,
} from "../core/renewal";
import * as rook from "../core/rook";
import type { SpendingKey } from "../core/spending";
import type { Wallet } from "../core/wallet";
import { Cards } from "./Cards";
import {
  CARD_NAMES,
  cardName,
  duration,
  messageOf,
  Problem,
  useAction,
  useCountdown,
} from "./parts";
import { ReadCard } from "./ReadCard";
import { Unlock } from "./Unlock";

/**
 * Replaces both backup cards with the spending key and one card. If a thief has
 * started a takeover with the other card, this is what stops it.
 */
export function Renew({
  wallet,
  spendingKey,
  onKey,
  state,
  refresh,
  onClose,
}: {
  wallet: Wallet;
  spendingKey: SpendingKey | null;
  onKey: (key: SpendingKey) => void;
  state: rook.AccountState;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [renewal, setRenewal] = useState(() => savedRenewal(wallet.account));
  const [card, setCard] = useState<Card | null>(null);
  const left = useCountdown();

  if (renewal) {
    return (
      <Sent
        renewal={renewal}
        state={state}
        refresh={refresh}
        onClose={() => {
          dropRenewal(wallet.account);
          onClose();
        }}
      />
    );
  }

  const takeover = state.status[0] === "Frozen" ? state.status[1] : null;
  const wait = takeover && left(takeover.ready_at);
  const deadline = wait !== null && (
    <p>
      {wait > 0 ? (
        <>
          You have <strong className="readout">{duration(wait)}</strong> before their new key takes
          over.
        </>
      ) : (
        "The wait has ended, so their new key can take over at any moment. You can still stop it."
      )}
    </p>
  );
  const back = (
    <button className="quiet" onClick={onClose}>
      Back to the wallet
    </button>
  );
  const title = takeover ? "Stop the takeover" : "Replace your backup cards";

  if (!spendingKey) {
    return (
      <div className="steps">
        <section className="narrow">
          <h1>{title}</h1>
          <p>It takes two of your keys: the one on this device, and a backup card.</p>
          {deadline}
        </section>
        <Unlock title="Unlock this device’s key" wallet={wallet} onKey={onKey} />
        {back}
      </div>
    );
  }
  if (!card) {
    return (
      <div className="steps">
        <ReadCard title={title} account={wallet.account} onCard={setCard}>
          <p>
            {takeover
              ? `Use card ${cardName(1 - takeover.slot)}. Card ${cardName(takeover.slot)} is the one that froze the account.`
              : "Use the card you still have. You’ll get two new ones, and both old cards stop working."}
          </p>
          {deadline}
        </ReadCard>
        {back}
      </div>
    );
  }
  return (
    <Confirm
      card={card}
      spendingKey={spendingKey}
      state={state}
      title={title}
      onRenewal={async (made) => {
        await refresh();
        setRenewal(made);
      }}
      onOtherCard={() => setCard(null)}
    >
      {deadline}
    </Confirm>
  );
}

function Confirm({
  card,
  spendingKey,
  state,
  title,
  onRenewal,
  onOtherCard,
  children,
}: {
  card: Card;
  spendingKey: SpendingKey;
  state: rook.AccountState;
  title: string;
  onRenewal: (renewal: SavedRenewal) => Promise<void>;
  onOtherCard: () => void;
  children: ReactNode;
}) {
  const { busy, error, run } = useAction();
  // Kept from the first look, because sending changes which cards the account has.
  const [slot] = useState(() => rook.slotOf(state, otsKey(card.seed)));
  const takeover = state.status[0] === "Frozen" ? state.status[1] : null;

  const wrongCard =
    slot < 0
      ? "That card was replaced earlier, so it can’t sign for this account."
      : !busy && takeover?.slot === slot
        ? `That’s card ${cardName(slot)}, the one that froze the account. You need card ${cardName(1 - slot)}.`
        : null;
  if (wrongCard) {
    return (
      <div className="narrow">
        <h1>You need a different card</h1>
        <p>{wrongCard}</p>
        <button className="primary" onClick={onOtherCard}>
          Try another card
        </button>
      </div>
    );
  }
  return (
    <div className="narrow">
      <h1>{title}</h1>
      <p>
        Card {cardName(slot)} and this device’s key will sign together.{" "}
        {takeover && "The takeover ends and you can spend again. "}
        Both old cards stop working, including any copies, and you’ll print two new ones next.
      </p>
      {children}
      <Problem>{error}</Problem>
      <button
        className="primary"
        disabled={busy !== null}
        onClick={() =>
          void run("renew", async () => {
            const renewal = await prepareRenewal(card, slot, spendingKey);
            // Once signed, the next screen takes over, whether or not it lands.
            await sendRenewal(renewal).catch((caught) => console.error(caught));
            await onRenewal(renewal);
          })
        }
      >
        {busy ? "Signing and sending…" : title}
      </button>
      <button className="quiet" disabled={busy !== null} onClick={onOtherCard}>
        Use a different card
      </button>
    </div>
  );
}

function Sent({
  renewal,
  state,
  refresh,
  onClose,
}: {
  renewal: SavedRenewal;
  state: rook.AccountState;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const { busy, error, run } = useAction();
  const progress = renewalProgress(renewal, state);
  const [seeds, setSeeds] = useState<[Uint8Array, Uint8Array] | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => {
    newCardSeeds(renewal).then(setSeeds, (caught) => setLost(messageOf(caught)));
  }, [renewal]);

  if (progress === "not sent") {
    return (
      <div className="narrow">
        <h1>Your order hasn’t arrived yet</h1>
        <p>
          Both keys have signed, but the network doesn’t have it. It’s safe to send the same
          signatures as many times as you need.
        </p>
        <Problem>{error}</Problem>
        <button
          className="primary"
          disabled={busy !== null}
          onClick={() =>
            void run("send", async () => {
              await sendRenewal(renewal);
              await refresh();
            })
          }
        >
          {busy ? "Sending…" : "Send it again"}
        </button>
      </div>
    );
  }
  if (progress === "too late") {
    return (
      <div className="narrow">
        <h1>This came too late</h1>
        <p>The account’s keys changed before your order arrived, so it can’t work any more.</p>
        <button className="primary" onClick={onClose}>
          Back to the wallet
        </button>
      </div>
    );
  }
  if (!seeds) {
    return (
      <div className="narrow">
        <h1>Your new cards</h1>
        {lost ? (
          <>
            <Problem>{lost}</Problem>
            <p>
              Your old cards no longer work either. This key can still pay, so queue everything to a
              new account.
            </p>
            <button onClick={onClose}>Back to the wallet</button>
          </>
        ) : (
          <p role="status">Making your cards…</p>
        )}
      </div>
    );
  }
  return (
    <Cards
      account={renewal.account}
      cards={seeds.map((seed, i) => ({ seed, name: CARD_NAMES[i]! }))}
      title="Your account is safe. Now print both new cards"
      intro="Your old cards don’t work any more, so destroy the ones you have. These two are your only way back in, and this page won’t show them again once you’ve checked them."
      action="Both cards are right"
      onChecked={onClose}
    />
  );
}
