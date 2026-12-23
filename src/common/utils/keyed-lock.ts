/**
 * Runs work one at a time per key; different keys run concurrently.
 *
 * In-process only: it relies on a single session-management-server process.
 * Running several would additionally need a database lock.
 */
export class KeyedLock {
  private readonly chains = new Map<string, Promise<unknown>>();

  /** Run `fn` once everything queued before it for `key` has settled. */
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const result = prev.then(() => fn());
    // The tail tracks completion, so a failure never blocks the next one.
    const tail = result.then(() => {}, () => {});
    this.chains.set(key, tail);
    void tail.then(() => {
      // Drop idle keys so the map does not grow unbounded.
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return result;
  }
}
