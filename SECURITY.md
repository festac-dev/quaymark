# Quaymark security notes

- Non-custodial: no keys, no funds, no server-side invoice storage.
  The invoice lives in the link; verification reads public Horizon data.
- Unsigned links are editable by anyone holding them. Optional
  HMAC-signed links (PBKDF2-120k + HMAC-SHA256, secret shared
  out-of-band) detect edits, including flipping testnet/mainnet.
  Symmetric: proves "unchanged since someone who knew the secret made
  it", not identity. A weak secret can be brute-forced offline against
  the signature in the link; use a long random one.
- Network is inside the invoice and the signed payload. Cross-network
  canonical USDC issuers are refused; SEP-7 links carry the network
  passphrase so wallets cannot silently pay on the wrong network.
- Addresses are StrKey-checksum validated; money is integer stroops;
  only successful text-memo payments count; path payments count by the
  delivered side; look-alike issuers are flagged, never counted.
- Page: strict CSP (self + the two Horizon origins only), no CDN, QR
  generated locally, DOM built with textContent (no innerHTML of
  chain data), Horizon paging followed same-origin only, bounded
  retries/timeout, truncation surfaced instead of a false "unpaid".
- Deploy bundle is an 8-file allowlist; the builder refuses
  secret-shaped files/keys. The Docker image copies the same allowlist
  plus the allowlist server. Never deploy the repo root.
- Ed25519 Stellar-key signing is the asymmetric option: the link
  carries the creator's public address + signature, verified
  automatically. The secret key is typed into the page, so only sign
  on a device/page you trust; it is never sent or stored.
- Recipient-readiness checks and proof checks read public Horizon
  account/payment data only. Local usage counters store counts only
  (no addresses, memos, amounts or links) in the visitor's browser
  and are never transmitted.
- Known limits: memo-based matching (no muxed/memo-id), classic +
  path payments only (no Soroban transfers), 1,000-payment read bound
  per proof check.
