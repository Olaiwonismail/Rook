import { useState, type FormEvent } from "react";
import type { SpendingKey } from "../core/spending";
import { unlockSpendingKey, type Wallet } from "../core/wallet";
import { PasswordField, useAction } from "./parts";

export function Unlock({
  title,
  wallet,
  onKey,
}: {
  title: string;
  wallet: Wallet;
  onKey: (key: SpendingKey) => void;
}) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (password) void run("unlock", async () => onKey(await unlockSpendingKey(wallet, password)));
  }
  return (
    <form className="narrow" onSubmit={submit} noValidate>
      <h2>{title}</h2>
      <PasswordField
        label="Password"
        error={error}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button className="primary" disabled={busy !== null}>
        {busy ? "Unlocking…" : "Unlock"}
      </button>
      <p className="hint">
        Forgotten it? <a href="/panic/">Use a backup card</a> to move the account to a new key.
      </p>
    </form>
  );
}
