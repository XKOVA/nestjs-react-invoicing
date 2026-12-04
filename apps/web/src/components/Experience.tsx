import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { amountError } from './amount.js';
import { useNotifications } from './Notifications.js';

/** A local preview identity choice, never an external provider or an authorization grant. */
export interface DemoRole {
  id: string;
  label: string;
  detail: string;
  recommended?: boolean;
  extra?: boolean;
}
/** Derived from safe server projections; a guide never changes domain state on its own. */
export interface Journey {
  steps: { label: string; complete: boolean }[];
  title: string;
  description: string;
  action?: string;
  actor?: string;
  target?: string;
}

/** Takes a user to the relevant form/review without submitting it; keyboard focus follows navigation. */
export function focusSection(id: string) {
  requestAnimationFrame(() => {
    const section = document.getElementById(id);
    if (!section) return;
    section.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
      block: 'start',
    });
    const focus = section.matches('input,button,select')
      ? section
      : (section.querySelector<HTMLElement>('h1, h2, input, button, select') ??
        section);
    if (
      !focus.hasAttribute('tabindex') &&
      !focus.matches('input,button,select')
    )
      focus.setAttribute('tabindex', '-1');
    (focus as HTMLElement).focus({ preventScroll: true });
  });
}

/** Compact progress above the workspace. It describes state and contains no continuation action. */
export function JourneyProgress({ journey }: { journey: Journey }) {
  const current = journey.steps.findIndex((step) => !step.complete);
  return (
    <section
      className="journey-progress"
      id="journey-progress"
      aria-label="Walkthrough Progress"
    >
      <div className="journey-heading">
        <p className="eyebrow">YOUR GUIDED WALKTHROUGH</p>
        <span>
          {journey.steps.filter((step) => step.complete).length} of{' '}
          {journey.steps.length} steps
        </span>
      </div>
      <ol className="journey-steps" aria-label="Walkthrough Progress">
        {journey.steps.map((step, index) => (
          <li
            key={step.label}
            aria-current={index === current ? 'step' : undefined}
            className={step.complete ? 'complete' : ''}
          >
            <span aria-hidden="true">{step.complete ? '✓' : index + 1}</span>
            <div>
              {step.label}
              <small>
                {step.complete
                  ? 'Complete in preview'
                  : index === current
                    ? 'Next step'
                    : 'Coming up'}
              </small>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The single next-step action follows the workspace/review so users continue after interacting. */
export function JourneyGuide({
  journey,
  onNext,
  busy = false,
}: {
  journey: Journey;
  onNext: () => void;
  busy?: boolean;
}) {
  return (
    <section
      className="journey-card"
      id="journey"
      aria-labelledby="journey-title"
    >
      <p className="eyebrow">CONTINUE THE DEMO</p>
      <div className="next-step">
        <div>
          <h2 id="journey-title">{journey.title}</h2>
          <p>{journey.description}</p>
        </div>
        {journey.action && (
          <button data-tour-id="journey-next" disabled={busy} onClick={onNext}>
            {journey.action} <span aria-hidden="true">→</span>
          </button>
        )}
      </div>
    </section>
  );
}

/** Accessible input help for exact decimal text; inline errors appear after blur, and values stay editable. */
export function AmountField({
  id,
  label,
  value,
  onChange,
  decimals = 6,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  decimals?: number;
  hint?: string;
}) {
  const [touched, setTouched] = useState(false);
  const error = amountError(value, decimals);
  return (
    <div className="amount-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setTouched(true)}
        required
        aria-invalid={touched && !!error}
        aria-describedby={`${id}-hint${touched && error ? ` ${id}-error` : ''}`}
      />
      <p className="field-hint" id={`${id}-hint`}>
        {hint ??
          `Use up to ${decimals} decimal places. The server checks the final amount.`}
      </p>
      {touched && error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

/** Explicit fixture choices with enough context to choose the role needed for the next step. */
export function RoleCards({
  roles,
  busy,
  current,
  onChoose,
}: {
  roles: DemoRole[];
  busy: boolean;
  current?: string;
  onChoose: (id: string) => void;
}) {
  const cards = (options: DemoRole[]) => (
    <div className="role-cards">
      {options.map((role) => (
        <button
          key={role.id}
          data-tour-id={`demo-role-${role.id}`}
          disabled={busy || current === role.id}
          className={`role-card${role.recommended ? ' recommended' : ''}`}
          onClick={() => onChoose(role.id)}
        >
          <span className="role-card-top">
            {role.recommended && <span className="role-tag">Start Here</span>}
            {current === role.id && (
              <span className="role-tag">Current Role</span>
            )}
          </span>
          <strong>Explore as {role.label}</strong>
          <span>{role.detail}</span>
        </button>
      ))}
    </div>
  );
  return (
    <>
      {cards(roles.filter((role) => !role.extra))}
      {roles.some((role) => role.extra) && (
        <details className="more-roles">
          <summary>More Demo Roles</summary>
          <p className="muted">
            Explore permissions, alternate owners and resource isolation.
          </p>
          {cards(roles.filter((role) => role.extra))}
        </details>
      )}
    </>
  );
}

/** Opens an explicit preview role change while retaining saved server records and backend ownership checks. */
export function RoleSwitcher({
  roles,
  current,
  busy,
  onChoose,
}: {
  roles: DemoRole[];
  current: string;
  busy: boolean;
  onChoose: (id: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false),
    [failed, setFailed] = useState(false),
    dialog = useRef<HTMLDialogElement>(null),
    handoff = useRef(false),
    titleId = useId();
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) {
      dialog.current.close();
      if (handoff.current) {
        handoff.current = false;
        focusSection('workspace-start');
      }
    }
  }, [open]);
  return (
    <>
      <button
        className="secondary role-switch"
        disabled={busy}
        onClick={() => {
          setFailed(false);
          setOpen(true);
        }}
      >
        Switch Demo Role
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (busy) event.preventDefault();
          else setOpen(false);
        }}
      >
        <div className="dialog-heading">
          <h2 id={titleId}>Choose a Demo Role</h2>
          <button
            className="quiet"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            Close Role Picker
          </button>
        </div>
        <p>
          Saved preview records stay in place. Each role sees only its permitted
          records. This selector is available only in the synthetic preview.
        </p>
        {failed && (
          <p className="field-error" role="alert">
            The role change could not be verified. Close this picker and refresh
            the workspace to check your current session before trying again.
          </p>
        )}
        <RoleCards
          roles={roles}
          current={current}
          busy={busy}
          onChoose={(id) => {
            setFailed(false);
            void onChoose(id)
              .then((result) => {
                if (result === false) setFailed(true);
                else {
                  handoff.current = true;
                  setOpen(false);
                }
              })
              .catch(() => setFailed(true));
          }}
        />
      </dialog>
    </>
  );
}

/** Keeps implementation identifiers available without competing with the human-readable review. */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  return (
    <details className="technical-details">
      <summary>Technical Details</summary>
      <div>{children}</div>
    </details>
  );
}
/** Scenario controls are opt-in so a first-time walkthrough follows the normal outcome. */
export function DemoScenarios({ children }: { children: ReactNode }) {
  return (
    <details className="demo-tools">
      <summary>Try Other Outcomes</summary>
      <p className="muted">These controls affect this local simulation only.</p>
      {children}
    </details>
  );
}

/** Plain-language outcome guidance; unknown is deliberately not displayed as failed or confirmed. */
export function StatusHelp({
  status,
  noun = 'Operation',
}: {
  status: string;
  noun?: string;
}) {
  const descriptions: Record<string, [string, string]> = {
    pending: [
      'Waiting for Confirmation',
      'The request is saved. This preview checks its status automatically; submission alone is not completion.',
    ],
    pending_deploy: [
      'Deployment in Progress',
      'The address and supply are not confirmed yet. Wait for the saved deployment to finish.',
    ],
    pending_signing: [
      'Ready for Payer Authorization',
      'Approving the request prepared a payment. The payer still needs to review and separately authorize it.',
    ],
    awaiting_quorum: [
      'Waiting for Owner Approvals',
      'Each owner can approve once. Another independent owner must review the same operation.',
    ],
    ready: [
      'Quorum Reached: Ready to Submit',
      'The required simulated owners have approved. Return to the proposer or issuer to submit this operation.',
    ],
    confirmed: [
      `${noun} Confirmed in Preview`,
      'The synthetic outcome is complete. No real assets moved and no on-chain signature was produced.',
    ],
    review: [
      'Held for Review',
      'This has not completed. Leave the saved operation in place while its review is resolved.',
    ],
    blocked: [
      'Operation Blocked',
      'This has not completed. Review the restriction before creating a new reviewed action.',
    ],
    failed: [
      'Operation Did Not Complete',
      'No successful outcome is confirmed. Inspect this record before starting a new, explicitly reviewed attempt.',
    ],
    unknown: [
      'Outcome Not Confirmed',
      'The result is unresolved. Refresh this existing record before retrying; an unknown result is not a failed payment.',
    ],
    stale: [
      'A New Review Is Needed',
      'The nonce, owner set or review expiry changed. Old approvals cannot authorize a new operation.',
    ],
  };
  const help = descriptions[status];
  if (!help) return null;
  return (
    <div className={`status-help status-${status}`}>
      <span className="status-symbol" aria-hidden="true">
        {status === 'confirmed'
          ? '✓'
          : ['failed', 'blocked', 'stale'].includes(status)
            ? '!'
            : '…'}
      </span>
      <div>
        <strong>{help[0]}</strong>
        <p>{help[1]}</p>
      </div>
    </div>
  );
}

/** Requires explicit confirmation before a preview cancellation/invalidation. Escape and Back make no request. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<unknown>;
}) {
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    titleId = useId(),
    descriptionId = useId();
  useEffect(() => {
    if (open && !dialog.current?.open) {
      setFailed(false);
      dialog.current?.showModal();
    }
    if (!open && dialog.current?.open) dialog.current?.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        if (busy) event.preventDefault();
        else onClose();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      <p id={descriptionId}>{description}</p>
      {failed && (
        <p className="field-error" role="alert">
          This change could not be verified. Go back and refresh the saved
          record before repeating it. Your input is still available.
        </p>
      )}
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={onClose}>
          Go Back
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={() => {
            setFailed(false);
            void onConfirm()
              .then((result) => {
                if (result === false) setFailed(true);
                else onClose();
              })
              .catch(() => setFailed(true));
          }}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** Copies only the displayed public preview destination, with explicit success/failure feedback. */
export function CopyAddress({ address }: { address: string }) {
  const [message, setMessage] = useState('');
  const { notify } = useNotifications();
  const feedbackId = useId();
  function feedback(copied: boolean) {
    const text = copied
      ? 'Preview address copied.'
      : 'Copy unavailable. Select the address and copy it manually.';
    setMessage(text);
    notify({
      kind: copied ? 'success' : 'error',
      title: copied ? 'Address Copied' : 'Copy Unavailable',
      message: text,
      key: 'copy-address',
    });
  }
  return (
    <div className="copy-address">
      <code>{address}</code>
      <button
        className="secondary"
        aria-describedby={message ? feedbackId : undefined}
        onClick={() => {
          if (!navigator.clipboard?.writeText) {
            feedback(false);
            return;
          }
          void navigator.clipboard.writeText(address).then(
            () => feedback(true),
            () => feedback(false),
          );
        }}
      >
        Copy Address
      </button>
      <span id={feedbackId} className="copy-feedback">
        {message}
      </span>
    </div>
  );
}

/** Human-facing status labels; original enum values remain available in technical details. */
export function statusLabel(status: string): string {
  return (
    (
      {
        mint: 'Mint',
        registry: 'Allowlist',
        pause: 'Pause',
        transfer: 'Transfer',
        awaiting_quorum: 'Awaiting Approvals',
        ready: 'Ready to Submit',
        pending: 'Submitted',
        confirmed: 'Confirmed',
        failed: 'Did Not Complete',
        unknown: 'Unresolved',
        stale: 'Needs New Review',
        pending_deploy: 'Deploying',
        pending_signing: 'Needs Authorization',
        draft: 'Draft',
        requested: 'Awaiting Payer',
        awaiting_payment: 'Payment in Progress',
        paid: 'Paid',
        declined: 'Declined',
        cancelled: 'Cancelled',
        review: 'In Review',
        blocked: 'Blocked',
        none: 'Not Started',
      } as Record<string, string>
    )[status] ?? status
  );
}
