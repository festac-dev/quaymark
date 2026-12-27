# Quaymark deploy

Status at 2026-12-27: https://quaymark.eyechainlabs.cv and
https://quaymark.vercel.app serve the current build (v0.6.0 after the
2026-12-27 redeploy; v0.5.0 before it). Verified by fetching live
`app.js` markers, CSP header, and 404s for `.local-secrets.json` /
`package.json`, plus `node scripts/live-check.mjs --site` (5 demo
states + real mainnet payment, PASS). The pre-audit-build warning
that used to head this file is resolved; do not resurrect it without
re-checking the live markers below.

Prepared: `vercel.json` (CSP/security headers matching `server.mjs`,
allowing both Horizon origins), `.vercelignore`, an allowlist bundle
builder (8 files), CI, a manual live-check workflow, and Docker/Fly
bundles (`Dockerfile` copies the public allowlist + allowlist server
only; `fly.toml` needs Festus's Fly auth and an app name claim).

## Exact redeploy steps (parent / Festus, with Vercel auth)

```bash
cd quaymark
npm ci
npm test                                  # expect 59/59
node scripts/live-check.mjs --site        # demo+mainnet PASS; site markers current
node scripts/make-deploy-bundle.mjs       # builds dist-deploy/, 8 files
cd dist-deploy
npx vercel link                           # link to the existing quaymark project
npx vercel deploy --prod                  # production deploy of the bundle ONLY
```

Never deploy the repo root: it contains `.local-secrets.json`
(testnet seed keys), tests, screenshots and video builds. The bundle
builder refuses to ship secret-shaped files or Stellar secret keys,
and `.vercelignore` is the second line of defence if someone deploys
from the root anyway.

If the Vercel project is git-connected instead, push the repo (with
`.gitignore` intact — it already excludes `.local-secrets.json`,
`node_modules`, `.video-build`; add `dist-deploy/` is already there)
and confirm the production deployment picks up `vercel.json`.

## Verify after deploying (all must pass before claiming live)

```bash
curl -s https://quaymark.vercel.app/app.js | grep -c signaturePanel   # >= 1
curl -s https://quaymark.vercel.app/app.js | grep -c qrDataUri        # >= 1
curl -s https://quaymark.vercel.app/app.js | grep -c NETWORKS         # >= 1 (mainnet mode)
curl -s https://quaymark.vercel.app/verify.mjs | grep -c verifyInvoiceEd25519  # >= 1 (Ed25519 signing)
curl -s https://quaymark.vercel.app/app.js | grep -c buildProofReceipt  # >= 1 (receipts)
curl -s https://quaymark.vercel.app/app.js | grep -c fetchRecipientReadiness  # >= 1 (v0.6 readiness)
curl -s https://quaymark.vercel.app/verify.mjs | grep -c assessRecipientReadiness  # >= 1
curl -sI https://quaymark.vercel.app/ | grep -i content-security-policy
curl -s -o /dev/null -w '%{http_code}\n' https://quaymark.vercel.app/.local-secrets.json  # 404
curl -s -o /dev/null -w '%{http_code}\n' https://quaymark.vercel.app/package.json         # 404
```

Then in a browser: open all five demo invoices on
quaymark.eyechainlabs.cv and confirm the stamps read Paid / Part-paid /
Overpaid / Wrong issuer / Unpaid, the payer panel shows copy fields,
SEP-7 link and QR, and a freshly created signed invoice verifies with
its secret and fails with a wrong one.

## Rollback

Vercel dashboard → quaymark project → Deployments → previous
production deployment → Promote. The old build is stateless (invoice
data lives in links + Horizon), so rollback loses nothing.
