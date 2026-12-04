import { useEffect, useState } from 'react';
import { demoRoles } from '../app/demoRoles.js';

const guide = {
  intro:
    'Follow an invoice from a business draft to a payer’s confirmed payment and receipt.',
  flow: [
    'Create an invoice',
    'Review as the payer',
    'Confirm and view the receipt',
  ],
  roles: [
    ['Atlas Studio', 'Creates and issues invoices.'],
    ['Alice', 'Reviews the request and authorizes her payment.'],
  ],
  concept:
    'Approving a request prepares a payment. A receipt appears only after separate authorization and confirmation.',
};

/** Explains this standalone demo and the selected fixture role; this text never grants authority. */
export function DemoGuide({ actor }: { actor?: string }) {
  const [expanded, setExpanded] = useState(
    () => matchMedia('(min-width: 851px)').matches,
  );
  useEffect(() => {
    const query = matchMedia('(min-width: 851px)');
    const resize = (event: MediaQueryListEvent) => setExpanded(event.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  const role = demoRoles.find((item) => item.id === actor);
  return (
    <details
      className="demo-guide"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>About This Demo</summary>
      <div className="demo-guide-content">
        <p>{guide.intro}</p>
        <p className="demo-guide-label">The Flow</p>
        <ol className="demo-guide-flow">
          {guide.flow.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {role && (
          <div className="demo-guide-role">
            <p className="demo-guide-label">Your Role</p>
            <strong>{role.label}</strong>
            <p>{role.detail}</p>
          </div>
        )}
        <p className="demo-guide-label">Who Does What</p>
        <dl>
          {guide.roles.map(([name, detail]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
        <p className="demo-guide-label">Key Concept</p>
        <p>{guide.concept}</p>
        <p className="demo-guide-boundary">
          Synthetic preview · No real signatures or assets.
        </p>
      </div>
    </details>
  );
}
