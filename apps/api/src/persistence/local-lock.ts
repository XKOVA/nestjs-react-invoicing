/**
 * A local persistence wait exceeded its bound. This is a starter-side capacity failure,
 * never evidence about an upstream XKOVA operation.
 */
export class LocalLockTimeoutError extends Error {
  readonly code = 'local_lock_timeout';
  constructor() {
    super('Timed out waiting for a local record lock');
    this.name = 'LocalLockTimeoutError';
  }
}

/**
 * In-process FIFO mutex per key. Callers queue here, without a pooled database
 * connection, before the single winner takes the cross-replica PostgreSQL advisory lock.
 * Waiters for one member session therefore cannot exhaust the pool.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();
  /** Covers one full upstream deadline held by a mutation (55 seconds) plus local work. */
  constructor(private readonly waitTimeoutMs = 65_000) {}

  async run<R>(key: string, work: () => Promise<R>): Promise<R> {
    const previous = this.tails.get(key);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = (previous ?? Promise.resolve()).then(() => current);
    this.tails.set(key, tail);
    try {
      if (previous) await this.wait(previous);
      return await work();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  /** A timed-out waiter leaves the queue order intact: its own slot is released at once. */
  private async wait(previous: Promise<void>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        previous,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new LocalLockTimeoutError()),
            this.waitTimeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
