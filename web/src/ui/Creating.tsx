import { useCallback, useEffect, useRef, useState } from "react";
import { createWallet, type Wallet } from "../core/wallet";
import { messageOf, Problem } from "./parts";

export function Creating({ wallet, onDone }: { wallet: Wallet; onDone: () => void }) {
  const [step, setStep] = useState("Starting");
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const create = useCallback(async () => {
    setError(null);
    try {
      await createWallet(wallet, setStep);
      onDone();
    } catch (caught) {
      console.error(caught);
      setError(messageOf(caught));
    }
  }, [wallet, onDone]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void create();
  }, [create]);

  return (
    <div className="narrow">
      <h1>{error ? "Your account isn’t ready yet" : "Setting up your account"}</h1>
      {error ? (
        <>
          <Problem>{error}</Problem>
          <p>
            Your keys are saved here and your cards are still right. Nothing needs printing again.
          </p>
          <button className="primary" onClick={() => void create()}>
            Try again
          </button>
        </>
      ) : (
        <p role="status">{step}…</p>
      )}
    </div>
  );
}
