import { useEffect, useState, useRef } from 'react';
import type { z } from 'zod';
import { sessionSchema, okSchema, type Session } from '@starter/contracts';
import { request } from '../api/client.js';
import {
  useNotifications,
  actionFeedback,
} from '../components/Notifications.js';
/** Owns same-origin preview sessions, validated snapshots and bounded polling; never holds provider proof. */
export function useWorkspace<T extends { actor: string; pending: boolean }>(
  schema: z.ZodType<T>,
) {
  const [session, setSession] = useState<Session>({ signedIn: false }),
    [snapshot, setSnapshot] = useState<T>();
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const {
    notify,
    update,
    error: notifyError,
    clear,
    dismiss,
  } = useNotifications();
  const working = useRef(false);
  const generation = useRef(0),
    attempts = useRef(new Map<string, string>());
  async function refresh(signal?: AbortSignal) {
    const run = generation.current;
    const next = await request('/auth/session', sessionSchema, { signal });
    const state = next.signedIn
      ? await request('/snapshot', schema, { signal })
      : undefined;
    if (signal?.aborted || run !== generation.current) return;
    if (next.signedIn && state?.actor !== next.actor)
      throw new Error('Session changed; refresh the workspace');
    setSession(next);
    setSnapshot(state);
  }
  useEffect(() => {
    const abort = new AbortController();
    void refresh(abort.signal)
      .catch((e) => {
        if (!abort.signal.aborted) {
          notifyError(e, 'workspace-load');
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, []);
  useEffect(() => {
    if (!snapshot?.pending) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const end = Date.now() + 15000;
    const poll = async () => {
      if (Date.now() > end) {
        const message =
          'Polling stopped; state remains unresolved. Refresh the existing operation.';

        notifyError(message, 'workspace-poll');
        return;
      }
      try {
        await refresh(abort.signal);
      } catch {
        if (!abort.signal.aborted) {
          const message =
            'Status unavailable; no failure is implied. Refresh the existing operation.';

          notifyError(message, 'workspace-poll');
        }
        return;
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 750);
    };
    timer = setTimeout(() => void poll(), 500);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [snapshot?.pending, session.signedIn ? session.actor : '']);
  async function act(path: string, body: unknown = {}) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);

    if (path === '/preview/login' || path === '/auth/logout') clear();
    dismiss('workspace-action-error');
    const notice = notify({
      kind: 'pending',
      title: 'Saving Step',
      message: 'Please wait while this request is checked.',
      key: 'workspace-action',
    });
    const scope = JSON.stringify([
      session.signedIn ? session.actor : 'public',
      path,
      body,
    ]);
    const key = attempts.current.get(scope) ?? crypto.randomUUID();
    attempts.current.set(scope, key);
    try {
      await request(path, okSchema, {
        body,
        csrf: session.signedIn ? session.csrf : undefined,
        key,
      });
      generation.current++;
      await refresh();
      const feedback = actionFeedback(path);
      if (feedback) update(notice, { kind: 'info', ...feedback });
      else dismiss(notice);
      return true;
    } catch (e) {
      dismiss(notice);
      notifyError(e, 'workspace-action-error');
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return {
    session,
    snapshot,
    /** Only an explicit new-task button retires an old client retry identity. No mutation is sent. */
    beginAnother: (path: string) => {
      for (const key of attempts.current.keys()) {
        const [, storedPath] = JSON.parse(key) as string[];
        if (storedPath === path) attempts.current.delete(key);
      }
    },
    loading,
    busy,
    act,
    refresh: () => {
      if (working.current) return;
      working.current = true;
      setBusy(true);

      void refresh()
        .then(() => dismiss('workspace-refresh-error'))
        .catch((e) => notifyError(e, 'workspace-refresh-error'))
        .finally(() => {
          working.current = false;
          setBusy(false);
        });
    },
  };
}
