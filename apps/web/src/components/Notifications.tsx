import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Toaster, toast as sonner, type ExternalToast } from 'sonner';
import 'sonner/dist/styles.css';

/** Safe presentation only: no provider proofs, tokens, cookies or raw responses. */
export interface Notice {
  priority?: 'high';
  kind: 'pending' | 'info' | 'success' | 'error';
  title: string;
  message: string;
  detail?: string;
  requestId?: string;
  key?: string;
}
interface Toast extends Notice {
  id: string;
  version: number;
}
interface Notifications {
  notify: (notice: Notice) => string;
  update: (id: string, notice: Notice) => void;
  error: (error: unknown, key?: string) => void;
  clear: () => void;
  dismiss: (idOrKey: string) => void;
}
const Context = createContext<Notifications | null>(null);

/** Read-only native modal. Closing restores focus and never sends a mutation. */
export function InformationDialog({
  open,
  title,
  children,
  onClose,
  className = '',
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    titleId = useId();
  useLayoutEffect(() => {
    const node = dialog.current;
    if (open && !node?.open) node?.showModal();
    if (!open && node?.open) node.close();
    return () => {
      if (node?.open) node.close();
    };
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className={`information-dialog ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="quiet" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="information-content">{children}</div>
    </dialog>
  );
}

/**
 * Sonner owns dismissal, animation and remaining lifetime. The stable portal
 * container moves into native dialogs without remounting or restarting timers.
 * Brief requests stay quiet; errors persist and never retry an operation.
 */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const scope = useId();
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState<Toast | null>(null);
  const queue = useRef<Toast[]>([]),
    counter = useRef(0);
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const forget = useCallback((id: string, version?: number) => {
    if (
      version !== undefined &&
      !queue.current.some((item) => item.id === id && item.version === version)
    )
      return;
    clearTimeout(pending.current.get(id));
    pending.current.delete(id);
    queue.current = queue.current.filter((item) => item.id !== id);
  }, []);
  useEffect(() => {
    const node = document.createElement('div');
    node.dataset.notificationHost = '';
    const move = () => {
      const target =
        Array.from(
          document.querySelectorAll<HTMLDialogElement>('dialog[open]'),
        ).at(-1) ?? document.body;
      if (node.parentElement !== target) target.appendChild(node);
    };
    const observer = new MutationObserver(move);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    move();
    setMount(node);
    return () => {
      observer.disconnect();
      node.remove();
      for (const item of queue.current) {
        clearTimeout(pending.current.get(item.id));
        sonner.dismiss(item.id);
      }
      pending.current.clear();
      queue.current = [];
    };
  }, []);
  useLayoutEffect(() => {
    if (mount) mount.hidden = !!selected;
  }, [mount, selected]);

  const publish = useCallback(
    (item: Toast) => {
      clearTimeout(pending.current.get(item.id));
      pending.current.delete(item.id);
      const show = () => {
        pending.current.delete(item.id);
        if (
          !queue.current.some(
            (entry) => entry.id === item.id && entry.version === item.version,
          )
        )
          return;
        // A routine acknowledgment must not cover a newly confirmed outcome.
        if (
          item.kind === 'info' &&
          item.priority !== 'high' &&
          queue.current.some(
            (entry) => entry.id !== item.id && entry.priority === 'high',
          )
        ) {
          forget(item.id);
          sonner.dismiss(item.id);
          return;
        }
        const options: ExternalToast = {
          id: item.id,
          toasterId: scope,
          duration:
            item.kind === 'error' || item.kind === 'pending' ? Infinity : 4500,
          className: `toast toast-${item.kind}`,
          description: item.detail ? (
            <button
              className="toast-details"
              data-notification-details={item.id}
              onClick={() => setSelected(item)}
            >
              View Details
            </button>
          ) : undefined,
          onDismiss: () => forget(item.id, item.version),
          onAutoClose: () => forget(item.id, item.version),
        };
        const content = (
          <div
            role={item.kind === 'error' ? 'alert' : 'status'}
            aria-atomic="true"
          >
            <strong>{item.title}</strong>
            <p>{item.message}</p>
          </div>
        );
        const deliver =
          item.kind === 'pending' ? sonner.loading : sonner[item.kind];
        deliver(content, options);
      };
      if (item.kind === 'pending')
        pending.current.set(item.id, setTimeout(show, 600));
      else show();
    },
    [forget, scope],
  );
  const notify = useCallback(
    (notice: Notice) => {
      const previous = notice.key
        ? queue.current.find((item) => item.key === notice.key)
        : undefined;
      if (
        previous &&
        previous.kind === notice.kind &&
        previous.title === notice.title &&
        previous.message === notice.message &&
        previous.detail === notice.detail &&
        previous.requestId === notice.requestId
      )
        return previous.id;
      const version = ++counter.current,
        id = previous?.id ?? `${scope}-${version}`;
      const item = { ...notice, id, version };
      queue.current = [
        ...queue.current.filter((entry) => entry.id !== id),
        item,
      ];
      publish(item);
      return id;
    },
    [publish, scope],
  );
  const update = useCallback(
    (id: string, notice: Notice) => {
      const previous = queue.current.find((item) => item.id === id);
      // A dismissed or identity-cleared request must not resurrect feedback.
      if (!previous) return;
      const item = { ...previous, ...notice, id, version: ++counter.current };
      queue.current = queue.current.map((entry) =>
        entry.id === id ? item : entry,
      );
      publish(item);
    },
    [publish],
  );
  const dismiss = useCallback(
    (idOrKey: string) => {
      for (const item of [...queue.current])
        if (item.id === idOrKey || item.key === idOrKey) {
          forget(item.id);
          sonner.dismiss(item.id);
        }
    },
    [forget],
  );
  const clear = useCallback(() => {
    for (const item of [...queue.current]) {
      forget(item.id);
      sonner.dismiss(item.id);
    }
    setSelected(null);
  }, [forget]);
  const error = useCallback(
    (value: unknown, key?: string) => {
      const raw =
        value instanceof Error
          ? value.message
          : typeof value === 'string'
            ? value
            : 'The request could not be completed.';
      const match = /^(.*?) \(([a-f0-9-]{36})\)$/.exec(raw);
      // A lost response (RequestInterrupted from the API client) reads as unreachable, never as failure.
      const message =
        (value instanceof Error && value.name === 'RequestInterrupted') ||
        /Failed to fetch|Load failed|NetworkError|abort|timeout/i.test(raw)
          ? 'The app could not be reached. Check your connection, then refresh this item.'
          : /^\[|JSON|Unexpected token/.test(raw)
            ? 'The app returned an unexpected response. Refresh this item before trying again.'
            : (match?.[1] ?? raw);
      notify({
        kind: 'error',
        title: 'Action Needs Attention',
        message,
        detail:
          'Your input has been kept. If you submitted an operation, check its current status before submitting again. Closing this message does not retry anything.',
        ...(match ? { requestId: match[2] } : {}),
        ...(key ? { key } : {}),
      });
    },
    [notify],
  );
  useEffect(() => {
    const invalid = (event: Event) => {
      const field =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement ||
        event.target instanceof HTMLTextAreaElement
          ? event.target
          : undefined;
      notify({
        kind: 'error',
        title: 'Check the Highlighted Field',
        message:
          field?.validationMessage ||
          'Complete the highlighted field before continuing.',
        key: 'form-validation',
      });
    };
    const submit = () => dismiss('form-validation');
    document.addEventListener('invalid', invalid, true);
    document.addEventListener('submit', submit);
    return () => {
      document.removeEventListener('invalid', invalid, true);
      document.removeEventListener('submit', submit);
    };
  }, [notify, dismiss]);
  function closeDetails() {
    const id = selected?.id;
    setSelected(null);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-notification-details="${id}"]`)
          ?.focus(),
      ),
    );
  }
  return (
    <Context.Provider value={{ notify, update, error, clear, dismiss }}>
      {children}
      {mount &&
        createPortal(
          <Toaster
            id={scope}
            position="bottom-right"
            richColors
            closeButton
            visibleToasts={3}
            duration={4500}
            offset={24}
            mobileOffset={16}
            className="app-toaster"
            toastOptions={{
              closeButtonAriaLabel: 'Dismiss Notification',
              classNames: { closeButton: 'toast-dismiss' },
            }}
          />,
          mount,
        )}
      <InformationDialog
        open={!!selected}
        title={selected?.title ?? 'Notification Details'}
        onClose={closeDetails}
      >
        <p>{selected?.message}</p>
        <p>{selected?.detail}</p>
        {selected?.requestId && (
          <>
            <h3>Support Details</h3>
            <code>Request ID: {selected.requestId}</code>
          </>
        )}
      </InformationDialog>
    </Context.Provider>
  );
}

/** Sends presentation feedback only; it never retries or grants financial authority. */
export function useNotifications(): Notifications {
  const context = useContext(Context);
  if (!context) throw new Error('NotificationsProvider is required');
  return context;
}

/** Names acknowledged application actions without equating acceptance with settlement. */
export function actionFeedback(
  path: string,
): Pick<Notice, 'title' | 'message'> | null {
  if (path === '/preview/login' || path === '/auth/logout') return null;
  if (path.endsWith('/funding'))
    return {
      title: 'Test Funding Saved',
      message:
        'Your test funding request is saved. Follow its status in the workspace.',
    };
  if (path === '/deployments')
    return {
      title: 'Deployment Requested',
      message:
        'The demo deployment has started. Wait for the token to become active.',
    };
  if (
    path.endsWith('/authorize') ||
    path.endsWith('/submit') ||
    path.endsWith('/transfer')
  )
    return {
      title: 'Submission Saved',
      message:
        'Your request was submitted. Its status will update here when it completes.',
    };
  if (path.endsWith('/approve'))
    return {
      title: 'Review Saved',
      message:
        'Your approval is saved. Check whether more approvals or submission are needed.',
    };
  if (path.endsWith('/cancel'))
    return {
      title: 'Invoice Cancelled',
      message: 'The preview invoice was cancelled without a payment.',
    };
  if (path.endsWith('/decline'))
    return {
      title: 'Request Declined',
      message: 'The request remains unpaid; no receipt was created.',
    };
  if (path.endsWith('/issue'))
    return {
      title: 'Payment Request Issued',
      message: 'The designated payer can now review the frozen invoice.',
    };
  if (path.endsWith('/edit') || path === '/business/invoices')
    return {
      title: 'Draft Saved',
      message: 'Your saved draft is ready to review before issuing.',
    };
  if (path.endsWith('/advance-nonce'))
    return {
      title: 'Demo Reviews Invalidated',
      message: 'Outstanding reviews now need fresh independent approvals.',
    };
  return null;
}

/** A validated, safe result projection. Initial history does not generate notifications. */
export interface ResultNotice {
  key: string;
  status: string;
  noun: string;
  detail: string;
}
/** Announces newly validated result transitions within one actor scope; it performs no reads, retries or mutations. */
export function useResultNotifications(
  results: ResultNotice[],
  actor?: string,
) {
  const { notify } = useNotifications();
  const seen = useRef<{ actor?: string; statuses: Map<string, string> }>({
    statuses: new Map(),
  });
  useEffect(() => {
    if (!actor || seen.current.actor !== actor) {
      seen.current = {
        actor,
        statuses: new Map(results.map((result) => [result.key, result.status])),
      };
      return;
    }
    for (const result of results) {
      const previous = seen.current.statuses.get(result.key);
      seen.current.statuses.set(result.key, result.status);
      if (previous === result.status) continue;
      const outcomes: Record<string, [Notice['kind'], string, string]> = {
        confirmed: [
          'success',
          'Confirmed in Preview',
          'The demo operation is complete. No real assets moved.',
        ],
        active: [
          'success',
          'Active in Preview',
          'Your demo token is active and ready to use.',
        ],
        failed: [
          'error',
          'Did Not Complete',
          'This operation did not complete. Open its details before trying another action.',
        ],
        blocked: [
          'error',
          'Blocked',
          'This operation is blocked. Open its details to see what needs to change.',
        ],
        unknown: [
          'info',
          'Outcome Unresolved',
          'We could not confirm the outcome. Refresh this operation before submitting anything again.',
        ],
        stale: [
          'info',
          'Needs a New Review',
          'Old approvals cannot authorize this operation. Review the changed nonce, owner set or expiry.',
        ],
      };
      const outcome = outcomes[result.status];
      if (outcome)
        notify({
          key: result.key,
          priority: 'high',
          kind: outcome[0],
          title: `${result.noun} · ${outcome[1]}`,
          message: outcome[2],
          detail: result.detail,
        });
    }
  }, [results, actor, notify]);
}
