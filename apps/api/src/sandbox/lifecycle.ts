type Worker = { tick(): Promise<unknown>; close(): Promise<unknown> };
interface Timer {
  unref?(): void;
}
interface Clock {
  every(callback: () => void, milliseconds: number): Timer;
  clear(timer: Timer): void;
}
const systemClock: Clock = {
  every: (callback, ms) => setInterval(callback, ms),
  clear: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
};

/** Safe stage names only; underlying upstream errors/credentials are never serialized here. */
export class SandboxLifecycleError extends Error {
  constructor(readonly stages: readonly string[]) {
    super(`Sandbox lifecycle failed: ${stages.join(', ')}`);
  }
}

/** Owns only this application's worker/timer/pool; timers start after successful initialization. */
export function createSandboxLifecycle({
  worker,
  closePool,
  intervalMs = 1000,
  clock = systemClock,
}: {
  worker?: Worker;
  closePool: () => Promise<void>;
  intervalMs?: number;
  clock?: Clock;
}) {
  let timer: Timer | undefined,
    draining: Promise<void> | undefined,
    closing: Promise<void> | undefined;
  let phase: 'created' | 'initializing' | 'ready' | 'closing' | 'closed' =
    'created';
  function drain(): Promise<void> {
    if (draining) return draining;
    phase = 'closing';
    if (timer) {
      clock.clear(timer);
      timer = undefined;
    }
    draining = (async () => {
      const failures: string[] = [];
      try {
        await worker?.close();
      } catch {
        failures.push('worker-drain');
      }
      try {
        await closePool();
      } catch {
        failures.push('pool-close');
      }
      phase = 'closed';
      if (failures.length) throw new SandboxLifecycleError(failures);
    })();
    return draining;
  }
  return {
    // Nest's normal signal hook uses the same idempotent owned-resource drain.
    onApplicationShutdown: drain,
    drain,
    wrapClose(closeApplication: () => Promise<void>): () => Promise<void> {
      return () => {
        if (closing) return closing;
        closing = (async () => {
          const failures: string[] = [];
          try {
            await closeApplication();
          } catch {
            failures.push('application-close');
          }
          try {
            await drain();
          } catch (error) {
            failures.push(
              ...(error instanceof SandboxLifecycleError
                ? error.stages
                : ['resource-close']),
            );
          }
          if (failures.length) throw new SandboxLifecycleError(failures);
        })();
        return closing;
      };
    },
    async initialize(
      initializeApplication: () => Promise<unknown>,
      closeApplication: () => Promise<void>,
    ): Promise<void> {
      if (phase !== 'created')
        throw new SandboxLifecycleError(['initialization-state']);
      phase = 'initializing';
      try {
        await initializeApplication();
      } catch {
        const failures = ['application-init'];
        try {
          await closeApplication();
        } catch {
          failures.push('initialization-close');
        }
        try {
          await drain();
        } catch (error) {
          failures.push(
            ...(error instanceof SandboxLifecycleError
              ? error.stages
              : ['resource-close']),
          );
        }
        throw new SandboxLifecycleError(failures);
      }
      if (phase !== 'initializing') {
        await drain();
        throw new SandboxLifecycleError(['closed-during-initialization']);
      }
      phase = 'ready';
      if (worker) {
        timer = clock.every(() => {
          void worker.tick().catch(() => {});
        }, intervalMs);
        timer.unref?.();
      }
    },
  };
}
