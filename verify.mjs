// Quaymark verification core. Pure functions, shared by the web app and tests.
//
// An invoice is { id, recipient, amount, assetCode, issuer, memo, note? }.
// A payment record is the normalised shape produced from Horizon:
// { hash, from, to, amount, amountStroops, assetCode, issuer, memo,
//   memoType, createdAt, successful, type }
//
// Money is compared in integer stroops (1 unit = 10^7 stroops), parsed
// exactly from Horizon's decimal strings with BigInt. No floats, no epsilon:
// underpaying by one stroop is part-paid, overpaying by one is overpaid.
//
// Only text memos count. A memo-ID or hash memo whose string happens to
// equal the invoice memo is ignored, as are failed transactions and any
// payment whose joined transaction does not explicitly say successful.

export const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const MAINNET_USDC_ISSUER =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
// Stand-in issuer that settles the public testnet demo invoices. Labelled
// as such everywhere; never presented as canonical USDC.
export const DEMO_USDC_ISSUER =
  "GD47GI5HLUVONCQA4AA6LWTEBG2SL6MEXO55C7BGE5QVVPSQBFTEVTGW";
export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
export const HORIZON_MAINNET = "https://horizon.stellar.org";

// Network is part of the invoice, not ambient page state: a mainnet
// invoice can never be checked against testnet Horizon (or the reverse)
// by accident, and the signed payload covers it (see below). Links made
// before this field existed decode as testnet, which is what they were.
export const NETWORKS = {
  testnet: {
    horizon: HORIZON_TESTNET,
    explorer: "https://stellar.expert/explorer/testnet",
    usdcIssuer: TESTNET_USDC_ISSUER,
    passphrase: "Test SDF Network ; September 2015",
    label: "Stellar testnet",
  },
  mainnet: {
    horizon: HORIZON_MAINNET,
    explorer: "https://stellar.expert/explorer/public",
    usdcIssuer: MAINNET_USDC_ISSUER,
    passphrase: "Public Global Stellar Network ; September 2015",
    label: "Stellar mainnet",
  },
};

export const STROOPS_PER_UNIT = 10_000_000n;
// Stellar amounts are int64 stroops; cap invoices well inside that.
const MAX_STROOPS = 9_223_372_036_854_775_807n;

// ---- Exact money ----

// Parse a decimal amount (string from Horizon, or number from an invoice
// link) into integer stroops. Returns null for anything that is not a
// non-negative decimal with at most 7 fractional digits.
export function parseStroops(value) {
  let text;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    text = value.toFixed(7);
    // Reject numbers that cannot be represented exactly at 7 decimals
    // (e.g. 0.12345678 rounds to 0.1234568, a different amount).
    if (Math.abs(Number(text) - value) > 1e-12) return null;
  } else if (typeof value === "string") {
    text = value.trim();
    if (!/^\d+(\.\d{1,7})?$/.test(text)) return null;
  } else {
    return null;
  }
  const [whole, frac = ""] = text.split(".");
  const stroops =
    BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, "0") || "0");
  return stroops <= MAX_STROOPS ? stroops : null;
}

export function stroopsToString(stroops) {
  const s = BigInt(stroops);
  const whole = s / STROOPS_PER_UNIT;
  const frac = (s % STROOPS_PER_UNIT).toString().padStart(7, "0");
  const trimmed = frac.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

// Exact display formatting from stroops: grouping without ever going
// through Number, so a huge invoice total displays to the stroop.
export function formatStroops(stroops) {
  const text = stroopsToString(BigInt(stroops));
  const [whole, frac] = text.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

// ---- Stellar address (StrKey) validation, checksum included ----

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out;
}

// CRC16-XModem, the checksum StrKey uses.
function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

// True only for a real, checksummed G... account address. A single
// corrupted character fails, so a typo cannot create an unpayable invoice.
export function isStellarAddress(value) {
  const text = String(value || "").trim();
  if (!/^G[A-Z2-7]{55}$/.test(text)) return false;
  const decoded = base32Decode(text);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== 0x30) return false; // version byte for account IDs
  const payload = decoded.slice(0, 33);
  const expected = crc16(payload);
  const actual = decoded[33] | (decoded[34] << 8); // little-endian
  return expected === actual;
}

// ---- Issuer labelling: canonical, demo stand-in, or custom ----

export function issuerLabel(issuer) {
  if (issuer === TESTNET_USDC_ISSUER) return "canonical testnet USDC";
  if (issuer === MAINNET_USDC_ISSUER) return "canonical mainnet USDC";
  if (issuer === DEMO_USDC_ISSUER) return "stand-in demo issuer (testnet)";
  return "custom issuer — check it is the one you trust";
}

// ---- Invoice validation ----

const utf8Length = (s) => new TextEncoder().encode(s).length;

// Returns { ok: true, invoice } with a normalised copy, or
// { ok: false, error } with a plain-language reason. Used for form input
// and for anything decoded from a link, so a crafted link cannot smuggle
// in a negative amount, a bad address, or a different asset under a
// "USDC" label.
export function validateInvoice(raw) {
  const fail = (error) => ({ ok: false, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("This link does not contain an invoice.");
  }
  const recipient = String(raw.recipient || "").trim();
  if (!isStellarAddress(recipient)) {
    return fail("The recipient is not a valid Stellar address (checksum check failed).");
  }
  const issuer = String(raw.issuer || "").trim();
  if (!isStellarAddress(issuer)) {
    return fail("The asset issuer is not a valid Stellar address (checksum check failed).");
  }
  const assetCode = String(raw.assetCode || "").trim();
  if (!/^[A-Za-z0-9]{1,12}$/.test(assetCode)) {
    return fail("The asset code is missing or invalid.");
  }
  const dueStroops = parseStroops(raw.amount);
  if (dueStroops === null || dueStroops <= 0n) {
    return fail("The amount must be above zero, with at most 7 decimal places.");
  }
  const network = raw.network === undefined ? "testnet" : String(raw.network);
  if (!Object.hasOwn(NETWORKS, network)) {
    return fail("This link names an unknown Stellar network.");
  }
  // Cross-network canonical issuers are always a mistake (or a trick):
  // mainnet USDC does not exist on testnet and vice versa. Custom
  // issuers stay allowed on either network; they are labelled as such.
  if (network === "mainnet" &&
      (issuer === TESTNET_USDC_ISSUER || issuer === DEMO_USDC_ISSUER)) {
    return fail("This mainnet invoice names a testnet USDC issuer. Refusing to check it.");
  }
  if (network === "testnet" && issuer === MAINNET_USDC_ISSUER) {
    return fail("This testnet invoice names the mainnet USDC issuer. Refusing to check it.");
  }
  const memo = String(raw.memo ?? "");
  if (!memo || utf8Length(memo) > 28) {
    return fail("The memo reference must be 1–28 bytes (Stellar text-memo limit).");
  }
  const id = String(raw.id || memo).slice(0, 64);
  const note = String(raw.note || "").slice(0, 140);
  // Optional due date (YYYY-MM-DD, a real calendar date). It is part of
  // the invoice and, when present, of the signed payload (v4), so an
  // edited deadline breaks a signature like any other edited field.
  let due;
  if (raw.due !== undefined && raw.due !== "") {
    const text = String(raw.due);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 ||
        d.getUTCDate() !== +m[3]) {
      return fail("The due date must be a real date (YYYY-MM-DD).");
    }
    due = text;
  }
  // Optional HMAC signature over the canonical invoice (see signInvoice).
  // A malformed sig is rejected outright, never silently dropped, so a
  // signed link cannot be downgraded to an unsigned one by mangling it.
  let sig;
  if (raw.sig !== undefined) {
    if (typeof raw.sig !== "string" || !/^[0-9a-f]{64}$/.test(raw.sig)) {
      return fail("This link carries a malformed signature.");
    }
    sig = raw.sig;
  }
  // Optional Ed25519 (Stellar-key) signature: `signer` is the creator's
  // G... address, `sigEd` the base64url signature. Both or neither; a
  // malformed or half-present pair is rejected, never dropped, so a
  // signed link cannot be downgraded by mangling it.
  let signer, sigEd;
  if (raw.signer !== undefined || raw.sigEd !== undefined) {
    if (!isStellarAddress(String(raw.signer || ""))) {
      return fail("This link carries a malformed signer address.");
    }
    if (typeof raw.sigEd !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(raw.sigEd)) {
      return fail("This link carries a malformed Ed25519 signature.");
    }
    signer = String(raw.signer).trim();
    sigEd = raw.sigEd;
  }
  return {
    ok: true,
    invoice: {
      id,
      recipient,
      // Exact decimal string, never Number: above ~9e8 units a double
      // cannot hold stroop precision, so Number(amount) silently changed
      // the invoice (exact payment classified part-/overpaid, SEP-7 and
      // signed payloads carrying the wrong stroops). Regression-tested.
      amount: stroopsToString(dueStroops),
      assetCode,
      issuer,
      memo,
      network,
      ...(note ? { note } : {}),
      ...(due ? { due } : {}),
      ...(sig ? { sig } : {}),
      ...(signer ? { signer, sigEd } : {}),
    },
  };
}

// ---- Horizon payments ----

const PAYMENT_TYPES = new Set([
  "payment",
  "path_payment_strict_receive",
  "path_payment_strict_send",
]);

export function normalisePayment(record) {
  // Horizon payment operation with join=transactions.
  const tx = record.transaction || {};
  // Path payments deliver a destination amount/asset that can differ from
  // what the sender spent. The destination side is what settles an invoice.
  const isPathSend = record.type === "path_payment_strict_send";
  const amountText = isPathSend ? record.destination_amount : record.amount;
  const assetType = isPathSend ? record.destination_asset_type : record.asset_type;
  const assetCode = isPathSend ? record.destination_asset_code : record.asset_code;
  const assetIssuer = isPathSend
    ? record.destination_asset_issuer
    : record.asset_issuer;
  const amountStroops = parseStroops(amountText);
  return {
    operationId: record.id ?? null,
    hash: record.transaction_hash,
    from: record.from,
    to: record.to,
    amount: amountStroops === null ? NaN : Number(stroopsToString(amountStroops)),
    amountStroops: amountStroops === null ? null : amountStroops.toString(),
    assetCode: assetType === "native" ? "XLM" : assetCode,
    issuer: assetType === "native" ? null : assetIssuer,
    memo: tx.memo ?? record.transaction_memo ?? null,
    memoType: tx.memo_type ?? null,
    createdAt: record.created_at,
    // Require explicit success. A missing joined transaction proves nothing.
    successful: tx.successful === true,
    type: record.type,
  };
}

export function classifyInvoice(invoice, payments) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  const dueStroops = parseStroops(inv.amount);

  // De-dupe by Horizon operation id: the same operation listed twice
  // (overlapping pages, a padded receipt) must never count twice. Two
  // distinct operations in one transaction have distinct ids and both
  // count, as they should.
  const seenOps = new Set();
  const unique = payments.filter((p) => {
    if (p.operationId == null) return true;
    const key = String(p.operationId);
    if (seenOps.has(key)) return false;
    seenOps.add(key);
    return true;
  });
  const relevant = unique.filter(
    (p) =>
      p.successful === true &&
      p.to === inv.recipient &&
      p.memoType === "text" &&
      String(p.memo ?? "") === inv.memo,
  );

  const counted = relevant.filter(
    (p) => p.assetCode === inv.assetCode && p.issuer === inv.issuer,
  );
  const wrongIssuer = relevant.filter(
    (p) => p.assetCode === inv.assetCode && p.issuer !== inv.issuer,
  );
  const wrongAsset = relevant.filter((p) => p.assetCode !== inv.assetCode);

  const stroopsOf = (p) =>
    p.amountStroops != null ? BigInt(p.amountStroops) : (parseStroops(p.amount) ?? 0n);
  const receivedStroops = counted.reduce((sum, p) => sum + stroopsOf(p), 0n);
  const remainingStroops =
    receivedStroops < dueStroops ? dueStroops - receivedStroops : 0n;
  const excessStroops =
    receivedStroops > dueStroops ? receivedStroops - dueStroops : 0n;

  const flags = [];
  if (wrongIssuer.length) flags.push("wrong-issuer");
  if (wrongAsset.length) flags.push("wrong-asset");

  let status;
  if (receivedStroops === 0n) status = wrongIssuer.length ? "wrong-issuer" : "unpaid";
  else if (receivedStroops < dueStroops) status = "part-paid";
  else if (receivedStroops > dueStroops) status = "overpaid";
  else status = "paid";

  const todayUtc = new Date().toISOString().slice(0, 10);
  return {
    status,
    flags,
    dueDate: inv.due || null,
    overdue: Boolean(inv.due && inv.due < todayUtc &&
      (status === "unpaid" || status === "part-paid" || status === "wrong-issuer")),
    due: inv.amount,
    received: Number(stroopsToString(receivedStroops)),
    remaining: Number(stroopsToString(remainingStroops)),
    excess: Number(stroopsToString(excessStroops)),
    dueStroops: dueStroops.toString(),
    receivedStroops: receivedStroops.toString(),
    remainingStroops: remainingStroops.toString(),
    excessStroops: excessStroops.toString(),
    counted,
    wrongIssuer,
    wrongAsset,
  };
}

// Horizon paging: follow _links.next (cursor) so an invoice paid more
// than one page ago still settles — the old build read only the most
// recent 100 payments, so a busy recipient account could hide a real
// payment behind newer unrelated ones and read "unpaid".
// Bounds: page size <= 200 (Horizon cap), at most maxPages pages
// (default 10 x 100 = 1,000 payments), next links followed only on the
// same origin as the Horizon base (SSRF guard), records de-duplicated
// by operation id in case pages overlap while new payments land.
// `truncated` is true when the page budget ran out with more history
// unread — the proof page must say so instead of stamping "unpaid"
// as if it had seen everything.
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

// One Horizon GET with a hard timeout and bounded retries. Horizon (and
// the public mainnet instance especially) rate-limits: a 429 used to
// fail the whole proof check. Retry-After is honoured but capped, so a
// hostile or broken endpoint cannot park the page. 404 and other 4xx
// are answers, not transient faults, and are never retried.
async function fetchHorizonPage(url, { fetchImpl, timeoutMs, retries, sleepImpl }) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleepImpl(Math.min(4000, 250 * 2 ** attempt));
    let res;
    try {
      const signal = typeof AbortSignal !== "undefined" &&
          typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
      res = await fetchImpl(url, signal ? { signal } : undefined);
    } catch (err) {
      lastError = err; // network drop / timeout: transient, retry
      continue;
    }
    if (!RETRYABLE_STATUS.has(res.status) || attempt === retries) return res;
    const retryAfter = Number(res.headers?.get?.("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      await sleepImpl(Math.min(5000, retryAfter * 1000));
    }
    lastError = new Error(`Horizon returned ${res.status}`);
  }
  throw lastError || new Error("Horizon unreachable");
}

export async function fetchPaymentsDetailed(
  accountId,
  { horizon = HORIZON_TESTNET, limit = 100, maxPages = 10, fetchImpl = fetch,
    timeoutMs = 10_000, retries = 2,
    sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  if (!isStellarAddress(accountId)) throw new Error("Invalid Stellar address.");
  const pageSize = Math.max(1, Math.min(200, Math.floor(limit) || 100));
  const budget = Math.max(1, Math.min(50, Math.floor(maxPages) || 10));
  const origin = new URL(horizon).origin;
  let url =
    `${horizon.replace(/\/+$/, "")}/accounts/${accountId}/payments` +
    `?limit=${pageSize}&order=desc&join=transactions`;
  const seen = new Set();
  const payments = [];
  let pages = 0;
  let truncated = false;
  const retryBudget = Math.max(0, Math.min(4, Math.floor(retries) || 0));
  while (url && pages < budget) {
    const res = await fetchHorizonPage(url, {
      fetchImpl,
      timeoutMs: Math.max(1000, Math.min(30_000, timeoutMs || 10_000)),
      retries: retryBudget,
      sleepImpl,
    });
    if (res.status === 404) {
      return { payments: [], pages, truncated: false }; // not funded yet
    }
    if (!res.ok) throw new Error(`Horizon returned ${res.status}`);
    const body = await res.json();
    pages++;
    const records = body._embedded?.records || [];
    for (const record of records) {
      const key =
        record.id ||
        record.paging_token ||
        `${record.transaction_hash}|${record.type}|${record.to}|${record.amount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (PAYMENT_TYPES.has(record.type)) payments.push(normalisePayment(record));
    }
    const next = body._links?.next?.href;
    if (!records.length || !next || next === url) break;
    let nextUrl;
    try {
      nextUrl = new URL(next);
    } catch {
      break;
    }
    if (nextUrl.origin !== origin) break; // never follow paging off-origin
    if (pages >= budget) {
      truncated = true;
      break;
    }
    url = next;
  }
  return { payments, pages, truncated };
}

export async function fetchPaymentsForAccount(accountId, opts = {}) {
  return (await fetchPaymentsDetailed(accountId, opts)).payments;
}

export async function verifyInvoice(invoice, opts = {}) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const network = checked.invoice.network;
  // Horizon follows the invoice's network unless a caller explicitly
  // overrides it (tests, a private Horizon). The page never overrides.
  const horizon = opts.horizon || NETWORKS[network].horizon;
  const { payments, pages, truncated } = await fetchPaymentsDetailed(
    checked.invoice.recipient,
    { ...opts, horizon },
  );
  return {
    ...classifyInvoice(checked.invoice, payments),
    network,
    horizon,
    checkedAt: new Date().toISOString(),
    paymentsChecked: payments.length,
    pagesChecked: pages,
    truncated,
  };
}

// ---- Invoice links ----
// The invoice lives in the link hash. Unsigned links can be edited by
// anyone holding them and re-shared, so an unsigned link is only as
// trustworthy as whoever sent it. Creators can optionally HMAC-sign the
// invoice (signInvoice below); the proof page always shows the exact
// recipient, issuer and memo it checked either way.

export function encodeInvoice(invoice) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const json = JSON.stringify(checked.invoice);
  return btoa(unescape(encodeURIComponent(json)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function decodeInvoice(encoded) {
  if (typeof encoded !== "string" || encoded.length > 8192) {
    throw new Error("This link is damaged and cannot be read as an invoice.");
  }
  const b64 = String(encoded).replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  let raw;
  try {
    raw = JSON.parse(decodeURIComponent(escape(atob(padded))));
  } catch {
    throw new Error("This link is damaged and cannot be read as an invoice.");
  }
  const checked = validateInvoice(raw);
  if (!checked.ok) throw new Error(checked.error);
  return checked.invoice;
}

// ---- Optional signed links (HMAC-SHA256) ----
// The creator may sign the invoice with a shared secret. The signature
// travels in the link; the secret never does. The payer enters the
// secret (shared out-of-band, e.g. in the same trusted thread that
// carried the link, or a call) and the proof page verifies that amount,
// recipient, issuer, memo and note are exactly what was signed — so an
// edited re-share fails loudly instead of looking identical.
//
// Honest limits: this is symmetric. Anyone with the secret can sign, so
// it proves "unchanged since someone who knew the secret made it", not
// identity. The signature in the link also lets an attacker brute-force
// a weak secret offline, so PBKDF2 (120k iterations) slows that down and
// the UI tells creators to use a long random secret. Asymmetric
// (issuer-key) signing remains the stronger next step.

export function canonicalInvoicePayload(invoice) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  // Fixed field order, amount as integer stroops: no float formatting
  // can make two different invoices share a payload, or one invoice
  // produce two payloads.
  // Testnet keeps the exact v1 payload so links signed before the
  // network field existed still verify. Mainnet signs a v2 payload that
  // names the network, so flipping a signed invoice between networks
  // (either direction) breaks the signature.
  if (inv.due) {
    return JSON.stringify({
      v: 4, network: inv.network, due: inv.due,
      id: inv.id, recipient: inv.recipient,
      amountStroops: parseStroops(inv.amount).toString(),
      assetCode: inv.assetCode, issuer: inv.issuer,
      memo: inv.memo, note: inv.note || "",
    });
  }
  if (inv.network === "mainnet") {
    return JSON.stringify({
      v: 2,
      network: "mainnet",
      id: inv.id,
      recipient: inv.recipient,
      amountStroops: parseStroops(inv.amount).toString(),
      assetCode: inv.assetCode,
      issuer: inv.issuer,
      memo: inv.memo,
      note: inv.note || "",
    });
  }
  return JSON.stringify({
    v: 1,
    id: inv.id,
    recipient: inv.recipient,
    amountStroops: parseStroops(inv.amount).toString(),
    assetCode: inv.assetCode,
    issuer: inv.issuer,
    memo: inv.memo,
    note: inv.note || "",
  });
}

async function hmacHex(payload, secret) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is not available in this browser.");
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    "raw", enc.encode(secret), "PBKDF2", false, ["deriveKey"],
  );
  const key = await subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode("quaymark-signed-invoice-v1"),
      iterations: 120_000, hash: "SHA-256" },
    baseKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await subtle.sign("HMAC", key, enc.encode(payload));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function requireSecret(secret) {
  if (typeof secret !== "string" || secret.length < 12) {
    throw new Error(
      "Use a signing secret of at least 12 characters (long and random is best).",
    );
  }
}

export async function signInvoice(invoice, secret) {
  requireSecret(secret);
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const { sig: _dropped, ...unsigned } = checked.invoice;
  const sig = await hmacHex(canonicalInvoicePayload(unsigned), secret);
  return { ...unsigned, sig };
}

export async function verifyInvoiceSignature(invoice, secret) {
  requireSecret(secret);
  const checked = validateInvoice(invoice);
  if (!checked.ok || !checked.invoice.sig) return false;
  const expected = await hmacHex(canonicalInvoicePayload(checked.invoice), secret);
  const actual = checked.invoice.sig;
  let diff = expected.length ^ actual.length;
  for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

// SEP-7 payment link a Stellar wallet can open with every field filled in.
export function buildSep7Link(invoice) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  const params = new URLSearchParams({
    destination: inv.recipient,
    amount: stroopsToString(parseStroops(inv.amount)),
    asset_code: inv.assetCode,
    asset_issuer: inv.issuer,
    memo: inv.memo,
    memo_type: "MEMO_TEXT",
    // Explicit network: a wallet set to the other network must refuse
    // or switch, never silently pay testnet funds against a mainnet
    // invoice (or real funds against a testnet one).
    network_passphrase: NETWORKS[inv.network].passphrase,
    msg: `Pay invoice ${inv.id}`,
  });
  return `web+stellar:pay?${params.toString()}`;
}

// ---- Ed25519 signing with a Stellar key (asymmetric) ----
// Stellar account keys ARE Ed25519 keys, so a creator can sign an invoice
// with their Stellar secret key (S...) and any payer can verify it against
// the creator's public G... address carried in the link — no shared secret,
// nothing for the payer to type, and the signature proves the invoice came
// from whoever controls that account, not merely "someone who knew a
// password". The secret key is used in-page only and never leaves the
// creator's browser; the UI says so and clears the field after signing.
//
// Implementation: pure BigInt twisted-Edwards arithmetic + WebCrypto
// SHA-512, so verification works in every browser (WebCrypto Ed25519 is
// still unevenly shipped). Cross-checked in tests against RFC 8032 vectors
// and @stellar/stellar-sdk. Verification rejects small-order public keys
// and R values and non-canonical S, closing the usual forgery classes.

const ED_P = (1n << 255n) - 19n;
const ED_L = (1n << 252n) + 27742317777372353535851937790883648493n;
const edMod = (a) => ((a % ED_P) + ED_P) % ED_P;
function edPow(base, exp) {
  let r = 1n, b = edMod(base), e = exp;
  while (e > 0n) { if (e & 1n) r = (r * b) % ED_P; b = (b * b) % ED_P; e >>= 1n; }
  return r;
}
const edInv = (a) => edPow(a, ED_P - 2n);
const ED_D = edMod(-121665n * edInv(121666n));
const ED_I = edPow(2n, (ED_P - 1n) / 4n);

function edXRecover(y) {
  const xx = edMod((y * y - 1n) * edInv(ED_D * y * y + 1n));
  let x = edPow(xx, (ED_P + 3n) / 8n);
  if (edMod(x * x - xx) !== 0n) x = edMod(x * ED_I);
  if (edMod(x * x - xx) !== 0n) return null;
  return x;
}
const ED_BY = edMod(4n * edInv(5n));
const ED_BX = (() => { const x = edXRecover(ED_BY); return x & 1n ? ED_P - x : x; })();
const ED_B = [ED_BX, ED_BY];

// Extended coordinates (X, Y, Z, T) with x = X/Z, y = Y/Z: point adds
// need no modular inversion, so verification stays fast on low-end
// phones (affine adds measured ~0.6s on desktop; extended is ~50x less).
const ED_D2 = edMod(2n * ED_D);
const toExtended = ([x, y]) => [x, y, 1n, edMod(x * y)];
const fromExtended = ([X, Y, Z]) => [edMod(X * edInv(Z)), edMod(Y * edInv(Z))];
function edAddExt([X1, Y1, Z1, T1], [X2, Y2, Z2, T2]) {
  const A = edMod((Y1 - X1) * (Y2 - X2));
  const B = edMod((Y1 + X1) * (Y2 + X2));
  const C = edMod(ED_D2 * T1 * T2);
  const D = edMod(2n * Z1 * Z2);
  const E = edMod(B - A), F = edMod(D - C), G = edMod(D + C), H = edMod(B + A);
  return [edMod(E * F), edMod(G * H), edMod(F * G), edMod(E * H)];
}
function edMul(point, scalar) {
  let result = [0n, 1n, 1n, 0n], addend = toExtended(point), e = scalar;
  while (e > 0n) {
    if (e & 1n) result = edAddExt(result, addend);
    addend = edAddExt(addend, addend);
    e >>= 1n;
  }
  return fromExtended(result);
}
function edAdd(p1, p2) { return fromExtended(edAddExt(toExtended(p1), toExtended(p2))); }
const leToBig = (bytes) => {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
};
const bigToLe = (n, len) => {
  const out = new Uint8Array(len);
  let v = n;
  for (let i = 0; i < len; i++) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
};
function edEncodePoint([x, y]) {
  const out = bigToLe(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}
function edDecodePoint(bytes) {
  if (bytes.length !== 32) return null;
  const sign = (bytes[31] & 0x80) !== 0;
  const masked = Uint8Array.from(bytes); masked[31] &= 0x7f;
  const y = leToBig(masked);
  if (y >= ED_P) return null; // non-canonical
  const x0 = edXRecover(y);
  if (x0 === null) return null;
  if (x0 === 0n && sign) return null; // RFC 8032: x=0 with sign bit is invalid
  const x = (x0 & 1n) === (sign ? 1n : 0n) ? x0 : ED_P - x0;
  return [x, y];
}
const edIsSmallOrder = (point) => {
  const [x, y] = edMul(point, 8n);
  return x === 0n && y === 1n;
};
async function sha512(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is not available in this browser.");
  return new Uint8Array(await subtle.digest("SHA-512", bytes));
}
const concatBytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
};

// Raw Ed25519 (RFC 8032). seed/publicKey/signature are Uint8Arrays
// (32/32/64 bytes). Exported for tests and reuse; invoice helpers below
// are the intended surface.
export async function ed25519PublicKey(seed) {
  if (seed.length !== 32) throw new Error("Ed25519 seed must be 32 bytes.");
  const h = await sha512(seed);
  const aBytes = Uint8Array.from(h.slice(0, 32));
  aBytes[0] &= 248; aBytes[31] &= 63; aBytes[31] |= 64;
  return edEncodePoint(edMul(ED_B, leToBig(aBytes)));
}
export async function ed25519Sign(seed, message) {
  if (seed.length !== 32) throw new Error("Ed25519 seed must be 32 bytes.");
  const h = await sha512(seed);
  const aBytes = Uint8Array.from(h.slice(0, 32));
  aBytes[0] &= 248; aBytes[31] &= 63; aBytes[31] |= 64;
  const a = leToBig(aBytes);
  const publicKey = edEncodePoint(edMul(ED_B, a));
  const r = leToBig(await sha512(concatBytes(h.slice(32), message))) % ED_L;
  const rEncoded = edEncodePoint(edMul(ED_B, r));
  const k = leToBig(await sha512(concatBytes(rEncoded, publicKey, message))) % ED_L;
  const s = (r + k * a) % ED_L;
  return concatBytes(rEncoded, bigToLe(s, 32));
}
export async function ed25519Verify(publicKey, message, signature) {
  try {
    if (publicKey.length !== 32 || signature.length !== 64) return false;
    const aPoint = edDecodePoint(publicKey);
    const rPoint = edDecodePoint(signature.slice(0, 32));
    if (!aPoint || !rPoint) return false;
    if (edIsSmallOrder(aPoint) || edIsSmallOrder(rPoint)) return false;
    const s = leToBig(signature.slice(32));
    if (s >= ED_L) return false;
    const k = leToBig(await sha512(
      concatBytes(signature.slice(0, 32), publicKey, message))) % ED_L;
    const left = edMul(ED_B, s);
    const right = edAdd(rPoint, edMul(aPoint, k));
    return left[0] === right[0] && left[1] === right[1];
  } catch {
    return false;
  }
}

// ---- StrKey encode/decode (account G... and secret S...) ----
function base32Encode(bytes) {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
function strKeyEncode(versionByte, payload32) {
  const body = concatBytes(Uint8Array.from([versionByte]), payload32);
  const crc = crc16([...body]);
  return base32Encode(concatBytes(body, Uint8Array.from([crc & 0xff, crc >> 8])));
}
function strKeyDecode(text, versionByte) {
  const t = String(text || "").trim();
  if (!/^[A-Z2-7]{56}$/.test(t)) return null;
  const decoded = base32Decode(t);
  if (!decoded || decoded.length !== 35 || decoded[0] !== versionByte) return null;
  const expected = crc16(decoded.slice(0, 33));
  if (expected !== (decoded[33] | (decoded[34] << 8))) return null;
  return Uint8Array.from(decoded.slice(1, 33));
}
// Public G... address for a Stellar secret key, or null if the secret is
// not a valid checksummed S... key. Never throws on hostile input.
export async function stellarSecretToPublic(secretKey) {
  const seed = strKeyDecode(secretKey, 0x90);
  if (!seed) return null;
  return strKeyEncode(0x30, await ed25519PublicKey(seed));
}

const b64urlEncode = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-")
    .replaceAll("/", "_").replaceAll("=", "");
const b64urlDecode = (text) => {
  const b64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

// v3 payload: always names the network and the signer, so a signature
// cannot be transplanted onto another network or another signer's link.
export function canonicalEdPayload(invoice) {
  // Validate everything except the signature pair itself: during signing
  // the invoice carries `signer` before `sigEd` exists, and the payload
  // must be computable then. A signer in a finished link still requires
  // a well-formed sigEd (validateInvoice enforces the pair everywhere
  // else, including decode and verify).
  const { signer: rawSigner, sigEd: _sig, ...rest } = invoice || {};
  const checked = validateInvoice(rest);
  if (!checked.ok) throw new Error(checked.error);
  const inv = { ...checked.invoice,
    signer: rawSigner ? String(rawSigner).trim() : "" };
  if (inv.signer && !isStellarAddress(inv.signer)) {
    throw new Error("This link carries a malformed signer address.");
  }
  if (inv.due) {
    return JSON.stringify({
      v: 4, network: inv.network, signer: inv.signer || "", due: inv.due,
      id: inv.id, recipient: inv.recipient,
      amountStroops: parseStroops(inv.amount).toString(),
      assetCode: inv.assetCode, issuer: inv.issuer,
      memo: inv.memo, note: inv.note || "",
    });
  }
  return JSON.stringify({
    v: 3, network: inv.network, signer: inv.signer || "",
    id: inv.id, recipient: inv.recipient,
    amountStroops: parseStroops(inv.amount).toString(),
    assetCode: inv.assetCode, issuer: inv.issuer,
    memo: inv.memo, note: inv.note || "",
  });
}

// Sign with a Stellar secret key. The key is used locally and never
// stored or sent; the returned invoice carries only signer + signature.
export async function signInvoiceEd25519(invoice, secretKey) {
  const seed = strKeyDecode(secretKey, 0x90);
  if (!seed) {
    throw new Error("That is not a valid Stellar secret key (S…, checksum check failed).");
  }
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const { sigEd: _dropped, signer: _old, ...rest } = checked.invoice;
  const signer = strKeyEncode(0x30, await ed25519PublicKey(seed));
  const unsigned = { ...rest, signer };
  const message = new TextEncoder().encode(canonicalEdPayload(unsigned));
  const signature = await ed25519Sign(seed, message);
  return { ...unsigned, sigEd: b64urlEncode(signature) };
}

// Verify with no secret at all: the signer's public address is in the
// link. True only if every signed field is exactly as the signer made it.
export async function verifyInvoiceEd25519(invoice) {
  const checked = validateInvoice(invoice);
  if (!checked.ok || !checked.invoice.sigEd) return false;
  const publicKey = strKeyDecode(checked.invoice.signer, 0x30);
  if (!publicKey) return false;
  let signature;
  try { signature = b64urlDecode(checked.invoice.sigEd); } catch { return false; }
  const message = new TextEncoder().encode(canonicalEdPayload(checked.invoice));
  return ed25519Verify(publicKey, message, signature);
}

// ---- Proof receipts ----
// A downloadable snapshot of one check: the invoice, the verdict, and the
// exact transactions counted/flagged, with Horizon + timestamp. A receipt
// is not self-authenticating — anyone can write JSON — but every counted
// hash can be re-checked on Horizon/explorer, and verifyProofReceipt
// re-derives the verdict from the listed payments so an edited total or
// status is caught offline. That is the honest claim, stated in the file.
export function buildProofReceipt(invoice, result) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const slim = (p) => ({
    operationId: p.operationId ?? null,
    hash: p.hash, from: p.from, to: p.to,
    amountStroops: p.amountStroops ??
      (parseStroops(p.amount)?.toString() ?? null),
    assetCode: p.assetCode,
    issuer: p.issuer, memo: p.memo, memoType: p.memoType,
    createdAt: p.createdAt, successful: p.successful === true, type: p.type,
  });
  return {
    kind: "quaymark-proof-receipt", v: 1,
    note: "Snapshot of a Quaymark check. Re-verify each counted hash on " +
      "Horizon or an explorer; totals/status can be re-derived offline " +
      "with verifyProofReceipt. This file alone does not prove payment.",
    invoice: checked.invoice,
    network: result.network, horizon: result.horizon,
    checkedAt: result.checkedAt, truncated: result.truncated === true,
    paymentsChecked: result.paymentsChecked,
    status: result.status, flags: result.flags,
    dueStroops: result.dueStroops, receivedStroops: result.receivedStroops,
    remainingStroops: result.remainingStroops,
    excessStroops: result.excessStroops,
    counted: result.counted.map(slim),
    wrongIssuer: result.wrongIssuer.map(slim),
    wrongAsset: result.wrongAsset.map(slim),
  };
}
export function verifyProofReceipt(receipt) {
  try {
    if (!receipt || receipt.kind !== "quaymark-proof-receipt" || receipt.v !== 1) {
      return { ok: false, error: "Not a Quaymark proof receipt." };
    }
    const payments = [...(receipt.counted || []), ...(receipt.wrongIssuer || []),
      ...(receipt.wrongAsset || [])];
    const derived = classifyInvoice(receipt.invoice, payments);
    const fields = ["status", "dueStroops", "receivedStroops",
      "remainingStroops", "excessStroops"];
    for (const f of fields) {
      if (String(derived[f]) !== String(receipt[f])) {
        return { ok: false, error: `Receipt ${f} does not match its listed payments.` };
      }
    }
    if (derived.counted.length !== (receipt.counted || []).length ||
        derived.wrongIssuer.length !== (receipt.wrongIssuer || []).length ||
        derived.wrongAsset.length !== (receipt.wrongAsset || []).length) {
      return { ok: false, error: "Receipt payment lists do not match their classification." };
    }
    if (JSON.stringify([...(receipt.flags || [])].sort()) !==
        JSON.stringify([...derived.flags].sort())) {
      return { ok: false, error: "Receipt flags do not match its listed payments." };
    }
    const inv = validateInvoice(receipt.invoice);
    if (!inv.ok || receipt.network !== inv.invoice.network) {
      return { ok: false, error: "Receipt network does not match its invoice." };
    }
    const opIds = payments.map((p) => p.operationId).filter((x) => x != null);
    if (new Set(opIds.map(String)).size !== opIds.length) {
      return { ok: false, error: "Receipt lists the same operation twice." };
    }
    return { ok: true, status: derived.status, flags: derived.flags };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ---- Selective disclosure + tamper demo ----
// A selective-disclosure bundle lets a creator show an accountant (say)
// "paid, 25 USDC, testnet" without handing over the memo, note or
// recipient. Every field of the invoice+verdict is committed separately
// as SHA-256(domain | field | random salt | canonical value). Disclosed
// fields reveal value+salt so anyone can recompute their commitment;
// hidden fields reveal the commitment only, and the random salt means a
// guessed value (a short memo, a round amount) cannot be tested against
// it. A root hash over all field commitments binds the set: removing,
// adding or swapping a field breaks the root.
//
// Honest limits, same as receipts: a bundle is self-consistent JSON.
// Anyone can mint one from scratch, so it proves nothing until its root
// (or the disclosed transaction hashes, re-checked on Horizon) is
// compared against something shared earlier through a trusted channel.
// It never proves payment by itself.

export const SELECTIVE_DISCLOSURE_FIELDS = Object.freeze([
  "id", "recipient", "amount", "assetCode", "issuer", "memo", "note",
  "network", "due", "status", "flags", "dueStroops", "receivedStroops",
  "remainingStroops", "excessStroops", "checkedAt", "paymentsChecked",
  "truncated",
]);
const SD_FIELD_SET = new Set(SELECTIVE_DISCLOSURE_FIELDS);
const SD_STATUSES = new Set(["paid", "part-paid", "overpaid", "wrong-issuer", "unpaid"]);
const SD_FLAGS = new Set(["wrong-issuer", "wrong-asset"]);
const SD_HEX64 = /^[0-9a-f]{64}$/;
const SD_SALT = /^[0-9a-f]{32}$/; // 16 random bytes, hex

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is not available in this browser.");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
const sdCanonical = (value) => JSON.stringify(value);
const sdCommitment = (field, salt, value) =>
  sha256Hex(`quaymark:selective-disclosure:v1\n${field}\n${salt}\n${sdCanonical(value)}`);
const sdRoot = (fields) => sha256Hex(
  "quaymark:selective-disclosure-root:v1\n" +
  SELECTIVE_DISCLOSURE_FIELDS.map((f) => `${f}:${fields[f].commitment}`).join("\n"));
function sdRandomSalt() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Field values for a bundle, normalised so absent optional fields still
// get a commitment (note/due commit to ""), meaning a hidden field does
// not even reveal whether it was set.
function selectiveDisclosureValues(invoice, result) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  if (!result || typeof result !== "object" || !SD_STATUSES.has(result.status)) {
    throw new Error("Selective disclosure needs a classifyInvoice/verifyInvoice result.");
  }
  for (const f of ["dueStroops", "receivedStroops", "remainingStroops", "excessStroops"]) {
    if (typeof result[f] !== "string" || !/^\d+$/.test(result[f])) {
      throw new Error(`Result ${f} must be an integer stroops string.`);
    }
  }
  const flags = [...(result.flags || [])];
  if (flags.some((f) => !SD_FLAGS.has(f)) || new Set(flags).size !== flags.length) {
    throw new Error("Result flags are not recognised Quaymark flags.");
  }
  if (result.network !== undefined && result.network !== inv.network) {
    throw new Error("Result network does not match the invoice network.");
  }
  return {
    id: inv.id, recipient: inv.recipient, amount: inv.amount,
    assetCode: inv.assetCode, issuer: inv.issuer, memo: inv.memo,
    note: inv.note || "", network: inv.network, due: inv.due || "",
    status: result.status, flags: flags.sort(),
    dueStroops: result.dueStroops, receivedStroops: result.receivedStroops,
    remainingStroops: result.remainingStroops,
    excessStroops: result.excessStroops,
    checkedAt: result.checkedAt || "",
    paymentsChecked: Number.isInteger(result.paymentsChecked)
      ? result.paymentsChecked : -1,
    truncated: result.truncated === true,
  };
}

// Build a bundle disclosing only `discloseFields`. Every other field is
// commitment-only: no value, no salt anywhere in the output.
export async function buildSelectiveDisclosure(invoice, result, discloseFields = []) {
  if (!Array.isArray(discloseFields)) {
    throw new Error("discloseFields must be an array of field names.");
  }
  const unknown = discloseFields.filter((f) => !SD_FIELD_SET.has(f));
  if (unknown.length) {
    throw new Error(`Unknown selective-disclosure field(s): ${unknown.join(", ")}`);
  }
  const disclose = new Set(discloseFields);
  const values = selectiveDisclosureValues(invoice, result);
  const fields = {};
  for (const field of SELECTIVE_DISCLOSURE_FIELDS) {
    const salt = sdRandomSalt();
    const commitment = await sdCommitment(field, salt, values[field]);
    fields[field] = disclose.has(field)
      ? { commitment, disclosed: true, value: values[field], salt }
      : { commitment, disclosed: false };
  }
  return {
    kind: "quaymark-selective-disclosure", v: 1,
    note: "Disclosed fields carry value+salt and recompute to their " +
      "commitment; hidden fields are commitment-only. This bundle alone " +
      "does not prove payment — compare its root with one shared earlier " +
      "and re-check transaction hashes on Horizon.",
    fields,
    root: await sdRoot(fields),
  };
}

// Verify a bundle offline: strict shape (unknown/missing fields, hidden
// fields smuggling a value or salt, and extra keys all reject), root
// recomputation, disclosed commitments, and consistency between any
// disclosed status/amount/stroops/flags. Returns the disclosed values.
export async function verifySelectiveDisclosure(bundle) {
  const fail = (error) => ({ ok: false, error, disclosed: {} });
  try {
    if (!bundle || typeof bundle !== "object" || Array.isArray(bundle) ||
        bundle.kind !== "quaymark-selective-disclosure" || bundle.v !== 1) {
      return fail("Not a Quaymark selective-disclosure bundle.");
    }
    if (Object.keys(bundle).some((k) => !["kind", "v", "note", "fields", "root"].includes(k))) {
      return fail("Bundle carries unknown top-level field(s).");
    }
    const fields = bundle.fields;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      return fail("Bundle has no fields.");
    }
    for (const name of Object.keys(fields)) {
      if (!SD_FIELD_SET.has(name)) return fail(`Unknown field "${name}" in bundle.`);
    }
    for (const name of SELECTIVE_DISCLOSURE_FIELDS) {
      if (!Object.hasOwn(fields, name)) return fail(`Bundle is missing field "${name}".`);
    }
    if (typeof bundle.root !== "string" || !SD_HEX64.test(bundle.root)) {
      return fail("Bundle root is malformed.");
    }
    const disclosed = {};
    for (const name of SELECTIVE_DISCLOSURE_FIELDS) {
      const entry = fields[name];
      if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
          typeof entry.commitment !== "string" || !SD_HEX64.test(entry.commitment) ||
          typeof entry.disclosed !== "boolean") {
        return fail(`Field "${name}" is malformed.`);
      }
      const keys = Object.keys(entry).sort().join(",");
      if (entry.disclosed) {
        if (keys !== "commitment,disclosed,salt,value" ||
            typeof entry.salt !== "string" || !SD_SALT.test(entry.salt)) {
          return fail(`Disclosed field "${name}" is malformed.`);
        }
        const expected = await sdCommitment(name, entry.salt, entry.value);
        if (expected !== entry.commitment) {
          return fail(`Disclosed field "${name}" does not match its commitment.`);
        }
        disclosed[name] = entry.value;
      } else if (keys !== "commitment,disclosed") {
        // A hidden field carrying a value/salt defeats the point and may
        // be a leak dressed as a bundle; refuse it outright.
        return fail(`Hidden field "${name}" must be commitment-only.`);
      }
    }
    if ((await sdRoot(fields)) !== bundle.root) {
      return fail("Bundle root does not match its field commitments.");
    }
    // Consistency among whatever was disclosed. Hidden fields are not
    // guessed at; disclosed ones must at least agree with each other.
    const d = disclosed;
    if (d.status !== undefined && !SD_STATUSES.has(d.status)) {
      return fail("Disclosed status is not a Quaymark status.");
    }
    if (d.flags !== undefined &&
        (!Array.isArray(d.flags) || d.flags.some((f) => !SD_FLAGS.has(f)) ||
         new Set(d.flags).size !== d.flags.length)) {
      return fail("Disclosed flags are not recognised Quaymark flags.");
    }
    if (d.network !== undefined && !Object.hasOwn(NETWORKS, d.network)) {
      return fail("Disclosed network is unknown.");
    }
    for (const f of ["recipient", "issuer"]) {
      if (d[f] !== undefined && !isStellarAddress(d[f])) {
        return fail(`Disclosed ${f} is not a valid Stellar address.`);
      }
    }
    if (d.assetCode !== undefined && !/^[A-Za-z0-9]{1,12}$/.test(d.assetCode)) {
      return fail("Disclosed assetCode is invalid.");
    }
    if (d.memo !== undefined &&
        (typeof d.memo !== "string" || !d.memo || utf8Length(d.memo) > 28)) {
      return fail("Disclosed memo is invalid.");
    }
    for (const f of ["dueStroops", "receivedStroops", "remainingStroops", "excessStroops"]) {
      if (d[f] !== undefined && (typeof d[f] !== "string" || !/^\d+$/.test(d[f]))) {
        return fail(`Disclosed ${f} is not an integer stroops string.`);
      }
    }
    if (d.amount !== undefined && parseStroops(d.amount) === null) {
      return fail("Disclosed amount is invalid.");
    }
    if (d.amount !== undefined && d.dueStroops !== undefined &&
        parseStroops(d.amount).toString() !== d.dueStroops) {
      return fail("Disclosed amount does not match disclosed dueStroops.");
    }
    if (d.dueStroops !== undefined && d.receivedStroops !== undefined) {
      const due = BigInt(d.dueStroops), received = BigInt(d.receivedStroops);
      if (d.remainingStroops !== undefined &&
          BigInt(d.remainingStroops) !== (received < due ? due - received : 0n)) {
        return fail("Disclosed remainingStroops is inconsistent with due/received.");
      }
      if (d.excessStroops !== undefined &&
          BigInt(d.excessStroops) !== (received > due ? received - due : 0n)) {
        return fail("Disclosed excessStroops is inconsistent with due/received.");
      }
      if (d.status !== undefined) {
        // wrong-issuer is the one status totals alone cannot decide
        // (it needs the flagged payments), so it is only checked for
        // the zero-received case it requires.
        const derived = received === 0n ? "unpaid"
          : received < due ? "part-paid"
          : received > due ? "overpaid" : "paid";
        const consistent = d.status === derived ||
          (d.status === "wrong-issuer" && received === 0n);
        if (!consistent) {
          return fail(
            `Disclosed status "${d.status}" is inconsistent with due/received stroops.`);
        }
      }
    }
    return { ok: true, disclosed, root: bundle.root };
  } catch (err) {
    return fail(err.message);
  }
}

// Tamper demo: take a (settled) proof receipt, mutate one thing at a
// time, and re-derive the verdict offline with verifyProofReceipt. The
// original passes; every mutation must be rejected. This shows what
// offline re-derivation catches — edited totals/status/recipient/flags —
// and, by omission, what it cannot: a wholly fabricated receipt with
// fabricated hashes is internally consistent, which is why counted
// hashes must be re-checked on Horizon.
export function tamperDemoCases(receipt) {
  const clone = () => JSON.parse(JSON.stringify(receipt));
  const cases = [{
    id: "original", label: "Original receipt, untouched",
    description: "Verdict re-derived from the listed payments.",
    receipt: clone(),
  }];
  const add = (id, label, description, mutate) => {
    const mutated = clone();
    mutate(mutated);
    cases.push({ id, label, description, receipt: mutated });
  };
  add("amount", "Invoice amount raised by 1 unit",
    "dueStroops no longer matches the invoice amount.",
    (r) => {
      r.invoice.amount = stroopsToString(
        parseStroops(r.invoice.amount) + STROOPS_PER_UNIT);
    });
  add("status", "Status flipped",
    "Claimed status no longer matches the listed payments.",
    (r) => { r.status = r.status === "paid" ? "unpaid" : "paid"; });
  add("recipient", "Recipient swapped for another address",
    "Listed payments no longer land at the invoice recipient.",
    (r) => {
      const alt = [NETWORKS[r.invoice.network]?.usdcIssuer,
        TESTNET_USDC_ISSUER, MAINNET_USDC_ISSUER, DEMO_USDC_ISSUER]
        .find((a) => a && a !== r.invoice.recipient);
      r.invoice.recipient = alt;
    });
  add("flags", "Warning flag added/removed",
    "Flags no longer match the flagged payment lists.",
    (r) => {
      r.flags = (r.flags || []).includes("wrong-issuer")
        ? r.flags.filter((f) => f !== "wrong-issuer")
        : [...(r.flags || []), "wrong-issuer"];
    });
  add("received-total", "Received total inflated by 1 stroop",
    "receivedStroops no longer matches the counted payments.",
    (r) => { r.receivedStroops = (BigInt(r.receivedStroops) + 1n).toString(); });
  if (Array.isArray(receipt?.counted) && receipt.counted.length) {
    add("counted-payment", "Counted payment amount edited by 1 stroop",
      "Re-derived totals/status no longer match the receipt header.",
      (r) => {
        r.counted[0].amountStroops =
          (BigInt(r.counted[0].amountStroops) + 1n).toString();
      });
  }
  return cases.map((c) => {
    const verdict = verifyProofReceipt(c.receipt);
    return { ...c, verdict, rejected: !verdict.ok };
  });
}

export function runTamperDemo(receipt) {
  const cases = tamperDemoCases(receipt);
  return {
    cases,
    originalOk: cases[0].verdict.ok === true,
    allTampersRejected: cases.slice(1).every((c) => c.rejected),
  };
}

// ---- Recipient readiness (mainnet-readiness preflight) ----
// The most common real-world failure is invisible until payment time:
// the recipient account does not exist on that network yet, or has no
// trustline for the invoice asset/issuer, so the payer's payment simply
// fails in their wallet. This reads the recipient account from Horizon
// (read-only) and says plainly whether it can receive this invoice.
export function assessRecipientReadiness(account, invoice) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  if (account === null) {
    return { state: "account-not-found", ready: false,
      message: `Recipient account does not exist on ${inv.network} yet. ` +
        "It must be funded with XLM on that network before it can receive." };
  }
  if (!account || account.account_id !== inv.recipient ||
      !Array.isArray(account.balances)) {
    return { state: "unknown", ready: false,
      message: "Horizon returned an account record that could not be read." };
  }
  const line = account.balances.find((b) =>
    b.asset_code === inv.assetCode && b.asset_issuer === inv.issuer);
  if (!line) {
    return { state: "no-trustline", ready: false,
      message: `Recipient has no ${inv.assetCode} trustline for this issuer ` +
        `on ${inv.network}. Their wallet must add one before this invoice ` +
        "can be paid — a payment sent now would fail." };
  }
  if (line.is_authorized === false) {
    return { state: "trustline-unauthorized", ready: false,
      message: "Recipient trustline exists but is not authorized by the issuer." };
  }
  const balance = parseStroops(line.balance) ?? 0n;
  const limit = parseStroops(line.limit);
  const due = parseStroops(inv.amount);
  if (limit !== null && limit - balance < due) {
    return { state: "trustline-limit", ready: false,
      message: `Recipient trustline limit leaves room for ` +
        `${formatStroops(limit > balance ? limit - balance : 0n)} ${inv.assetCode}, ` +
        `less than this invoice. The limit must be raised first.` };
  }
  return { state: "ready", ready: true,
    balance: stroopsToString(balance),
    message: `Recipient can receive ${inv.assetCode} from this issuer on ${inv.network} ` +
      `(trustline present, current balance ${formatStroops(balance)} ${inv.assetCode}).` };
}

export async function fetchRecipientReadiness(invoice, opts = {}) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  const horizon = opts.horizon || NETWORKS[inv.network].horizon;
  const url = `${horizon.replace(/\/+$/, "")}/accounts/${inv.recipient}`;
  const res = await fetchHorizonPage(url, {
    fetchImpl: opts.fetchImpl || fetch,
    timeoutMs: Math.max(1000, Math.min(30_000, opts.timeoutMs || 10_000)),
    retries: Math.max(0, Math.min(4, Math.floor(opts.retries ?? 2) || 0)),
    sleepImpl: opts.sleepImpl || ((ms) => new Promise((r) => setTimeout(r, ms))),
  });
  if (res.status === 404) return assessRecipientReadiness(null, inv);
  if (!res.ok) throw new Error(`Horizon returned ${res.status}`);
  return assessRecipientReadiness(await res.json(), inv);
}

// ---- Share message ----
// Plain text a creator can paste into WhatsApp/email. It names the
// network and the memo requirement up front, so a payer is never
// surprised, and never claims more than the link proves.
export function buildShareMessage(invoice, url) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const inv = checked.invoice;
  const lines = [
    `Invoice ${inv.id}: ${formatStroops(parseStroops(inv.amount))} ${inv.assetCode}` +
      (inv.note ? ` — ${inv.note}` : ""),
    inv.network === "mainnet"
      ? "Network: Stellar mainnet (real funds)."
      : "Network: Stellar testnet (test funds, no value).",
    ...(inv.due ? [`Due: ${inv.due}.`] : []),
    `Pay with the exact text memo "${inv.memo}" — the link checks Horizon ` +
      "and stamps itself paid, part-paid or overpaid:",
    String(url),
    inv.sigEd
      ? "The link is signed by my Stellar account; the page verifies it automatically."
      : inv.sig
        ? "The link is signed; I will share the verification secret separately."
        : "Please check the recipient address on the page matches what you expect before paying.",
  ];
  return lines.join("\n");
}

// ---- Privacy-safe local usage counters ----
// Counts only, in this browser only: no addresses, memos, amounts,
// links or timestamps finer than a day ever enter this state, and
// nothing is sent anywhere. recordLocalEvent whitelists event names,
// statuses and networks, so hostile or buggy callers cannot smuggle
// personal data into the counters.
const LOCAL_EVENTS = new Set(["invoice-created", "proof-checked", "receipt-downloaded"]);
const LOCAL_STATUSES = new Set(["paid", "part-paid", "overpaid", "wrong-issuer", "unpaid"]);
export function emptyLocalStats() {
  return { v: 1, events: {}, statuses: {}, networks: {}, lastDay: null };
}
export function recordLocalEvent(state, event, { status, network, day } = {}) {
  const next = state && state.v === 1
    ? JSON.parse(JSON.stringify(state)) : emptyLocalStats();
  if (!LOCAL_EVENTS.has(event)) return next;
  const bump = (bag, key) => { bag[key] = Math.min(1_000_000, (bag[key] || 0) + 1); };
  bump(next.events, event);
  if (LOCAL_STATUSES.has(status)) bump(next.statuses, status);
  if (network === "testnet" || network === "mainnet") bump(next.networks, network);
  if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) next.lastDay = day;
  // Rebuild from whitelisted keys only: anything else in a stored or
  // tampered state is dropped, never carried forward.
  const clean = emptyLocalStats();
  for (const k of LOCAL_EVENTS) if (next.events[k]) clean.events[k] = next.events[k];
  for (const k of LOCAL_STATUSES) if (next.statuses[k]) clean.statuses[k] = next.statuses[k];
  for (const k of ["testnet", "mainnet"]) if (next.networks[k]) clean.networks[k] = next.networks[k];
  clean.lastDay = next.lastDay;
  return clean;
}
