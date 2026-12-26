import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyInvoice,
  encodeInvoice,
  decodeInvoice,
  isStellarAddress,
  TESTNET_USDC_ISSUER,
} from "../verify.mjs";

const RECIPIENT = "G" + "A".repeat(55);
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
  from: "G" + "B".repeat(55),
  to: RECIPIENT,
  amount: 25,
  assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER,
  memo: "QM-TEST-001",
  successful: true,
  ...over,
});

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
  const r = classifyInvoice(invoice, [pay({ issuer: "G" + "C".repeat(55) })]);
  assert.equal(r.status, "wrong-issuer");
  assert.equal(r.received, 0);
  assert.equal(r.wrongIssuer.length, 1);
});

test("wrong asset is flagged, not counted", () => {
  const r = classifyInvoice(invoice, [
    pay({ assetCode: "XLM", issuer: null }),
  ]);
  assert.equal(r.status, "unpaid");
  assert.ok(r.flags.includes("wrong-asset"));
});

test("wrong memo or recipient is ignored", () => {
  assert.equal(
    classifyInvoice(invoice, [pay({ memo: "OTHER" })]).status,
    "unpaid",
  );
  assert.equal(
    classifyInvoice(invoice, [pay({ to: "G" + "D".repeat(55) })]).status,
    "unpaid",
  );
});

test("failed transactions are ignored", () => {
  assert.equal(
    classifyInvoice(invoice, [pay({ successful: false })]).status,
    "unpaid",
  );
});

test("invoice link round-trips", () => {
  assert.deepEqual(decodeInvoice(encodeInvoice(invoice)), invoice);
});

test("address shape check", () => {
  assert.ok(isStellarAddress(TESTNET_USDC_ISSUER));
  assert.ok(!isStellarAddress("not-an-address"));
});
