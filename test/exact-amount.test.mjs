import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyInvoice, encodeInvoice, decodeInvoice, validateInvoice,
  buildSep7Link, parseStroops, TESTNET_USDC_ISSUER } from "../verify.mjs";
// Regression (2026-12-27 audit): amounts above ~9e8 units lost stroop
// precision via Number(amount) in validateInvoice — an exact payment of
// 123456789012.3456789 classified 'overpaid', 9007199254.740993 'part-paid'.
const RECIPIENT = "GDXBOASSXQA2EPCDPPQE4X2PEYXS43QTDUDMAFWLO5YFX22Z2SCI3IZO";
const base = { id: "QM-BIG", recipient: RECIPIENT, assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER, memo: "QM-BIG", network: "testnet" };
for (const amt of ["9007199254.740993", "123456789012.3456789",
                   "922337203685.4775807", "100000000000.0000001", "25"]) {
  test(`exact huge amount ${amt} stays exact end-to-end`, () => {
    const inv = { ...base, amount: amt };
    assert.equal(validateInvoice(inv).invoice.amount, amt);
    assert.equal(decodeInvoice(encodeInvoice(inv)).amount, amt);
    const pay = { hash: "h", to: RECIPIENT, memo: "QM-BIG", memoType: "text",
      successful: true, assetCode: "USDC", issuer: TESTNET_USDC_ISSUER,
      amountStroops: parseStroops(amt).toString() };
    const r = classifyInvoice(inv, [pay]);
    assert.equal(r.status, "paid");
    assert.equal(r.dueStroops, parseStroops(amt).toString());
    assert.equal(new URLSearchParams(buildSep7Link(inv).split("?")[1]).get("amount"), amt);
  });
}
