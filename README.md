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
  amount, issuer and memo, plus a SEP-7 `web+stellar:pay` wallet link.

Quaymark never holds funds or keys. Payments move wallet to wallet. The
invoice itself lives inside the link, so there is no account and no
database to run.

## Run it

```bash
npm install
npm start          # http://localhost:4173
npm test           # 26 verification logic tests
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

Invoices you create in the form default to the canonical testnet issuer.
Point the issuer field at mainnet USDC
(`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) and Horizon
mainnet, and the same code verifies real payments. That switch is
deliberately not flipped in this build.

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

- **Invoice links are unsigned.** Anyone holding a link could edit the
  amount or recipient and re-share it. A link is only as trustworthy as
  whoever sent it, so send it through a channel the payer trusts and
  check the recipient, issuer and memo on the proof page before paying.
  Issuer-signed links are the natural next step.
- Memo matching is text-memo based. Muxed addresses and memo IDs are the
  natural next step for platforms with one receiving account.
- The proof page reads the most recent 100 payments for the account.
  Fine for a freelancer, not yet for a busy platform account.
- It verifies classic Stellar payments and path payments. Soroban
  contract transfers are out of scope for this build.
- This build runs on testnet. Mainnet is a config switch (issuer +
  Horizon URL), deliberately not flipped here.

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

Demo transaction hashes (Stellar testnet):

- QM-DEMO-001 paid in full: `602f567f44619ae65df9416f0854a1589551e402c6d2b6a797ca5fb4939152fb`
- QM-DEMO-002 part-paid: `c40994daf21f0fe9eb08822f6cf3c64764b7713cb4320841c46f15a0660b32bc`
- QM-DEMO-003 overpaid: `bcad3deca8a1db7e79ea8a37f4b8e0c243f33b40da044a55e62f2b782d923c53`
- QM-DEMO-004 wrong issuer (look-alike USDC, caught): `d1489d295fe4cda451792608cb67c654720abb7c7ee4324d7f3c4f04039c42b1`
- QM-DEMO-005 unpaid: no payment, by design
