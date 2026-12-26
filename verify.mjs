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
  const memo = String(raw.memo ?? "");
  if (!memo || utf8Length(memo) > 28) {
    return fail("The memo reference must be 1–28 bytes (Stellar text-memo limit).");
  }
  const id = String(raw.id || memo).slice(0, 64);
  const note = String(raw.note || "").slice(0, 140);
  return {
    ok: true,
    invoice: {
      id,
      recipient,
      amount: Number(stroopsToString(dueStroops)),
      assetCode,
      issuer,
      memo,
      ...(note ? { note } : {}),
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

  const relevant = payments.filter(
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

  return {
    status,
    flags,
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

export async function fetchPaymentsForAccount(
  accountId,
  { horizon = HORIZON_TESTNET, limit = 100, fetchImpl = fetch } = {},
) {
  if (!isStellarAddress(accountId)) throw new Error("Invalid Stellar address.");
  const url =
    `${horizon}/accounts/${accountId}/payments` +
    `?limit=${limit}&order=desc&join=transactions`;
  const res = await fetchImpl(url);
  if (res.status === 404) return []; // account not funded yet: nothing received
  if (!res.ok) throw new Error(`Horizon returned ${res.status}`);
  const body = await res.json();
  return (body._embedded?.records || [])
    .filter((r) => PAYMENT_TYPES.has(r.type))
    .map(normalisePayment);
}

export async function verifyInvoice(invoice, opts = {}) {
  const checked = validateInvoice(invoice);
  if (!checked.ok) throw new Error(checked.error);
  const payments = await fetchPaymentsForAccount(checked.invoice.recipient, opts);
  return {
    ...classifyInvoice(checked.invoice, payments),
    checkedAt: new Date().toISOString(),
  };
}

// ---- Invoice links ----
// The invoice lives in the link hash. Links are unsigned: anyone holding
// one could edit the amount or recipient and re-share it, so a link is
// only as trustworthy as whoever sent it. The proof page says so, and
// always shows the exact recipient, issuer and memo it checked.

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
    msg: `Pay invoice ${inv.id}`,
  });
  return `web+stellar:pay?${params.toString()}`;
}
