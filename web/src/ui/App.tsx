import { useState } from "react";
import type { SpendingKey } from "../core/spending";
import {
  allAccounts,
  currentWallet,
  forgetWallet,
  saveWallet,
  switchTo,
  type Draft,
  type Wallet,
} from "../core/wallet";
import { Cards } from "./Cards";
import { Creating } from "./Creating";
import { Home } from "./Home";
import { CARD_NAMES } from "./parts";
import { Shell } from "./Shell";
import { Start } from "./Start";

export function App() {
  const [wallet, setWallet] = useState<Wallet | null>(currentWallet);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The unlocked spending key. It is only ever held in memory. */
  const [key, setKey] = useState<SpendingKey | null>(null);

  function open(account: string | null) {
    switchTo(account);
    setKey(null);
    setWallet(currentWallet());
  }

  let screen;
  if (wallet?.pending) {
    screen = <Creating wallet={wallet} onDone={() => setWallet(currentWallet())} />;
  } else if (wallet) {
    screen = (
      <Home
        key={wallet.account}
        wallet={wallet}
        spendingKey={key}
        onKey={setKey}
        accounts={allAccounts()}
        onSwitch={open}
        onForget={() => {
          forgetWallet(wallet.account);
          open(null);
        }}
      />
    );
  } else if (draft) {
    screen = (
      <Cards
        account={draft.wallet.account}
        cards={draft.backupSeeds.map((seed, i) => ({ seed, name: CARD_NAMES[i]! }))}
        title="Print both cards before you go on"
        intro="They are your only way back in, and this page won’t show them again. They aren’t saved on this device. If you have no printer, copy each code and the account by hand."
        action="Create the account"
        onBack={() => setDraft(null)}
        onChecked={() => {
          // Saved before anything is sent, so closing the tab can't lose the
          // spending key of an account that already exists.
          saveWallet(draft.wallet);
          setKey(draft.key);
          setWallet(draft.wallet);
          setDraft(null);
        }}
      />
    );
  } else {
    screen = <Start onDraft={setDraft} accounts={allAccounts()} onOpen={open} />;
  }

  return <Shell link={["/panic/", "Use a backup card"]}>{screen}</Shell>;
}
