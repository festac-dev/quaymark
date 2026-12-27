import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessRecipientReadiness, fetchRecipientReadiness, buildShareMessage,
  recordLocalEvent, emptyLocalStats, formatStroops, parseStroops,
  validateInvoice, encodeInvoice, decodeInvoice, signInvoice,
  verifyInvoiceSignature, signInvoiceEd25519, verifyInvoiceEd25519,
  classifyInvoice, buildProofReceipt, verifyProofReceipt,
  MAINNET_USDC_ISSUER, TESTNET_USDC_ISSUER,
} from "../verify.mjs";
import { Keypair } from "@stellar/stellar-sdk";

const RECIPIENT = "GDXBOASSXQA2EPCDPPQE4X2PEYXS43QTDUDMAFWLO5YFX22Z2SCI3IZO";
const inv = { id: "INV-1", recipient: RECIPIENT, amount: "25", assetCode: "USDC",
  issuer: MAINNET_USDC_ISSUER, memo: "INV-1", network: "mainnet" };
const acct = (balances) => ({ account_id: RECIPIENT, balances });
const line = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC",
  asset_issuer: MAINNET_USDC_ISSUER, balance: "10.0000000",
  limit: "1000.0000000", is_authorized: true, ...over });

test("readiness: ready only with matching authorized trustline + headroom", () => {
  assert.equal(assessRecipientReadiness(acct([line()]), inv).state, "ready");
  assert.equal(assessRecipientReadiness(null, inv).state, "account-not-found");
  assert.equal(assessRecipientReadiness(acct([]), inv).state, "no-trustline");
  // Look-alike issuer trustline does not make the real invoice payable.
  assert.equal(assessRecipientReadiness(
    acct([line({ asset_issuer: TESTNET_USDC_ISSUER })]), inv).state, "no-trustline");
  assert.equal(assessRecipientReadiness(
    acct([line({ is_authorized: false })]), inv).state, "trustline-unauthorized");
  assert.equal(assessRecipientReadiness(
    acct([line({ balance: "990", limit: "1000" })]), inv).state, "trustline-limit");
  assert.equal(assessRecipientReadiness({ account_id: "GOTHER" }, inv).state, "unknown");
});

test("fetchRecipientReadiness hits the invoice network and maps 404", async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url);
    return { status: 404, ok: false, headers: { get: () => null } }; };
  const r = await fetchRecipientReadiness(inv, { fetchImpl, retries: 0 });
  assert.equal(r.state, "account-not-found");
  assert.ok(seen[0].startsWith("https://horizon.stellar.org/accounts/"));
});

test("due date validated, round-trips, overdue only when still owed", () => {
  assert.equal(validateInvoice({ ...inv, due: "2026-02-30" }).ok, false);
  assert.equal(validateInvoice({ ...inv, due: "27-12-2026" }).ok, false);
  const withDue = { ...inv, due: "2020-01-01" };
  assert.equal(decodeInvoice(encodeInvoice(withDue)).due, "2020-01-01");
  assert.equal(classifyInvoice(withDue, []).overdue, true);
  const pay = { operationId: "1", hash: "h", to: RECIPIENT, memo: "INV-1",
    memoType: "text", successful: true, assetCode: "USDC",
    issuer: MAINNET_USDC_ISSUER, amountStroops: parseStroops("25").toString() };
  assert.equal(classifyInvoice(withDue, [pay]).overdue, false);
  assert.equal(classifyInvoice(inv, []).overdue, false);
});

test("signed due date cannot be edited (HMAC and Ed25519)", async () => {
  const withDue = { ...inv, due: "2027-01-15" };
  const h = await signInvoice(withDue, "a-long-random-secret-123");
  assert.equal(await verifyInvoiceSignature(h, "a-long-random-secret-123"), true);
  assert.equal(await verifyInvoiceSignature(
    { ...h, due: "2028-01-15" }, "a-long-random-secret-123"), false);
  const kp = Keypair.random();
  const e = await signInvoiceEd25519(withDue, kp.secret());
  assert.equal(await verifyInvoiceEd25519(e), true);
  assert.equal(await verifyInvoiceEd25519({ ...e, due: "2028-01-15" }), false);
  // Pre-due signed links still verify (payload unchanged without due).
  const old = await signInvoice(inv, "a-long-random-secret-123");
  assert.equal(await verifyInvoiceSignature(old, "a-long-random-secret-123"), true);
});

test("duplicate operation ids never double-count; distinct ops in one tx do", () => {
  const pay = { operationId: "42", hash: "same-tx", to: RECIPIENT, memo: "INV-1",
    memoType: "text", successful: true, assetCode: "USDC",
    issuer: MAINNET_USDC_ISSUER, amountStroops: parseStroops("25").toString() };
  assert.equal(classifyInvoice(inv, [pay, { ...pay }]).status, "paid");
  assert.equal(classifyInvoice(inv, [pay, { ...pay, operationId: "43" }]).status, "overpaid");
});

test("receipt hardening: flags, network, duplicate ops, wrong lists caught", () => {
  const pay = { operationId: "7", hash: "h", from: RECIPIENT, to: RECIPIENT,
    memo: "INV-1", memoType: "text", successful: true, assetCode: "USDC",
    issuer: MAINNET_USDC_ISSUER, amountStroops: parseStroops("25").toString(),
    createdAt: "2026-12-27T00:00:00Z", type: "payment" };
  const result = { ...classifyInvoice(inv, [pay]), network: "mainnet",
    horizon: "https://horizon.stellar.org", checkedAt: "2026-12-27T00:00:00Z",
    truncated: false, paymentsChecked: 1 };
  const receipt = buildProofReceipt(inv, result);
  assert.equal(verifyProofReceipt(receipt).ok, true);
  assert.equal(verifyProofReceipt({ ...receipt, flags: ["wrong-issuer"] }).ok, false);
  assert.equal(verifyProofReceipt({ ...receipt, network: "testnet" }).ok, false);
  assert.equal(verifyProofReceipt(
    { ...receipt, counted: [receipt.counted[0], receipt.counted[0]] }).ok, false);
  assert.equal(verifyProofReceipt(
    { ...receipt, wrongAsset: [receipt.counted[0]] }).ok, false);
});

test("share message names network, memo, due; never overclaims", () => {
  const msg = buildShareMessage({ ...inv, due: "2027-01-15", note: "Logo work" },
    "https://quaymark.eyechainlabs.cv/#i=x");
  assert.match(msg, /25 USDC/); assert.match(msg, /mainnet \(real funds\)/);
  assert.match(msg, /exact text memo "INV-1"/); assert.match(msg, /Due: 2027-01-15/);
  assert.match(buildShareMessage({ ...inv, network: "testnet",
    issuer: TESTNET_USDC_ISSUER }, "u"), /testnet \(test funds, no value\)/);
});

test("local stats: whitelist only, no personal data can enter", () => {
  let s = emptyLocalStats();
  s = recordLocalEvent(s, "proof-checked",
    { status: "paid", network: "mainnet", day: "2026-12-27",
      recipient: RECIPIENT, memo: "INV-1", amount: "25" });
  s = recordLocalEvent(s, "evil-event", { status: RECIPIENT });
  const tampered = recordLocalEvent({ v: 1,
    events: { "invoice-created": 2, leak: RECIPIENT },
    statuses: {}, networks: {}, lastDay: null, secret: "x" }, "invoice-created", {});
  assert.equal(tampered.events["invoice-created"], 3);
  const text = JSON.stringify(s) + JSON.stringify(tampered);
  assert.ok(!text.includes(RECIPIENT) && !text.includes("INV-1") && !text.includes("secret"));
  assert.equal(s.events["proof-checked"], 1);
  assert.equal(s.statuses.paid, 1);
});

test("formatStroops is exact at huge values; oversized links rejected", () => {
  assert.equal(formatStroops(parseStroops("123456789012.3456789")),
    "123,456,789,012.3456789");
  assert.equal(formatStroops(1n), "0.0000001");
  assert.throws(() => decodeInvoice("A".repeat(9000)), /damaged/);
});
