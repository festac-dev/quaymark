import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyInvoice,
  encodeInvoice,
  decodeInvoice,
  isStellarAddress,
  validateInvoice,
  normalisePayment,
  fetchPaymentsForAccount,
  parseStroops,
  stroopsToString,
  issuerLabel,
  buildSep7Link,
  TESTNET_USDC_ISSUER,
  MAINNET_USDC_ISSUER,
  DEMO_USDC_ISSUER,
} from "../verify.mjs";

// Real checksummed addresses (demo recipient / payer from demo.json).
const RECIPIENT = "GDXBOASSXQA2EPCDPPQE4X2PEYXS43QTDUDMAFWLO5YFX22Z2SCI3IZO";
const PAYER = "GDYAZF5PJMFJYOTTGCLZPX3OZZQ6JXB75U4ASM5KZTLT4E2XH2REEX62";
const LOOKALIKE = "GCTTZVA5CRHQWOTJHHRWN4QKZRIXIVM3EX63L2WQPEL4BX56YODYGRNX";
const invoice = {
  id: "QM-TEST-001",
  recipient: RECIPIENT,
  amount: 25,
  assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER,
  memo: "QM-TEST-001",
};
const pay = (over = {}) => ({
  hash: "abc",
  from: PAYER,
  to: RECIPIENT,
  amount: 25,
  assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER,
  memo: "QM-TEST-001",
  memoType: "text",
  successful: true,
  ...over,
});

// ---- Original behaviour ----
test("exact payment is paid", () => {
  const r = classifyInvoice(invoice, [pay()]);
  assert.equal(r.status, "paid");
  assert.equal(r.received, 25);
  assert.equal(r.remaining, 0);
});
test("no payment is unpaid", () => {
  assert.equal(classifyInvoice(invoice, []).status, "unpaid");
});
test("part payment", () => {
  const r = classifyInvoice(invoice, [pay({ amount: 10 })]);
  assert.equal(r.status, "part-paid");
  assert.equal(r.remaining, 15);
});
test("two part payments can settle", () => {
  const r = classifyInvoice(invoice, [pay({ amount: 10 }), pay({ amount: 15 })]);
  assert.equal(r.status, "paid");
});
test("overpayment", () => {
  const r = classifyInvoice(invoice, [pay({ amount: 30 })]);
  assert.equal(r.status, "overpaid");
  assert.equal(r.excess, 5);
});
test("look-alike USDC from wrong issuer never counts", () => {
  const r = classifyInvoice(invoice, [pay({ issuer: LOOKALIKE })]);
  assert.equal(r.status, "wrong-issuer");
  assert.equal(r.received, 0);
  assert.equal(r.wrongIssuer.length, 1);
});
test("wrong asset is flagged, not counted", () => {
  const r = classifyInvoice(invoice, [pay({ assetCode: "XLM", issuer: null })]);
  assert.equal(r.status, "unpaid");
  assert.ok(r.flags.includes("wrong-asset"));
});
test("wrong memo or recipient is ignored", () => {
  assert.equal(classifyInvoice(invoice, [pay({ memo: "OTHER" })]).status, "unpaid");
  assert.equal(classifyInvoice(invoice, [pay({ to: PAYER })]).status, "unpaid");
});
test("failed transactions are ignored", () => {
  assert.equal(classifyInvoice(invoice, [pay({ successful: false })]).status, "unpaid");
});
test("invoice link round-trips", () => {
  assert.deepEqual(decodeInvoice(encodeInvoice(invoice)), invoice);
});
test("paid plus wrong-issuer keeps paid status and flag", () => {
  const r = classifyInvoice(invoice, [pay(), pay({ issuer: LOOKALIKE, amount: 25 })]);
  assert.equal(r.status, "paid");
  assert.ok(r.flags.includes("wrong-issuer"));
  assert.equal(r.received, 25);
});

// ---- Memo type (audit #1) ----
test("memo-ID and hash memos never count, even with matching string", () => {
  for (const memoType of ["id", "hash", "return", null, undefined]) {
    assert.equal(
      classifyInvoice(invoice, [pay({ memoType })]).status,
      "unpaid",
      `memoType=${memoType}`,
    );
  }
});

// ---- Exact stroops (audit #2) ----
test("one stroop short is part-paid, one over is overpaid", () => {
  const short = classifyInvoice(invoice, [pay({ amount: "24.9999999" })]);
  assert.equal(short.status, "part-paid");
  assert.equal(short.remainingStroops, "1");
  const over = classifyInvoice(invoice, [pay({ amount: "25.0000001" })]);
  assert.equal(over.status, "overpaid");
  assert.equal(over.excessStroops, "1");
  const tiny = classifyInvoice({ ...invoice, amount: 0.0000001 }, [
    pay({ amount: "0.0000001" }),
  ]);
  assert.equal(tiny.status, "paid");
});
test("large amounts stay exact", () => {
  const big = { ...invoice, amount: "123456789.1234567" };
  const r = classifyInvoice(big, [pay({ amount: "123456789.1234566" })]);
  assert.equal(r.status, "part-paid");
  assert.equal(r.remainingStroops, "1");
});
test("parseStroops rejects junk and >7 decimals", () => {
  assert.equal(parseStroops("1.00000001"), null);
  assert.equal(parseStroops("-5"), null);
  assert.equal(parseStroops("1e3"), null);
  assert.equal(parseStroops(NaN), null);
  assert.equal(parseStroops("25.5"), 255000000n);
  assert.equal(stroopsToString(255000000n), "25.5");
  assert.equal(stroopsToString(1n), "0.0000001");
});

// ---- Address checksum (audit #3) ----
test("address checksum: real addresses pass, one-char corruption fails", () => {
  for (const a of [TESTNET_USDC_ISSUER, MAINNET_USDC_ISSUER, DEMO_USDC_ISSUER, RECIPIENT, PAYER]) {
    assert.ok(isStellarAddress(a), a);
  }
  const corrupted = RECIPIENT.slice(0, 10) + (RECIPIENT[10] === "A" ? "B" : "A") + RECIPIENT.slice(11);
  assert.ok(!isStellarAddress(corrupted));
  assert.ok(!isStellarAddress("G" + "A".repeat(55))); // shape ok, checksum bad
  assert.ok(!isStellarAddress("not-an-address"));
  assert.ok(!isStellarAddress(""));
});

// ---- Invoice validation (audit #4) ----
test("invalid invoices are rejected on validate and decode", () => {
  const bad = [
    { ...invoice, amount: -5 },
    { ...invoice, amount: 0 },
    { ...invoice, amount: NaN },
    { ...invoice, amount: "1.00000001" },
    { ...invoice, recipient: "G" + "A".repeat(55) },
    { ...invoice, issuer: "nope" },
    { ...invoice, assetCode: "" },
    { ...invoice, assetCode: "US DC!" },
    { ...invoice, memo: "" },
    { ...invoice, memo: "x".repeat(29) },
    { ...invoice, memo: "é".repeat(15) }, // 30 UTF-8 bytes > 28
    null,
    "invoice",
  ];
  for (const b of bad) assert.equal(validateInvoice(b).ok, false, JSON.stringify(b));
  // Crafted link carrying a negative amount must throw, not render.
  const crafted = Buffer.from(JSON.stringify({ ...invoice, amount: -5 }))
    .toString("base64url");
  assert.throws(() => decodeInvoice(crafted));
  assert.throws(() => decodeInvoice("!!!not-base64!!!"));
});
test("non-USDC asset code is kept, not relabelled", () => {
  const eurc = { ...invoice, assetCode: "EURC" };
  const round = decodeInvoice(encodeInvoice(eurc));
  assert.equal(round.assetCode, "EURC");
  const r = classifyInvoice(eurc, [pay({ assetCode: "EURC" })]);
  assert.equal(r.status, "paid");
  assert.equal(classifyInvoice(eurc, [pay()]).status, "unpaid"); // USDC != EURC
});
test("unicode note round-trips", () => {
  const inv = { ...invoice, note: "Design — première étape 🎨" };
  assert.deepEqual(decodeInvoice(encodeInvoice(inv)), inv);
});

// ---- Issuer labels (audit #5) ----
test("issuer labels separate canonical, demo and custom", () => {
  assert.match(issuerLabel(TESTNET_USDC_ISSUER), /canonical testnet/);
  assert.match(issuerLabel(MAINNET_USDC_ISSUER), /canonical mainnet/);
  assert.match(issuerLabel(DEMO_USDC_ISSUER), /stand-in demo/);
  assert.match(issuerLabel(LOOKALIKE), /custom issuer/);
});

// ---- normalisePayment (audit #7, #8) ----
const horizonRecord = (over = {}) => ({
  type: "payment",
  transaction_hash: "deadbeef",
  from: PAYER,
  to: RECIPIENT,
  amount: "25.0000000",
  asset_type: "credit_alphanum4",
  asset_code: "USDC",
  asset_issuer: TESTNET_USDC_ISSUER,
  created_at: "2026-12-26T15:41:49Z",
  transaction: { memo: "QM-TEST-001", memo_type: "text", successful: true },
  ...over,
});
test("normalisePayment: credit asset, memo type, stroops", () => {
  const p = normalisePayment(horizonRecord());
  assert.equal(p.assetCode, "USDC");
  assert.equal(p.amountStroops, "250000000");
  assert.equal(p.memoType, "text");
  assert.equal(p.successful, true);
});
test("normalisePayment: native XLM has null issuer", () => {
  const p = normalisePayment(
    horizonRecord({ asset_type: "native", asset_code: undefined, asset_issuer: undefined }),
  );
  assert.equal(p.assetCode, "XLM");
  assert.equal(p.issuer, null);
});
test("normalisePayment: missing/failed transaction is not successful", () => {
  assert.equal(normalisePayment(horizonRecord({ transaction: undefined })).successful, false);
  assert.equal(
    normalisePayment(horizonRecord({ transaction: { successful: false } })).successful,
    false,
  );
});
test("normalisePayment: path payments use destination amount/asset", () => {
  const strictSend = normalisePayment(
    horizonRecord({
      type: "path_payment_strict_send",
      amount: "99.0000000",
      asset_code: "XLM",
      destination_amount: "25.0000000",
      destination_asset_type: "credit_alphanum4",
      destination_asset_code: "USDC",
      destination_asset_issuer: TESTNET_USDC_ISSUER,
    }),
  );
  assert.equal(strictSend.amount, 25);
  assert.equal(strictSend.assetCode, "USDC");
  assert.equal(classifyInvoice(invoice, [strictSend]).status, "paid");
  const strictReceive = normalisePayment(
    horizonRecord({ type: "path_payment_strict_receive" }),
  );
  assert.equal(classifyInvoice(invoice, [strictReceive]).status, "paid");
});

// ---- fetchPaymentsForAccount ----
test("fetchPayments: filters types, joins transactions, handles 404/errors", async () => {
  let seenUrl = "";
  const fakeFetch = async (url) => {
    seenUrl = url;
    return {
      status: 200,
      ok: true,
      json: async () => ({
        _embedded: {
          records: [
            horizonRecord(),
            horizonRecord({ type: "create_account" }),
            horizonRecord({ type: "path_payment_strict_receive" }),
          ],
        },
      }),
    };
  };
  const payments = await fetchPaymentsForAccount(RECIPIENT, { fetchImpl: fakeFetch });
  assert.equal(payments.length, 2);
  assert.match(seenUrl, /join=transactions/);
  assert.match(seenUrl, new RegExp(RECIPIENT));

  const notFound = async () => ({ status: 404, ok: false });
  assert.deepEqual(await fetchPaymentsForAccount(RECIPIENT, { fetchImpl: notFound }), []);

  const boom = async () => ({ status: 500, ok: false });
  await assert.rejects(() => fetchPaymentsForAccount(RECIPIENT, { fetchImpl: boom }), /500/);
  await assert.rejects(
    () => fetchPaymentsForAccount("G" + "A".repeat(55), { fetchImpl: fakeFetch }),
    /Invalid Stellar address/,
  );
});

// ---- SEP-7 ----
test("SEP-7 link carries destination, amount, asset, issuer, memo", () => {
  const link = buildSep7Link(invoice);
  assert.ok(link.startsWith("web+stellar:pay?"));
  const params = new URLSearchParams(link.split("?")[1]);
  assert.equal(params.get("destination"), RECIPIENT);
  assert.equal(params.get("amount"), "25");
  assert.equal(params.get("asset_code"), "USDC");
  assert.equal(params.get("asset_issuer"), TESTNET_USDC_ISSUER);
  assert.equal(params.get("memo"), "QM-TEST-001");
  assert.equal(params.get("memo_type"), "MEMO_TEXT");
});
