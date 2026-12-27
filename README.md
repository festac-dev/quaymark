![Quaymark logo](logo.png)

# Quaymark

Invoice links that prove themselves paid, in USDC on Stellar.

A freelancer sends one link. The link states the amount, the exact USDC
issuer, the recipient address and a memo reference. When the payer pays,
the link checks Horizon itself and turns into a proof page either side can
share. No screenshots, no squinting at an explorer, no "trust me, I sent it."

## Why the issuer check matters

On Stellar, anyone can issue a token called USDC. The code is just a label.
Only the issuer account makes it the real thing. Quaymark checks code
**and** issuer, so look-alike USDC from a copycat issuer never settles an
invoice. It gets called out on the proof page instead.

## What it verifies

- Asset code and issuer, exactly
- Recipient address
- Memo / reference on the transaction
- Total received across payments, so part-payments add up
- Honest states: **paid**, **part-paid**, **overpaid**, **unpaid**, and
  **wrong issuer** when look-alike USDC shows up
- Exact money: totals are compared in integer stroops, so one stroop
  short is part-paid and one stroop over is overpaid. No float rounding.
- Only successful transactions with a **text** memo count. A memo-ID or
  hash memo never settles an invoice, even if its string matches.
- Path payments count by the amount and asset actually delivered to the
  recipient.
- Addresses are checksum-validated (StrKey), so a typo'd recipient or
  issuer is rejected instead of creating an unpayable invoice.
- The proof page tells the payer exactly how to pay: copyable recipient,
  amount, issuer and memo, a SEP-7 `web+stellar:pay` wallet link, and a
  QR code of that link generated locally in the page (vendored encoder,
  no network, no QR API seeing your invoice).
- Payment history is paged: the check follows Horizon's cursor beyond
  the first 100 payments (up to 1,000), and says so plainly if an
  account's history is longer than what was read.
- Links can be HMAC-signed with a shared secret (optional). The payer
  enters the secret on the proof page to verify amount, recipient,
  issuer and memo were not edited after signing.
- Stronger: **Ed25519-signed with the creator's Stellar key** (optional).
  Stellar account keys are Ed25519 keys, so the link carries the
  creator's public G… address and a signature any payer verifies
  automatically on the proof page — no shared secret, and it proves the
  invoice came from whoever controls that account. Pure-JS verification
  (extended coordinates, ~10ms) cross-checked against stellar-sdk and
  WebCrypto in tests. The secret key is used in-page only, never sent
  or stored, and the field clears after signing.
- **Proof receipts**: download a JSON snapshot of a check (invoice,
  verdict, counted/flagged transaction hashes, Horizon, timestamp).
  `verifyProofReceipt` re-derives the verdict offline so edited totals
  are caught; hashes can be re-checked on Horizon/explorer. The receipt
  says plainly it does not prove payment by itself.
- **Mainnet mode**: the network (testnet/mainnet) is part of the
  invoice and the signed payload, so a mainnet invoice is only ever
  checked against Horizon mainnet with the canonical mainnet USDC
  issuer; cross-network canonical issuers are refused outright, and
  SEP-7 links carry the network passphrase so a wallet cannot silently
  pay on the wrong network. Pre-network links decode as testnet and
  their signatures still verify.
- Horizon reads time out and retry 429/502/503/504 with capped
  backoff (Retry-After honoured), so a rate-limited public Horizon
  does not fail the proof check.
- **Recipient readiness preflight**: before anyone pays, the page reads
  the recipient account on the invoice's network and says whether it
  exists and has an authorized trustline (with limit headroom) for the
  exact asset/issuer — the failure that otherwise only appears in the
  payer's wallet. Available on the create form and every proof page.
- **Due dates**: optional, validated as a real calendar date, shown on
  the proof page, stamped overdue when still owed past the date, and
  covered by both signatures when present (pre-due signed links still
  verify unchanged).
- **Share message**: one tap copies a plain-text message (amount,
  network, memo requirement, due date, link) for WhatsApp/email.
- **Receipt verifier in the page**: paste a proof receipt and its
  verdict is re-derived offline; edited totals/flags/lists, duplicate
  operations and network mismatches are rejected.
- **Privacy-safe local counters**: counts only (invoices created, proof
  checks, receipts) in the visitor's own browser — no addresses, memos,
  amounts or links stored, nothing transmitted. Exportable/clearable
  on the home page. This is measurement without tracking.
- Duplicate Horizon operations never double-count; display formatting
  is exact from stroops (no float path).

Quaymark never holds funds or keys. Payments move wallet to wallet. The
invoice itself lives inside the link, so there is no account and no
database to run.

## Run it

```bash
npm install
npm start          # http://localhost:4173
npm test           # 66 tests: tamper demo, selective disclosure, verification, pagination, HMAC+Ed25519 signing, receipts, QR, mainnet, retries, readiness, due dates
npm run live-check # opt-in network check: demo vs testnet + real mainnet USDC proof
npm run bundle     # build the exact deploy folder (see DEPLOY.md)
npm run seed       # optional: fresh testnet demo data
```

The app is plain HTML, CSS and JavaScript. `verify.mjs` holds the
verification core and is shared between the page and the tests. The only
dependency is `@stellar/stellar-sdk`, used by the seed script.

## Demo data, honestly labelled

The five demo invoices are real Stellar **testnet** transactions. You can
open every hash on an explorer.

One wrinkle: canonical testnet USDC (issuer
`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, per the
Stellar developer docs) is only distributed through Circle's browser
faucet. So the demo settles in testnet USDC from a stand-in issuer we
control, and the proof page says so. The wrong-issuer invoice was paid
with look-alike USDC from a second issuer, on purpose, to show the check
catching it.

Invoices you create default to testnet with the canonical testnet
issuer. Switch the form's network to mainnet and the issuer defaults
to canonical mainnet USDC
(`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`), checked
against Horizon mainnet. This was verified live read-only on
2026-12-27: `node scripts/live-check.mjs` discovered a real mainnet
USDC text-memo payment and settled an invoice around it (overpaid,
because that exchange memo had been paid repeatedly — the counted
transaction was verified). No funds were spent and no key held.
Mainnet invoices are real-money invoices; the proof page says so.

## How verification works

1. The invoice is encoded into the link hash. Nothing is stored server-side.
2. The proof page asks Horizon for payments to the recipient account,
   joined with their transactions so the memo is visible:
   `GET /accounts/{id}/payments?join=transactions`
3. Payments matching recipient and memo are split into counted (exact
   asset code and issuer), wrong-issuer, and wrong-asset.
4. Counted payments are totalled against the amount due and the state is
   stamped on the page, with links to each transaction.

## Limits, stated plainly

- **Unsigned invoice links can be edited** by anyone holding one and
  re-shared. An unsigned link is only as trustworthy as whoever sent
  it. Signing (above) fixes tampering when creator and payer share a
  secret out-of-band; it is symmetric, so it proves "unchanged since
  someone who knew the secret made it", not identity, and a weak
  secret can be brute-forced offline against the signature in the
  link (PBKDF2 slows that down; use a long random secret). Ed25519
  Stellar-key signing (above) is the asymmetric option: it proves
  account control, but only sign on a device/page you trust, since
  the secret key is typed into the page.
- Memo matching is text-memo based. Muxed addresses and memo IDs are the
  natural next step for platforms with one receiving account.
- The proof page reads up to 1,000 payments for the account (10 pages
  of 100, following Horizon's cursor). Busier platform accounts need
  the Enterprise Proof API's indexed/polling design, not a browser tab.
  If history is truncated, the proof page says so.
- It verifies classic Stellar payments and path payments. Soroban
  contract transfers are out of scope for this build.
- The demo runs on testnet; created invoices can target mainnet
  (above). Public Horizon mainnet rate-limits hard — a busy recipient
  may need re-checks, and the 1,000-payment read bound applies there
  too. No mainnet invoice has been paid *through* Quaymark yet; the
  live proof is read-only verification of a real payment, not usage.

## Screenshots and demo

`screenshots/` holds real renders of the home page and the paid,
wrong-issuer and part-paid proof pages, checked against live Horizon
testnet data. `quaymark-demo.mp4` is a short narrated walkthrough
(synthetic voice, captions burned in, `.srt` sidecar), and
`quaymark-deck.pdf` is the 10-slide deck. Rebuild them with
`python3 make_demo_video.py` and `python3 make_deck.py`
(ffmpeg, Pillow, edge-tts).

## Live demo

- App: https://quaymark.eyechainlabs.cv (also https://quaymark.vercel.app)
- The five demo invoices on the home page check live Stellar testnet
  payments through Horizon.
- **Live build is v0.6.0 (redeployed 2026-12-27):** both domains serve
  the build described above — payer panel/QR, HMAC + Ed25519 signing,
  proof receipts + verifier, payment pagination, mainnet mode,
  recipient-readiness preflight, due dates, share message and local
  counters — verified with `live-check --site` (5 demo states +
  mainnet proof, PASS).
  `DEPLOY.md` has the exact bundle + deploy + verify steps; the
  bundle builder ships an 8-file public allowlist only.

Demo transaction hashes (Stellar testnet):

- QM-DEMO-001 paid in full: `602f567f44619ae65df9416f0854a1589551e402c6d2b6a797ca5fb4939152fb`
- QM-DEMO-002 part-paid: `c40994daf21f0fe9eb08822f6cf3c64764b7713cb4320841c46f15a0660b32bc`
- QM-DEMO-003 overpaid: `bcad3deca8a1db7e79ea8a37f4b8e0c243f33b40da044a55e62f2b782d923c53`
- QM-DEMO-004 wrong issuer (look-alike USDC, caught): `d1489d295fe4cda451792608cb67c654720abb7c7ee4324d7f3c4f04039c42b1`
- QM-DEMO-005 unpaid: no payment, by design
