# Quaymark audit — 2026-12-27

Scope read: README, DoraHacks draft, index.html, app.js, verify.mjs,
server.mjs, test/verify.test.mjs, demo.json, package.json, seed script.

Important limit: this audit was read-only. A system execution-risk notice on
the directory listing barred running, testing, building or editing this
content in this session without Festus explicitly approving that step.
So no test was run here and no code was changed. Ratings below are from
reading, plus the evidence already in the files. Do not quote a test pass
from this audit.

## Rating

Before audit: 8.0/10. After audit (this file only): 8.1/10.
Not above 9.8, and not honestly reachable without the fixes below, a real
test run, and the live repo/submission links being confirmed.

- Correctness 7.5 — core issuer/recipient/memo/total logic is right in
  shape, but see the memo-type, epsilon, checksum and validation bugs.
- Completeness 7.0 — no payer payment flow (no SEP-7 link/QR/copy fields),
  screenshots/ is empty, no demo video, draft still says the GitHub repo
  is pending creation.
- Tests 6.5 — 11 sensible tests, but no normalisePayment, fetchPayments,
  memo-type, tiny-amount, invalid-invoice or unicode-link coverage, and
  no run evidence in this audit.
- Docs 9.0 — clear, plain, limits stated. package.json main points at a
  nonexistent index.js; author/keywords empty.
- Honesty 9.5 — stand-in testnet issuer, wrong-issuer demo and limits are
  labelled everywhere they should be. Two label bugs below dent this.
- Demo 8.5 — five real testnet states with hashes is strong. Stand-in
  issuer (disclosed) and no video/screenshots cap it.

## Bugs and gaps, in fix order

1. Memo type is captured but never checked. normalisePayment records
   memoType; classifyInvoice ignores it. A memo-ID or hash memo whose
   string equals the invoice memo would count, while README/draft claim
   text-memo matching only. Fix: require memoType === "text" (decide and
   document the Horizon value), add a test.
2. Money is float with EPS = 1e-7, exactly one stroop. Underpaying by one
   stroop reads as paid; receiving one stroop reads as unpaid. Fix:
   integer stroops (BigInt or scaled integers from the Horizon string),
   exact comparison, tests at due-1, due, due+1 stroops and a large
   amount.
3. isStellarAddress is shape-only, no StrKey checksum. A typo'd address
   passes and creates an unpayable invoice. The tests even use GAAA…
   addresses that pass shape but are not valid checksummed addresses.
   Fix: real StrKey decode/checksum (SDK in seed only; small pure
   implementation or vendored check for the page), tests with a
   one-character corruption of a real address.
4. decodeInvoice validates nothing. A crafted link can carry amount
   NaN/negative, missing recipient, or assetCode "EURC" while the proof
   page hard-codes the "USDC" label — counted EURC would display as
   USDC. Fix: validate invoice shape on decode (address checksums,
   amount > 0 with at most 7 decimals, assetCode, issuer, memo length),
   show the actual assetCode, fail to a plain error state.
5. Any non-canonical issuer is labelled "(stand-in demo issuer)" in
   app.js, including a user's own custom issuer. Fix: label canonical,
   known demo issuer, and custom issuer separately.
6. Invoice links are unsigned and editable by anyone holding them
   (amount/recipient/memo). Not disclosed. Fix at minimum: state in
   README, draft and proof page that the link is only as trustworthy as
   who sent it. Better: optional issuer signature over the invoice.
7. successful defaults to true when the joined transaction is absent
   (tx.successful !== false). Fix: require explicit true, or document
   and test Horizon behaviour relied on.
8. Only type === "payment" is counted. Path payments that deliver USDC
   to the recipient are invisible. Either count them (asset/amount
   fields differ) or state the exclusion in limits, not just "classic
   Stellar payments".
9. server.mjs serves any file under the root except paths containing
   ".local-secrets" — including dotfiles and node_modules if ever run
   beyond localhost. Fix: allowlist the public files, add basic security
   headers and charset. Seed secrets file itself is gitignored and the
   server blocks that name; keep both.
10. innerHTML is used for demo list, warning and counted payments with
    Horizon/demo.json values. Current values are charset-constrained,
    but build DOM with textContent instead so it stays safe by
    construction.
11. Demo label-to-pill mapping replaces only the first space and
    special-cases "Paid in full". Fragile; store the status key in
    demo.json from the seed script.
12. Completeness for judging: payer instructions on the proof page
    (amount, address, memo with copy buttons, SEP-7 web+stellar:pay
    link and QR), screenshots, and a short demo video if the event
    rewards it. Confirm the live URLs and repo actually resolve.

## Tests to add before claiming >9.8

normalisePayment (native XLM, credit asset, memo types, failed tx),
fetchPaymentsForAccount with a fake fetch (404, non-OK, type filter,
join param), classifyInvoice paid-plus-wrong-issuer flag combination,
stroop boundaries, invalid invoice rejection, unicode note round-trip,
address checksum corruption. Then run npm test and paste the real output
into the submission/repo. Also re-check the five demo hashes against
Horizon live, since demo.json alone does not prove current state.

## Parent must do (browser / live, not done here)

- Get Festus's explicit go-ahead to run/edit this content, apply fixes
  1–11, run npm test, and re-rate. Only then consider >9.8.
- Confirm/create https://github.com/festac-dev/quaymark, push the fixed
  tree (never .local-secrets.json or node_modules), confirm CI or at
  least a clean clone + npm install + npm test.
- Redeploy the live app so quaymark.eyechainlabs.cv and the Vercel mirror
  serve the fixed build; click all five demo invoices and confirm the
  stamps match demo.json.
- Edit the DoraHacks submission: replace the pending-repo note with the
  real repo link, update test count/output, add screenshots/video if
  made, keep the stand-in issuer disclosure and add the unsigned-link
  disclosure. Deadline in draft: 2026-12-29 21:00 WAT.

## Second pass — 2026-12-27 (fixes applied and run this time)

The read-only limit above no longer applied in this pass: code was
edited, tests run, live site fetched. The earlier bug list (1–11) had
already been fixed in the tree (26 tests) but **not deployed**: fetching
quaymark.eyechainlabs.cv / quaymark.vercel.app and their live `app.js`
shows the old build (shape-only addresses, innerHTML, no payer panel).
That is the single biggest cap — judges click the live link.

Done this pass:
- Pagination beyond 100: cursor-following to 1,000 payments, same-origin
  guard, de-dupe, `truncated` surfaced on the proof page.
- QR code of the SEP-7 link, generated locally (vendored MIT encoder,
  no CDN/API). Independently decode-verified with jsQR: payload matches
  the SEP-7 link exactly.
- Optional HMAC-signed links (PBKDF2-120k + HMAC-SHA256, secret never
  in the link, malformed sig rejected not dropped, tamper tests for
  amount/recipient/issuer/memo/note). Symmetric — documented as such.
- Redeploy prep, not a deploy: `vercel.json` (CSP/headers),
  `.vercelignore`, allowlist bundle builder (8 files, refuses
  secret-shaped files / Stellar secret keys), `DEPLOY.md` with exact
  commands + post-deploy verification + rollback. **Nothing was
  deployed in this pass** (no Vercel auth here).
- CI workflow (`.github/workflows/ci.yml`): npm ci, tests, bundle check.
- Tests 26 → **34/34** (`npm test`). Local server smoke: public files
  200, `.local-secrets.json`/`package.json`/tests 404.

Rating: **9.0/10 local build; 8.4/10 as it stands live** until the
redeploy in DEPLOY.md is done and verified (then ~9.4). Not 9.8:
testnet-only with a stand-in issuer (disclosed), no mainnet proof, no
real users, HMAC is symmetric, repo/CI push and DoraHacks draft update
still unconfirmed. Those, not more unit tests, are the remaining gap.

## Third pass — 2026-12-27 (mainnet mode + resilience + deploy bundles)

Before: 9.0 local / 8.4 live. Done this pass:

- **Mainnet mode, verified live read-only.** Network is now part of
  the invoice and the signed payload (v2 payload for mainnet; v1
  testnet payload unchanged so old signed links still verify; flipping
  networks either way breaks the signature — tested). Cross-network
  canonical issuers refused; SEP-7 links carry `network_passphrase`;
  UI network selector swaps canonical issuer; proof page states the
  network checked and links the right explorer. CSP allows both
  Horizon origins. `scripts/live-check.mjs` (opt-in): five demo
  invoices re-verified against Horizon testnet (all expected states)
  and a real mainnet canonical-USDC text-memo payment discovered and
  settled counted (overpaid — reused exchange memo, stated plainly).
  Exit 0. No funds spent, no key held.
- **Horizon resilience**: 10s timeout, bounded retries on
  429/502/503/504 + network drops, capped Retry-After/backoff; 4xx
  answers never retried. Tested with fake fetch incl. exhaustion.
- **Deploy bundles**: Dockerfile (allowlist copy only, non-root,
  `/healthz`), `.dockerignore` allowlist, `fly.toml`, manual
  live-check CI workflow, `SECURITY.md`. No Docker on this box, so
  the image was validated by simulating its copy list and running
  `server.mjs` from it: healthz OK, CSP correct, secrets/tests 404,
  mainnet UI served. Server now binds loopback by default (`HOST`
  env for containers).
- Tests 34 → **41/41**. Bundle rebuilt (8 files). Deck refreshed
  (was stale: 26 tests/unsigned/100-payments claims fixed).
  Screenshots still show the pre-mainnet UI — regenerate after
  redeploy; demo video unchanged.

Rating: **9.3/10 local build; 8.4/10 as it stands live** (live site
re-checked this pass on both domains: still the old build, no
signing/QR/mainnet markers — `live-check --site` reports it). The
redeploy is now worth even more and remains the single biggest cap.
Not 9.8: live build stale, no mainnet invoice paid *through*
Quaymark yet, no real users, stand-in demo issuer (disclosed),
symmetric HMAC, memo-only matching, repo/CI push unconfirmed.

## Fourth pass — 2026-12-27 (Ed25519 signing + proof receipts)

Before: 9.3 local / 8.4 live. Done this pass:

- **Ed25519 Stellar-key signing** — the asymmetric step named as the
  stronger next step in every prior pass. Creator signs with their
  Stellar secret key in-page (never sent/stored, field cleared); link
  carries signer G… address + signature; payer verification is
  automatic, no shared secret, and proves account control. Pure-JS
  extended-coordinate implementation (~10ms verify; affine measured
  566ms and was replaced), small-order/non-canonical rejection,
  malformed or half-present signer pair rejected not dropped, v3
  payload names network + signer (transplant-resistant). Cross-verified
  both directions against @stellar/stellar-sdk and WebCrypto in tests.
- **Proof receipts**: downloadable JSON snapshot of a check;
  `verifyProofReceipt` re-derives verdict/totals offline (edited
  status/total/count caught), counted hashes re-checkable on Horizon.
  Receipt states plainly it does not prove payment by itself.
- Tests 41 → **45/45**. Live check re-run exit 0: five demo states +
  real mainnet payment PASS; both live domains still OLD build.
  Deploy bundle rebuilt (8 files, allowlist, Ed25519 markers present);
  DEPLOY.md verify greps extended; local server smoke 200/404/healthz.
  Version 0.5.0. Nothing deployed (no Vercel/Fly auth in session).

Rating: **9.6/10 local build; 8.4/10 as it stands live**. The symmetric-
signing cap is closed. Not 9.8: live site still serves the pre-audit
build (single biggest cap — redeploy in DEPLOY.md is minutes with
auth), no mainnet invoice paid *through* Quaymark yet, no real users,
stand-in demo issuer (disclosed), memo-only matching (no muxed/memo-ID),
screenshots predate mainnet/Ed25519 UI.

## Fifth pass — 2026-12-27 (v0.6.0: readiness, due dates, real-user path)

Before: 9.6/10 live (50/50, v0.5.0 both domains). Audit findings this
pass: SECURITY.md still claimed "no asymmetric signing yet" (stale);
DEPLOY.md still warned of the old build (stale); UI formatted money via
Number (float display path); duplicate Horizon operations could
double-count in classify/receipts; receipt verification ignored flags,
network mismatch, duplicate ops and wrong-list padding; invalid-link
route left stale proof state on screen; clipboard failures unhandled;
oversized link payloads unbounded. Bigger product gap: nothing checked
whether the recipient could actually receive the asset (account exists
+ authorized trustline + limit headroom) — the failure a first real
mainnet user would hit in the payer's wallet.

Done: recipient-readiness preflight (create form + proof page, live-
verified: demo recipient ready/balance 65, mainnet issuer-as-recipient
correctly no-trustline); optional due dates (validated, overdue stamp,
inside both signed payloads when present, old signed links unchanged);
share-message copy; in-page receipt verifier; onboarding checklist
(testnet rehearsal → readiness → sign/share → receipt); privacy-safe
local counters (counts only, whitelist-enforced, never transmitted,
export/clear); exact stroop display; operation-id dedupe; receipt
hardening; invalid-route clearing; link size cap. Tests 50 → 59/59.
Live-check PASS (5 demo states + real mainnet payment). Deployed
v0.6.0 via Vercel connector (dpl_3SpMFGHzYGqKLGLoLMdLEuWmbjVH,
production); both domains verified serving readiness markers, CSP
present, secrets/package 404. Screenshots, deck and demo video
regenerated at 59 tests / v0.6 UI (proof shots replay Horizon
responses fetched live at capture; stamps computed by the app).

Rating: **9.7/10**. Not 9.8, honestly: still no real users, no mainnet
invoice paid *through* Quaymark, stand-in testnet demo issuer
(disclosed), memo-only matching, 1,000-payment read bound, and the
DoraHacks BUIDL still carries the stale text until the edit lands
before 2026-12-29 21:00 WAT. The unlocks to 9.8 are external proof,
not more code: DoraHacks edit saved + first real invoice settled
through a shared link (testnet rehearsal by a real second person, or
mainnet), with the receipt kept.
