import { useState } from "react";
import { forgetWallet, keepDraft, loadWallet, type Draft, type Wallet } from "../core/wallet";
import { Cards } from "./Cards";
import { Creating } from "./Creating";
import { Home } from "./Home";
import { Start } from "./Start";

export function App() {
  const [wallet, setWallet] = useState<Wallet | null>(loadWallet);
  const [draft, setDraft] = useState<Draft | null>(null);

  let screen;
  if (wallet?.pending) {
    screen = <Creating wallet={wallet} onDone={() => setWallet(loadWallet())} />;
  } else if (wallet) {
    screen = (
      <Home
        wallet={wallet}
        onForget={() => {
          forgetWallet();
          setWallet(null);
        }}
      />
    );
  } else if (draft) {
    screen = (
      <Cards
        draft={draft}
        onBack={() => setDraft(null)}
        onChecked={() => {
          setWallet(keepDraft(draft));
          setDraft(null);
        }}
      />
    );
  } else {
    screen = <Start onDraft={setDraft} />;
  }

  return (
    <>
      <header className="top">
        <img src="/rook.svg" alt="" width="32" height="32" />
        <span className="name">Rook</span>
      </header>
      <main>{screen}</main>
      <footer>
        This runs on Stellar’s test network, so the dollars aren’t real. The code hasn’t been
        audited.
      </footer>
    </>
  );
}
