import type { DemoRole } from '../components/Experience.js';
/** Labels only for the server-isolated preview selector; never a source of live authority. */
export const demoRoles: DemoRole[] = [
  {
    id: 'merchant',
    label: 'Atlas Studio',
    detail: 'Create and issue an invoice, then view its receipt.',
    recommended: true,
    extra: false,
  },
  {
    id: 'alice',
    label: 'Alice',
    detail: 'Review a request and authorize your own test payment.',
    recommended: false,
    extra: false,
  },
  {
    id: 'bob',
    label: 'Bob',
    detail: 'Try a second payer with separate records.',
    recommended: false,
    extra: true,
  },
  {
    id: 'otherBusiness',
    label: 'Other business',
    detail: 'Verify that another business cannot read Atlas invoices.',
    recommended: false,
    extra: true,
  },
];
