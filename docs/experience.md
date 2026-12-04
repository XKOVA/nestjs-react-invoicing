# Preview Walkthrough and UI Guide

The preview is a synthetic journey that needs no credentials. The guide reads validated server data. A completed step shows preview progress only; it does not show real sign-in, authorization, signing or settlement. Live coverage is described in [optional live testing](optional-live-testing.md).

## Contents

- [Follow the Guide](#follow-the-guide)
- [Explore Other Paths](#explore-other-paths)
- [Maintain the Experience](#maintain-the-experience)
- [Run the Browser Tests](#run-the-browser-tests)
- [Presentation Conventions](#presentation-conventions)
- [Workspace Flow and Sidebar](#workspace-flow-and-sidebar)
- [Notifications and Information Dialogs](#notifications-and-information-dialogs)
- [Guided Tour](#guided-tour)
- [Sandbox Member Experience](#sandbox-member-experience)

## Follow the Guide

1. Choose **Explore as Atlas Studio**, then **Go to Invoice Form**. Save the example draft or change its reference, payer, description and fixed line total.
2. **Edit Draft** loads the saved values and shows **Save Changes**. The reference cannot be changed while editing. Check the payer and total before issuing the request.
3. The guide offers **Continue as Alice** (or Bob for a Bob invoice). Payer approval prepares a payment; it does not authorize or complete it.
4. Review the frozen payment and fee, then simulate authorization. A pending or unknown payment has no receipt.
5. Once paid, **Open Receipt** shows the printable synthetic receipt. **Create Another Invoice** picks a new unused reference and keeps the current record.

## Explore Other Paths

**Switch Demo Role** changes the fixture session without clearing saved records. It exists only in the preview and is not an authentication feature. The current role is disabled in the picker. Escape or **Close** closes the dialog, returns focus and sends nothing. A failed change stays visible in the picker and asks you to refresh.

Cancel and decline ask for confirmation. **Go Back** and Escape send nothing. **Try Other Outcomes** shows alternate payment results; more actors are under **More Demo Roles**.

Amounts stay as decimal text and are never rounded through floating point. Inline guidance explains invalid precision; the server still checks amount, authority, balance and policy. Opaque IDs and digests are under **Technical Details**.

Pending means saved and waiting for an outcome. Unknown means unresolved, not failed or successful. Refresh the existing operation before repeating an action. State is in memory and resets when the API restarts.

## Maintain the Experience

`apps/web/src/app/journey.ts` derives the next step from invoice, request, payment and receipt state. `App.tsx` handles draft editing, selection, confirmation and receipt loading. Its editor keeps extra lines and quantities in API-created drafts while editing the first line's fixed total.

| File                                     | Responsibility                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/app/demoRoles.ts`          | Purpose and order of fixture role cards; grants no authority                                                 |
| `apps/web/src/components/Experience.tsx` | Progress strip, continuation card, role picker, amount field, status help, confirmations and support details |
| `apps/web/src/components/amount.ts`      | Amount display and input guidance without precision loss                                                     |
| `apps/web/src/experience.css`            | Responsive guide and dialog styles, visible focus                                                            |
| `tests/e2e/experience.spec.ts`           | Interaction tests; `preview.spec.ts` keeps the main journey and permission tests                             |

Guidance follows server state. A guide button may focus or prefill a form, change the preview identity or request a refresh. It must never prepare, approve, sign or submit a financial action by itself. Keep fixture controls out of the sandbox identity path.

## Run the Browser Tests

```sh
npm run build
E2E_PORT=4444 npm run test:e2e
```

The default test port is 3444. The override starts a separate server with fresh fixture state, so a running preview can stay on 3444. An occupied test port fails the run. Tests use bundled headless Chromium and need no accounts or keys.

Covered: draft validation and editing, the fixed reference, cancelled, back and failed confirmations with request counts, payer hand-off and keyboard focus, payer authorization, paid receipt, isolation, logout, narrow layout and blocking of external requests.

Desktop and 390px checks, keyboard tests and axe add to visual review. They do not cover every browser, assistive technology, wallet prompt, device or live provider.

## Presentation Conventions

Application headings, buttons, dialog titles, disclosure controls, walkthrough steps and browser-tab titles use Title Case. Short words such as "a", "the", "as", "of" and "to" stay lower case inside a title. Acronyms such as XKOVA and API keep their form. Descriptions use sentence case. User-entered text, amounts, addresses and IDs keep their original casing.

`apps/web/src/style.css` defines a full palette for each button variant with `--button-bg`, `--button-hover-bg`, `--button-active-bg`, `--button-color` and `--button-border`. Text stays readable in every state. `experience.css` defines role cards, status feedback and the focus indicator. Disabled controls use a neutral surface and a not-allowed cursor; hover and pressed styles apply only to enabled buttons. Destructive confirmations are red, review and unresolved states amber, confirmed states green, always with text as well.

`tests/e2e/presentation.spec.ts` and `support/presentation.ts` measure text contrast (at least 4.5:1), field border contrast (3:1), distinct hover and pressed states, stable disabled styling, keyboard outlines (3:1), reduced motion and narrow dialogs.

## Workspace Flow and Sidebar

The progress strip sits above the workspace and has no button. The single **Continue the Demo** card follows the forms, saved records and review. After a role change, focus moves to the new workspace heading.

`apps/web/src/components/DemoGuide.tsx` provides the sidebar: the outcome, the flow, the current fixture role, who does what and a key concept. It is open by default on desktop and collapses at 850px or narrower, where **About This Demo** opens it with the keyboard. The sidebar explains only and grants no authority.

## Notifications and Information Dialogs

`apps/web/src/components/Notifications.tsx` wraps Sonner 2.0.8 (exact pin). Role changes, refreshes, navigation and selection stay quiet. A request shows one progress and outcome notice; progress appears only after 600ms. Field guidance stays inline.

Errors stay until dismissed. Success and information notices close after 4.5 seconds of display, pausing on hover or focus. Up to three notices show at once, and repeated errors are merged. A dismissed request cannot bring its notice back. Changing identity clears earlier notices. No notice retries an action or claims settlement from an acknowledgment.

Notices stack at the bottom right and fit narrow screens. Inside a native dialog, the stack moves into the dialog so it stays above the backdrop without covering the heading or close button. Errors offer **View Details** with recovery guidance and an optional support request ID in a read-only dialog. Escape or **Close** returns focus. Never pass tokens, cookies, provider tokens, raw responses or stack traces to this component.

**View Printable Receipt** opens **Payment Receipt** in a read-only dialog after an authorized read. **Print Receipt** prints it without app controls. Switching roles, logging out or selecting another invoice cancels pending receipt reads.

`tests/e2e/feedback.spec.ts` checks that an error stays visible after eleven seconds and scrolling, details stay in the dialog, Escape returns focus, dismissal works and nothing is retried. A 390px failure inside the role picker stays above its backdrop.

## Guided Tour

Choose **Start Guided Tour** on the welcome page or below the workspace. The tour uses [TourKit React 0.2.0](https://github.com/yz174/tourkit) (exact pin) with a local card and the starter's colors. It starts from the current saved state and never resets the demo.

**Next** and **Back** explain the current task. **Try This Step** closes the overlay and focuses the real control; you then perform the action. A changed state opens the next chapter, including role hand-offs. Pending and unknown chapters stay available through **Resume Guided Tour**. A failed request keeps the task and values in place. No tour control signs in, approves, funds, submits, retries or grants permission. **Finish Guided Tour** ends the tour only.

**Pause Tour**, Escape and **End Tour** are always available. Reloading ends the tour without resetting saved records. The card holds keyboard focus only while open. A missing target ends the tour with an error notice instead of skipping a step. The card fits 390px screens, honors reduced motion and stays inside the viewport. The tour is held in memory, with no analytics, recording, local storage or external requests.

| File                                   | Responsibility                                                  |
| -------------------------------------- | --------------------------------------------------------------- |
| `apps/web/src/app/tour.ts`             | Chapters, copy and targets derived from saved state             |
| `apps/web/src/components/DemoTour.tsx` | TourKit provider, card, lifecycle, launcher and focus hand-off  |
| `apps/web/src/tour.css`                | Card and launcher styles                                        |
| `tests/e2e/tour.spec.ts`               | Opt-in, keyboard, mobile, missing-target and full journey tests |

The `guided-tour` Playwright project uses its own fresh server (default port 4544 with `E2E_PORT=4444`; override with `E2E_TOUR_PORT`). Both ports must be free.

## Sandbox Member Experience

`apps/web/src/sandbox/` is the UI of the sandbox application at https://localhost:5444. The sidebar explains the requester and payer roles and collapses on narrow screens. Sign-in is never a role picker: separate browser profiles keep separate provider and member cookies. Selecting an invoice never grants another member's authority.

The UI validates every response, cancels outdated loads and clears identity-specific feedback and forms. Amounts stay as decimal strings. Wallet provisioning, policy consent, sandbox funding, issuing, approval and signing are separate actions. Pending, unknown, blocked, review, failed, reorganized and confirmed states are shown separately.

Receipts open only after a fresh confirmed read. A failed request keeps the input and its retry identity. The XKOVA-hosted signing page handles the wallet and signature; returning from it starts fresh reads, not a success message.

`sandbox/tour.ts` derives chapters from saved state and has no action callbacks. `tests/e2e/sandbox.spec.ts` uses browser API doubles and four requester and payer combinations; its synthetic label marks test data. The real sandbox server has no fixture fallback.

Sonner's `sonner/dist/styles.css` is bundled as a same-origin CSS file. `apps/web/build/sonner-styles.ts` removes only the duplicate injected stylesheet call in the pinned module; an unexpected layout fails the build. Do not add `unsafe-inline` to the Content Security Policy. After a Sonner upgrade, check CSS, CSP, dialogs, focus, merging and expiry. The browser notices keep Sonner's MIT license text.
