import { describe, it, expect } from 'vitest';
import { createSandboxLifecycle } from '../../apps/api/src/sandbox/lifecycle.js';
describe('Owned sandbox initialization and shutdown', () => {
  it('starts no timer on init failure and closes pool despite application close failure', async () => {
    const calls: string[] = [];
    const lifecycle = createSandboxLifecycle({
      worker: {
        async tick() {
          calls.push('tick');
        },
        async close() {
          calls.push('drain');
        },
      },
      closePool: async () => {
        calls.push('pool');
      },
      clock: {
        every() {
          calls.push('timer');
          return {};
        },
        clear() {
          calls.push('clear');
        },
      },
    });
    const close = lifecycle.wrapClose(async () => {
      calls.push('application');
      throw new Error('controlled close failure');
    });
    await expect(
      lifecycle.initialize(async () => {
        throw new Error('controlled init failure');
      }, close),
    ).rejects.toThrow('application-init');
    expect(calls).toEqual(['application', 'drain', 'pool']);
  });
  it('shares one drain across signal/close and attempts pool close after worker failure', async () => {
    const calls: string[] = [];
    const lifecycle = createSandboxLifecycle({
      worker: {
        async tick() {},
        async close() {
          calls.push('drain');
          throw new Error('controlled drain failure');
        },
      },
      closePool: async () => {
        calls.push('pool');
      },
      clock: {
        every() {
          calls.push('timer');
          return {};
        },
        clear() {
          calls.push('clear');
        },
      },
    });
    const close = lifecycle.wrapClose(async () => {
      calls.push('application');
    });
    await lifecycle.initialize(async () => {}, close);
    await expect(close()).rejects.toThrow('worker-drain');
    await expect(lifecycle.onApplicationShutdown()).rejects.toThrow(
      'worker-drain',
    );
    expect(calls).toEqual(['timer', 'application', 'clear', 'drain', 'pool']);
  });
});
