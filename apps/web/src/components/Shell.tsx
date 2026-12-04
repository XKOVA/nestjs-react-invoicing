import type { ReactNode } from 'react';
import type { Session } from '@starter/contracts';
import { demoRoles } from '../app/demoRoles.js';
import { DemoGuide } from './DemoGuide.js';
import { TourControls } from './DemoTour.js';
import { RoleCards, RoleSwitcher } from './Experience.js';
/** Persistent preview labeling and explicit synthetic actor selection; no SSO or signer authority is implied. */
export function Shell({
  title,
  subtitle,
  session,
  busy,
  loading,
  onAction,
  onRefresh,
  children,
}: {
  title: string;
  subtitle: string;
  session: Session;
  busy: boolean;
  loading: boolean;
  onAction: (path: string, body?: unknown) => Promise<unknown>;
  onRefresh: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="preview-banner" role="region" aria-label="Preview mode">
        <strong>PREVIEW</strong> Synthetic identities, approvals and balances.
        No real signatures, assets or upstream calls.
      </div>
      <div className="shell">
        <aside>
          <a className="brand" href="/">
            XKOVA<span>DEVELOPER STARTER</span>
          </a>
          <p className="rail-label">{title.toUpperCase()}</p>
          <DemoGuide actor={session.signedIn ? session.actor : undefined} />
          <div className="rail-footer">
            <span className="status-dot" />
            Preview network<p>Fixtures reset on restart</p>
            <a href="/api/openapi.json">Application API ↗</a>
          </div>
        </aside>
        <div className="workspace">
          <header>
            <span className="breadcrumb">{title}</span>
            <span className="sandbox-pill">SYNTHETIC SANDBOX</span>
            {session.signedIn && session.mode === 'preview' && (
              <RoleSwitcher
                roles={demoRoles}
                current={session.actor}
                busy={busy}
                onChoose={(id) => onAction('/preview/login', { actor: id })}
              />
            )}
            {session.signedIn && (
              <button
                data-tour-id="sign-out"
                className="quiet"
                disabled={busy}
                onClick={() => void onAction('/auth/logout')}
              >
                Sign Out {session.displayName}
              </button>
            )}
          </header>
          <main id="main">
            {loading ? (
              <p role="status">Loading workspace…</p>
            ) : !session.signedIn ? (
              <section className="welcome card">
                <p className="eyebrow">BUILD ON XKOVA</p>
                <h1>{title}</h1>
                <p>
                  A business requests payment. The designated payer approves the
                  request, then separately authorizes the payment. A receipt
                  appears only after confirmation.
                </p>
                <div className="welcome-outline">
                  <p className="eyebrow">THE WALKTHROUGH</p>
                  <p>
                    Invoice to receipt · No external account or keys needed.
                  </p>
                </div>
                <TourControls />
                <RoleCards
                  roles={demoRoles}
                  busy={busy}
                  onChoose={(actor) => {
                    void onAction('/preview/login', { actor });
                  }}
                />
                <p className="muted">
                  Choose a synthetic role. Live authentication and real signing
                  are not yet verified for this starter.
                </p>
              </section>
            ) : (
              <>
                <div className="page-title" id="workspace-start">
                  <div>
                    <p className="eyebrow">
                      {session.displayName.toUpperCase()} ·{' '}
                      {session.role.toUpperCase()}
                    </p>
                    <h1>{title}</h1>
                    <p className="muted">{subtitle}</p>
                  </div>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={onRefresh}
                  >
                    Refresh State
                  </button>
                </div>
                <details className="learn-more">
                  <summary>What Does This Starter Demonstrate?</summary>
                  <p className="muted">
                    A business requests payment. The designated payer approves
                    the request, then separately authorizes the payment. A
                    receipt appears only after confirmation.
                  </p>
                  <p className="muted">
                    Everything here is synthetic. Switching roles is a preview
                    tool, and saved records remain scoped by the server.
                  </p>
                </details>
                {children}
                <TourControls />
              </>
            )}
            <footer>
              Built with NestJS + React / Vite
              <span>Independent reference application · preview 0.1</span>
            </footer>
          </main>
        </div>
      </div>
    </>
  );
}
