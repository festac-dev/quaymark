// Quaymark verification core. Pure functions, shared by the web app and tests.
//
// An invoice is { id, recipient, amount, assetCode, issuer, memo }.
// A payment record is the normalised shape produced from Horizon:
// { hash, from, to, amount, assetCode, issuer, memo, createdAt, successful }

export const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const MAINNET_USDC_ISSUER =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";

const EPS = 1e-7;

export function normalisePayment(record) {
  // Horizon payment operation with join=transactions.
  const tx = record.transaction || {};
  return {
    hash: record.transaction_hash,
    from: record.from,
    to: record.to,
    amount: Number(record.amount),
    assetCode: record.asset_type === "native" ? "XLM" : record.asset_code,
    issuer: record.asset_type === "native" ? null : record.asset_issuer,
    memo: tx.memo ?? record.transaction_memo ?? null,
    memoType: tx.memo_type ?? null,
    createdAt: record.created_at,
    successful: tx.successful !== false,
    type: record.type,
  };
}

export function classifyInvoice(invoice, payments) {
  const due = Number(invoice.amount);
  const relevant = payments.filter(
    (p) =>
      p.successful &&
      p.to === invoice.recipient &&
      String(p.memo ?? "") === String(invoice.memo),
  );

  const counted = relevant.filter(
    (p) => p.assetCode === invoice.assetCode && p.issuer === invoice.issuer,
  );
  const wrongIssuer = relevant.filter(
    (p) => p.assetCode === invoice.assetCode && p.issuer !== invoice.issuer,
  );
  const wrongAsset = relevant.filter((p) => p.assetCode !== invoice.assetCode);

  const received = counted.reduce((sum, p) => sum + p.amount, 0);
  const flags = [];
  if (wrongIssuer.length) flags.push("wrong-issuer");
  if (wrongAsset.length) flags.push("wrong-asset");

  let status;
  if (received <= EPS) status = wrongIssuer.length ? "wrong-issuer" : "unpaid";
  else if (received < due - EPS) status = "part-paid";
  else if (received > due + EPS) status = "overpaid";
  else status = "paid";

  return {
    status,
    flags,
    due,
    received: round7(received),
    remaining: round7(Math.max(0, due - received)),
    excess: round7(Math.max(0, received - due)),
    counted,
    wrongIssuer,
    wrongAsset,
  };
}

function round7(n) {
  return Math.round(n * 1e7) / 1e7;
}

export async function fetchPaymentsForAccount(
  accountId,
  { horizon = HORIZON_TESTNET, limit = 100, fetchImpl = fetch } = {},
) {
  const url =
    `${horizon}/accounts/${accountId}/payments` +
    `?limit=${limit}&order=desc&join=transactions`;
  const res = await fetchImpl(url);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Horizon returned ${res.status}`);
  const body = await res.json();
  return (body._embedded?.records || [])
    .filter((r) => r.type === "payment")
    .map(normalisePayment);
}

export async function verifyInvoice(invoice, opts = {}) {
  const payments = await fetchPaymentsForAccount(invoice.recipient, opts);
  return { ...classifyInvoice(invoice, payments), checkedAt: new Date().toISOString() };
}

export function encodeInvoice(invoice) {
  const json = JSON.stringify(invoice);
  return btoa(unescape(encodeURIComponent(json)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function decodeInvoice(encoded) {
  const b64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  return JSON.parse(decodeURIComponent(escape(atob(padded))));
}

export function isStellarAddress(value) {
  return /^G[A-Z2-7]{55}$/.test(String(value || "").trim());
}
