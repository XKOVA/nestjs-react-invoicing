/**
 * Re-check delays while member wallet readiness is not ready. Platform readiness can briefly report
 * provisioning for an already active wallet; this lets the gated controls enable without a reload.
 * The schedule is bounded (about two minutes); a focus return or an attempted action re-checks once more.
 */
export const READINESS_RECHECK_DELAYS_MS: readonly number[] = [
  1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000,
];

export interface ReadinessWatch {
  /** Checks immediately (for example when the user returns or tries a gated action). */
  checkNow(): void;
  stop(): void;
}

/** DOM-free poller so the schedule is testable; the gate itself stays with the caller's `isReady`. */
export function watchReadiness<T>(options: {
  check: (signal: AbortSignal) => Promise<T>;
  isReady: (value: T) => boolean;
  onResult: (value: T) => void;
  delays?: readonly number[];
  /** Skip a scheduled attempt (hidden page, mutation in progress) without spending the budget early. */
  paused?: () => boolean;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}): ReadinessWatch {
  const delays = options.delays ?? READINESS_RECHECK_DELAYS_MS;
  const setTimer =
    options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ??
    ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let attempt = 0;
  let timer: unknown;
  let stopped = false;
  let running = false;
  let abort: AbortController | undefined;
  const schedule = () => {
    if (stopped || attempt >= delays.length) return;
    timer = setTimer(() => {
      timer = undefined;
      if (options.paused?.()) {
        schedule();
        return;
      }
      attempt++;
      void run();
    }, delays[attempt]!);
  };
  const run = async () => {
    if (stopped || running) return;
    running = true;
    abort = new AbortController();
    try {
      const value = await options.check(abort.signal);
      if (stopped) return;
      options.onResult(value);
      if (options.isReady(value)) {
        stopped = true;
        return;
      }
    } catch {
      /* A failed check is retried on the bounded schedule; the gate stays closed. */
    } finally {
      running = false;
      abort = undefined;
    }
    if (timer === undefined) schedule();
  };
  schedule();
  return {
    checkNow() {
      if (stopped || running) return;
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      void run();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      abort?.abort();
    },
  };
}
