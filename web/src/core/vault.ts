/** Encrypts secrets before they are stored, with AES-256-GCM. */
import { fromHex, text, toHex } from "./bytes";

export const MIN_PASSWORD = 10;

/**
 * PBKDF2 rounds. OWASP asks for at least 600,000. This runs natively in the
 * browser, where scrypt in JavaScript took seconds to unlock.
 */
const ROUNDS = 1_000_000;

export interface Sealed {
  iv: string;
  data: string;
}

export interface Locked extends Sealed {
  salt: string;
}

export class WrongPassword extends Error {
  constructor() {
    super("That password doesn’t open this key.");
  }
}

/** `label` is not secret, but the same one is needed to open it again. */
export async function seal(
  key: CryptoKey,
  secret: Uint8Array<ArrayBuffer>,
  label: string,
): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = { name: "AES-GCM", iv, additionalData: text(label) };
  const data = await crypto.subtle.encrypt(box, key, secret);
  return { iv: toHex(iv), data: toHex(new Uint8Array(data)) };
}

export async function unseal(key: CryptoKey, sealed: Sealed, label: string) {
  const box = { name: "AES-GCM", iv: fromHex(sealed.iv), additionalData: text(label) };
  return new Uint8Array(await crypto.subtle.decrypt(box, key, fromHex(sealed.data)));
}

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const typed = text(password.normalize("NFKC"));
  const raw = await crypto.subtle.importKey("raw", typed, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function lock(
  password: string,
  secret: Uint8Array<ArrayBuffer>,
  label: string,
): Promise<Locked> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toHex(salt), ...(await seal(await passwordKey(password, salt), secret, label)) };
}

export async function unlock(password: string, locked: Locked, label: string) {
  const key = await passwordKey(password, fromHex(locked.salt));
  try {
    return await unseal(key, locked, label);
  } catch {
    throw new WrongPassword();
  }
}

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/**
 * A key this browser holds but no script can read out. It protects a new
 * spending key in the minute between freezing an account and choosing a
 * password, so freezing never has to wait for one.
 *
 * Some private windows can't store keys. Freezing must still work there, so the
 * key then lasts only until the page closes.
 */
let temporaryKey: Promise<CryptoKey> | undefined;
export const deviceKey = () => storedKey().catch(() => (temporaryKey ??= newKey()));

const newKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

async function storedKey(): Promise<CryptoKey> {
  const open = indexedDB.open("rook", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("keys");
  const db = await done(open);
  try {
    const keys = (mode: IDBTransactionMode) => db.transaction("keys", mode).objectStore("keys");
    const saved = await done<CryptoKey | undefined>(keys("readonly").get("device"));
    if (saved) return saved;
    const made = await newKey();
    // `add` fails if another tab got there first, and then its key is used.
    await done(keys("readwrite").add(made, "device")).catch(() => undefined);
    const kept = await done<CryptoKey | undefined>(keys("readonly").get("device"));
    if (!kept) throw new Error("This browser can’t keep keys.");
    return kept;
  } finally {
    db.close();
  }
}
