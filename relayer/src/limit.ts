/** Allows each visitor `max` requests in any `windowMs`. */
export class RateLimit {
  #seen = new Map<string, number[]>();
  #max: number;
  #windowMs: number;

  constructor(max: number, windowMs: number) {
    this.#max = max;
    this.#windowMs = windowMs;
  }

  allow(visitor: string, now = Date.now()): boolean {
    const recent = (this.#seen.get(visitor) ?? []).filter((at) => now - at < this.#windowMs);
    const allowed = recent.length < this.#max;
    if (allowed) recent.push(now);
    this.#seen.set(visitor, recent);
    return allowed;
  }

  /** Drops visitors with nothing recent, so memory doesn't grow forever. */
  sweep(now = Date.now()) {
    for (const [visitor, times] of this.#seen) {
      if (times.every((at) => now - at >= this.#windowMs)) this.#seen.delete(visitor);
    }
  }
}
