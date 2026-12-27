# Quaymark deploy — prepared, NOT yet deployed (re-checked 2026-12-27)

Status at 2026-12-27 (checked by fetching the live pages):

- https://quaymark.eyechainlabs.cv and https://quaymark.vercel.app both
  serve the homepage.
- The live `app.js` is the **old pre-audit build**: shape-only address
  check, `innerHTML` rendering, no payer panel, no SEP-7 link, no QR,
  no signing, 100-payment read, and the "(stand-in demo issuer)" label
  applied to every non-canonical issuer. None of the audit fixes are
  live yet. Do not describe the live site as the current build until
  the redeploy below is done and verified.

Prepared short of deploying (no Vercel auth in these sessions):
`vercel.json` (CSP/security headers matching `server.mjs`, now
allowing both Horizon origins for mainnet mode), `.vercelignore`, an
allowlist bundle builder, CI, a manual live-check workflow, and
Docker/Fly bundles (`Dockerfile` copies the public allowlist +
allowlist server only; `fly.toml` needs Festus's Fly auth and an app
name claim). The local build is now v0.5.0: mainnet mode, Horizon
retry/timeout, Ed25519 Stellar-key signing, proof receipts, 45 tests. `node scripts/live-check.mjs --site`
re-confirms the live site is still the old build on both domains.

## Exact redeploy steps (parent / Festus, with Vercel auth)

```bash
cd quaymark
npm ci
npm test                                  # expect 45/45
node scripts/live-check.mjs --site        # demo+mainnet PASS; site=OLD until redeploy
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
