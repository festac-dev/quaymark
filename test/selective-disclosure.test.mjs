import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyInvoice,
  buildProofReceipt,
  verifyProofReceipt,
  buildSelectiveDisclosure,
  verifySelectiveDisclosure,
  tamperDemoCases,
  runTamperDemo,
  SELECTIVE_DISCLOSURE_FIELDS,
  TESTNET_USDC_ISSUER,
} from "../verify.mjs";

const RECIPIENT = "GDXBOASSXQA2EPCDPPQE4X2PEYXS43QTDUDMAFWLO5YFX22Z2SCI3IZO";
const PAYER = "GDYAZF5PJMFJYOTTGCLZPX3OZZQ6JXB75U4ASM5KZTLT4E2XH2REEX62";
const invoice = {
  id: "QM-SD-001",
  recipient: RECIPIENT,
  amount: "25",
  assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER,
  memo: "QM-SD-001",
  network: "testnet",
  note: "Private client note, do not share",
};
const payment = {
  operationId: "op-1", hash: "synthetic-hash", from: PAYER, to: RECIPIENT,
  amount: "25", amountStroops: "250000000", assetCode: "USDC",
  issuer: TESTNET_USDC_ISSUER, memo: "QM-SD-001", memoType: "text",
  createdAt: "2026-12-27T00:00:00Z", successful: true, type: "payment",
};
const result = {
  ...classifyInvoice(invoice, [payment]),
  network: "testnet", horizon: "https://horizon-testnet.stellar.org",
  checkedAt: "2026-12-27T00:00:00Z", paymentsChecked: 1, truncated: false,
};
const receipt = buildProofReceipt(invoice, result);
const clone = (x) => JSON.parse(JSON.stringify(x));

test("selective disclosure: disclosed fields verify, hidden fields leak nothing", async () => {
  const bundle = await buildSelectiveDisclosure(
    invoice, result, ["status", "amount", "assetCode", "network"]);
  const verdict = await verifySelectiveDisclosure(bundle);
  assert.equal(verdict.ok, true, verdict.error);
  assert.deepEqual(verdict.disclosed, {
    amount: "25", assetCode: "USDC", network: "testnet", status: "paid",
  });
  // Every allowlisted field is committed; hidden ones are commitment-only.
  assert.deepEqual(Object.keys(bundle.fields).sort(),
    [...SELECTIVE_DISCLOSURE_FIELDS].sort());
  for (const [name, entry] of Object.entries(bundle.fields)) {
    assert.match(entry.commitment, /^[0-9a-f]{64}$/);
    if (!entry.disclosed) {
      assert.deepEqual(Object.keys(entry).sort(), ["commitment", "disclosed"], name);
    } else {
      assert.match(entry.salt, /^[0-9a-f]{32}$/);
    }
  }
  const serialised = JSON.stringify(bundle);
  for (const secret of [invoice.note, invoice.memo, RECIPIENT, TESTNET_USDC_ISSUER]) {
    assert.ok(!serialised.includes(secret), `bundle leaked ${secret}`);
  }
  assert.match(bundle.root, /^[0-9a-f]{64}$/);
});

test("selective disclosure: salts are random, so roots differ per bundle", async () => {
  const a = await buildSelectiveDisclosure(invoice, result, ["status"]);
  const b = await buildSelectiveDisclosure(invoice, result, ["status"]);
  assert.notEqual(a.root, b.root);
  assert.notEqual(a.fields.status.salt, b.fields.status.salt);
  assert.notEqual(a.fields.memo.commitment, b.fields.memo.commitment);
  assert.equal((await verifySelectiveDisclosure(a)).ok, true);
  assert.equal((await verifySelectiveDisclosure(b)).ok, true);
});

test("selective disclosure: disclosing nothing and everything both verify", async () => {
  const none = await buildSelectiveDisclosure(invoice, result, []);
  assert.deepEqual((await verifySelectiveDisclosure(none)).disclosed, {});
  const all = await buildSelectiveDisclosure(
    invoice, result, [...SELECTIVE_DISCLOSURE_FIELDS]);
  const verdict = await verifySelectiveDisclosure(all);
  assert.equal(verdict.ok, true, verdict.error);
  assert.equal(verdict.disclosed.note, invoice.note);
  assert.equal(verdict.disclosed.receivedStroops, "250000000");
});

test("selective disclosure: unknown disclose field is refused at build time", async () => {
  await assert.rejects(
    buildSelectiveDisclosure(invoice, result, ["status", "payerName"]),
    /Unknown selective-disclosure field/);
  await assert.rejects(buildSelectiveDisclosure(invoice, result, "status"),
    /must be an array/);
  await assert.rejects(buildSelectiveDisclosure(invoice, { status: "maybe" }, []),
    /classifyInvoice/);
});

test("selective disclosure: tampered disclosed value, salt, commitment, root all reject", async () => {
  const bundle = await buildSelectiveDisclosure(
    invoice, result, ["status", "amount", "receivedStroops", "dueStroops"]);
  const mutations = [
    (b) => { b.fields.status.value = "unpaid"; },
    (b) => { b.fields.amount.value = "2500"; },
    (b) => { b.fields.status.salt = "00".repeat(16); },
    (b) => { b.fields.memo.commitment = "00".repeat(32); },
    (b) => { b.root = "00".repeat(32); },
    (b) => { delete b.fields.note; },
    (b) => { b.fields.extra = { commitment: "00".repeat(32), disclosed: false }; },
    (b) => { b.fields.note.value = invoice.note; }, // hidden field smuggling a value
    (b) => { b.fields.note.salt = "ab".repeat(16); },
    (b) => { b.surprise = true; },
    (b) => { b.kind = "something-else"; },
  ];
  for (const mutate of mutations) {
    const tampered = clone(bundle);
    mutate(tampered);
    const verdict = await verifySelectiveDisclosure(tampered);
    assert.equal(verdict.ok, false, JSON.stringify(tampered).slice(0, 120));
  }
  for (const junk of [null, "x", 42, [], {}]) {
    assert.equal((await verifySelectiveDisclosure(junk)).ok, false);
  }
});

test("selective disclosure: inconsistent disclosed status/totals reject even if re-committed", async () => {
  // A minter can build a self-consistent bundle over a lying result;
  // cross-field consistency is what the verifier can still enforce.
  const lying = { ...result, status: "paid", receivedStroops: "1",
    remainingStroops: "249999999", excessStroops: "0" };
  const bundle = await buildSelectiveDisclosure(
    invoice, lying, ["status", "dueStroops", "receivedStroops", "remainingStroops"]);
  const verdict = await verifySelectiveDisclosure(bundle);
  assert.equal(verdict.ok, false);
  assert.match(verdict.error, /inconsistent/);

  const wrongAmount = await buildSelectiveDisclosure(
    { ...invoice, amount: "26" }, result, ["amount", "dueStroops"]);
  assert.equal((await verifySelectiveDisclosure(wrongAmount)).ok, false);
});

test("tamper demo: original passes, every mutation is rejected, input untouched", () => {
  const before = JSON.stringify(receipt);
  const demo = runTamperDemo(receipt);
  assert.equal(JSON.stringify(receipt), before);
  assert.equal(demo.originalOk, true);
  assert.equal(demo.allTampersRejected, true);
  assert.deepEqual(demo.cases.map((c) => c.id),
    ["original", "amount", "status", "recipient", "flags",
     "received-total", "counted-payment"]);
  for (const c of demo.cases.slice(1)) {
    assert.equal(c.rejected, true, c.id);
    assert.ok(c.verdict.error, c.id);
    // Cross-check directly against the public verifier.
    assert.equal(verifyProofReceipt(c.receipt).ok, false, c.id);
  }
  assert.equal(verifyProofReceipt(demo.cases[0].receipt).ok, true);
  assert.equal(tamperDemoCases(receipt).length, demo.cases.length);
});
