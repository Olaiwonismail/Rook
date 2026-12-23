import { encode } from "uqr";
import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";

/** What browsers say when a request never got through. */
const OFFLINE = /failed to fetch|networkerror|load failed|network error/i;

export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  return OFFLINE.test(error.message)
    ? "Can’t reach the Stellar network. Check your connection and try again."
    : error.message;
}

/** Runs one action at a time and keeps its error. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(name: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(name);
    setError(null);
    try {
      await action();
    } catch (caught) {
      console.error(caught);
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, run };
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}

export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        {...input}
      />
      {note && (
        <p id={`${id}-note`} className={error ? "problem" : "hint"}>
          {note}
        </p>
      )}
    </div>
  );
}

export function Choice({
  label,
  hint,
  value,
  onChange,
  options,
}: {
  label: string;
  hint: string;
  value: number;
  onChange: (value: number) => void;
  options: [number, string][];
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        aria-describedby={`${id}-note`}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {options.map(([seconds, name]) => (
          <option key={seconds} value={seconds}>
            {name}
          </option>
        ))}
      </select>
      <p id={`${id}-note`} className="hint">
        {hint}
      </p>
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p className="problem" role="alert">
      {children}
    </p>
  ) : null;
}

export function Qr({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: "M", border: 4 });
  const path = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <path d={path} shapeRendering="crispEdges" />
    </svg>
  );
}

/** "2 days", "1 minute", "75 seconds": the biggest unit that is still accurate. */
export function duration(seconds: number): string {
  const units: [number, string][] = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  const [size, name] = units.find(([unit]) => seconds === unit || seconds >= 2 * unit) ?? [
    1,
    "second",
  ];
  const count = Math.max(1, Math.round(seconds / size));
  return `${count} ${name}${count === 1 ? "" : "s"}`;
}

export const shorten = (address: string) => `${address.slice(0, 6)}…${address.slice(-6)}`;

export const CARD_NAMES = ["A", "B"] as const;
export const cardName = (slot: number) => CARD_NAMES[slot] ?? "?";

/** The network's clock runs a few seconds behind this device. */
const CLOCK_SLACK = 6;

/** Seconds until a moment on the network's clock, counted down every second. */
export function useCountdown(): (moment: bigint) => number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return (moment) => Number(moment) + CLOCK_SLACK - now;
}

export const when = (seconds: bigint) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
    Number(seconds) * 1000,
  );

/** Turns the whole page cold and dark while an account is frozen. */
export function useFrozenLook(frozen: boolean) {
  useEffect(() => {
    document.documentElement.classList.toggle("frozen", frozen);
    return () => document.documentElement.classList.remove("frozen");
  }, [frozen]);
}

export function PasswordField(props: FieldProps & { isNew?: boolean }) {
  const { isNew, ...field } = props;
  const [shown, setShown] = useState(false);
  return (
    <div className="password">
      <Field
        {...field}
        type={shown ? "text" : "password"}
        autoComplete={isNew ? "new-password" : "current-password"}
        autoCapitalize="none"
        spellCheck={false}
      />
      <label className="check">
        <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
        Show password
      </label>
    </div>
  );
}
