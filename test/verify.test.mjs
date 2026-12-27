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
  network: "testnet",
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
  // amount normalises to an exact decimal string (see exact-amount.test.mjs)
  assert.deepEqual(decodeInvoice(encodeInvoice(invoice)), { ...invoice, amount: "25" });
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
  assert.deepEqual(decodeInvoice(encodeInvoice(inv)), { ...inv, amount: "25" });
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

// ---- Pagination beyond 100 payments ----
import { fetchPaymentsDetailed, signInvoice, verifyInvoiceSignature, canonicalInvoicePayload } from "../verify.mjs";
import { qrModules, qrSvg, qrDataUri } from "../qr.mjs";

const page = (records, next) => ({
  status: 200, ok: true,
  json: async () => ({ _embedded: { records }, _links: next ? { next: { href: next } } : {} }),
});
test("pagination follows next cursor past the first 100 and dedupes overlap", async () => {
  const first = Array.from({ length: 100 }, (_, i) =>
    horizonRecord({ id: `op${i}`, transaction_hash: `h${i}` }));
  // Page 2 repeats op99 (overlap while new payments land) and carries the
  // invoice payment, which the old 100-payment read would never have seen.
  const second = [horizonRecord({ id: "op99", transaction_hash: "h99" }), horizonRecord({ id: "op100" })];
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(url);
    return urls.length === 1
      ? page(first, "https://horizon-testnet.stellar.org/accounts/x/payments?cursor=abc&limit=100&order=desc&join=transactions")
      : page(second, null);
  };
  const r = await fetchPaymentsDetailed(RECIPIENT, { fetchImpl: fakeFetch });
  assert.equal(r.pages, 2);
  assert.equal(r.truncated, false);
  assert.equal(r.payments.length, 101); // 100 + 1 new, overlap removed
  assert.equal(classifyInvoice(invoice, r.payments).status, "overpaid"); // all match memo
});
test("pagination stops at page budget and reports truncated", async () => {
  let n = 0;
  const fakeFetch = async () =>
    page([horizonRecord({ id: `op${n++}` })],
      `https://horizon-testnet.stellar.org/accounts/x/payments?cursor=${n}`);
  const r = await fetchPaymentsDetailed(RECIPIENT, { fetchImpl: fakeFetch, maxPages: 3 });
  assert.equal(r.pages, 3);
  assert.equal(r.truncated, true);
});
test("pagination never follows an off-origin next link", async () => {
  const fakeFetch = async () =>
    page([horizonRecord({ id: "op1" })], "https://evil.example/payments?cursor=1");
  const r = await fetchPaymentsDetailed(RECIPIENT, { fetchImpl: fakeFetch });
  assert.equal(r.pages, 1);
  assert.equal(r.payments.length, 1);
});

// ---- Signed invoice links (HMAC) ----
test("signed link round-trips and verifies with the shared secret", async () => {
  const signed = await signInvoice(invoice, "correct horse battery staple 42");
  assert.match(signed.sig, /^[0-9a-f]{64}$/);
  const decoded = decodeInvoice(encodeInvoice(signed));
  assert.equal(decoded.sig, signed.sig);
  assert.equal(await verifyInvoiceSignature(decoded, "correct horse battery staple 42"), true);
});
test("editing a signed invoice breaks the signature", async () => {
  const signed = await signInvoice(invoice, "correct horse battery staple 42");
  for (const tamper of [
    { amount: 1 }, { recipient: PAYER }, { issuer: LOOKALIKE },
    { memo: "OTHER" }, { note: "pay me instead" },
  ]) {
    assert.equal(
      await verifyInvoiceSignature({ ...signed, ...tamper }, "correct horse battery staple 42"),
      false, JSON.stringify(tamper));
  }
  assert.equal(await verifyInvoiceSignature(signed, "wrong secret entirely"), false);
  assert.equal(await verifyInvoiceSignature(invoice, "correct horse battery staple 42"), false);
});
test("short secrets refused, malformed sig rejected not dropped", async () => {
  await assert.rejects(() => signInvoice(invoice, "short"), /at least 12/);
  assert.equal(validateInvoice({ ...invoice, sig: "zz" }).ok, false);
  assert.equal(validateInvoice({ ...invoice, sig: "a".repeat(63) }).ok, false);
  // Canonical payload is amount-exact: 25 vs 25.0000001 differ.
  assert.notEqual(
    canonicalInvoicePayload(invoice),
    canonicalInvoicePayload({ ...invoice, amount: 25.0000001 }));
});

// ---- QR code (local, vendored encoder) ----
test("QR encodes the SEP-7 link deterministically with finder patterns", () => {
  const link = buildSep7Link(invoice);
  const rows = qrModules(link);
  assert.ok(rows.length >= 45 && rows.length <= 177); // version >= ~8 for this payload
  assert.equal(rows.length, rows[0].length);
  // Finder pattern: solid 7x7 border at top-left corner.
  assert.equal(rows[0].slice(0, 7), "1111111");
  assert.equal(rows[6].slice(0, 7), "1111111");
  assert.equal(rows[1][0] + rows[1][6], "11");
  assert.deepEqual(qrModules(link), rows); // deterministic
  const svg = qrSvg(link);
  assert.match(svg, /^<svg /);
  assert.match(svg, /viewBox=/);
  assert.ok(qrDataUri(link).startsWith("data:image/svg+xml;utf8,"));
});
test("QR rejects empty, non-ASCII and oversized payloads", () => {
  assert.throws(() => qrModules(""), /Nothing to encode/);
  assert.throws(() => qrModules("pay €25"), /ASCII/);
  assert.throws(() => qrModules("x".repeat(5000)), /too long/);
});


// ---- Mainnet mode + Horizon resilience (2026-12-27 second upgrade) ----
import { verifyInvoice, NETWORKS } from "../verify.mjs";

test("network defaults to testnet for pre-network links, rejects unknown", () => {
  const { network: _drop, ...legacy } = invoice;
  assert.equal(validateInvoice(legacy).invoice.network, "testnet");
  const legacyLink = Buffer.from(JSON.stringify(legacy)).toString("base64url");
  assert.equal(decodeInvoice(legacyLink).network, "testnet");
  assert.equal(validateInvoice({ ...invoice, network: "futurenet" }).ok, false);
  assert.equal(validateInvoice({ ...invoice, network: 7 }).ok, false);
});

test("cross-network canonical issuers are refused, custom allowed", () => {
  const mainnet = { ...invoice, network: "mainnet", issuer: MAINNET_USDC_ISSUER };
  assert.equal(validateInvoice(mainnet).ok, true);
  assert.equal(validateInvoice({ ...mainnet, issuer: TESTNET_USDC_ISSUER }).ok, false);
  assert.equal(validateInvoice({ ...mainnet, issuer: DEMO_USDC_ISSUER }).ok, false);
  assert.equal(validateInvoice({ ...invoice, issuer: MAINNET_USDC_ISSUER }).ok, false);
  assert.equal(validateInvoice({ ...mainnet, issuer: LOOKALIKE }).ok, true);
});

test("mainnet invoice is checked against mainnet Horizon only", async () => {
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(url);
    return { status: 200, ok: true, json: async () => ({
      _embedded: { records: [horizonRecord({ asset_issuer: MAINNET_USDC_ISSUER })] },
      _links: {},
    }) };
  };
  const mainnet = { ...invoice, network: "mainnet", issuer: MAINNET_USDC_ISSUER };
  const r = await verifyInvoice(mainnet, { fetchImpl: fakeFetch });
  assert.equal(r.status, "paid");
  assert.equal(r.network, "mainnet");
  assert.ok(urls[0].startsWith(NETWORKS.mainnet.horizon + "/accounts/"));
  const t = await verifyInvoice(invoice, { fetchImpl: fakeFetch });
  assert.ok(urls[1].startsWith(NETWORKS.testnet.horizon + "/accounts/"));
  assert.equal(t.status, "wrong-issuer"); // mainnet-issuer payment, testnet invoice
});

test("SEP-7 link names the network passphrase", () => {
  const t = new URLSearchParams(buildSep7Link(invoice).split("?")[1]);
  assert.equal(t.get("network_passphrase"), NETWORKS.testnet.passphrase);
  const m = new URLSearchParams(buildSep7Link(
    { ...invoice, network: "mainnet", issuer: MAINNET_USDC_ISSUER }).split("?")[1]);
  assert.equal(m.get("network_passphrase"), NETWORKS.mainnet.passphrase);
});

test("signed mainnet link: flipping network breaks the signature", async () => {
  const secret = "a-long-random-secret-for-tests";
  const mainnet = { ...invoice, network: "mainnet", issuer: MAINNET_USDC_ISSUER };
  const signed = await signInvoice(mainnet, secret);
  assert.equal(await verifyInvoiceSignature(signed, secret), true);
  assert.equal(
    await verifyInvoiceSignature({ ...signed, network: "testnet", issuer: TESTNET_USDC_ISSUER }, secret),
    false);
  // And a signed testnet (v1 payload) link flipped to mainnet fails too.
  const signedTestnet = await signInvoice(invoice, secret);
  assert.equal(await verifyInvoiceSignature(signedTestnet, secret), true);
  assert.equal(
    await verifyInvoiceSignature(
      { ...signedTestnet, network: "mainnet", issuer: MAINNET_USDC_ISSUER }, secret),
    false);
});

test("Horizon 429/503 are retried with backoff, then succeed", async () => {
  let calls = 0; const sleeps = [];
  const fakeFetch = async () => {
    calls++;
    if (calls === 1) return { status: 429, ok: false,
      headers: { get: () => "1" }, json: async () => ({}) };
    if (calls === 2) return { status: 503, ok: false,
      headers: { get: () => null }, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => ({
      _embedded: { records: [horizonRecord()] }, _links: {} }) };
  };
  const payments = await fetchPaymentsForAccount(RECIPIENT, {
    fetchImpl: fakeFetch, sleepImpl: async (ms) => sleeps.push(ms) });
  assert.equal(payments.length, 1);
  assert.equal(calls, 3);
  assert.ok(sleeps.includes(1000)); // Retry-After honoured
});

test("Horizon retries are bounded and 4xx answers are not retried", async () => {
  let calls = 0;
  const always429 = async () => { calls++; return { status: 429, ok: false,
    headers: { get: () => null }, json: async () => ({}) }; };
  await assert.rejects(() => fetchPaymentsForAccount(RECIPIENT, {
    fetchImpl: always429, retries: 2, sleepImpl: async () => {} }), /429/);
  assert.equal(calls, 3); // first try + 2 retries, then stop
  calls = 0;
  const bad400 = async () => { calls++; return { status: 400, ok: false,
    headers: { get: () => null }, json: async () => ({}) }; };
  await assert.rejects(() => fetchPaymentsForAccount(RECIPIENT, {
    fetchImpl: bad400, sleepImpl: async () => {} }), /400/);
  assert.equal(calls, 1);
  // Network drops retry too.
  calls = 0;
  const flaky = async () => { calls++;
    if (calls < 3) throw new TypeError("fetch failed");
    return { status: 200, ok: true, json: async () => ({
      _embedded: { records: [] }, _links: {} }) }; };
  assert.deepEqual(await fetchPaymentsForAccount(RECIPIENT, {
    fetchImpl: flaky, sleepImpl: async () => {} }), []);
  assert.equal(calls, 3);
});

// ---- Ed25519 (Stellar-key) signing + receipts ----
import {
  signInvoiceEd25519, verifyInvoiceEd25519, stellarSecretToPublic,
  ed25519Sign, ed25519Verify, ed25519PublicKey, canonicalEdPayload,
  buildProofReceipt, verifyProofReceipt,
} from "../verify.mjs";
import { Keypair } from "@stellar/stellar-sdk";

test("Ed25519 agrees with WebCrypto and stellar-sdk (independent oracles)", async () => {
  const kp = Keypair.random();
  const seed = new Uint8Array(kp.rawSecretKey());
  const msg = new TextEncoder().encode("quaymark ed25519 oracle check");
  // Our public key derivation == SDK's.
  assert.deepEqual(Buffer.from(await ed25519PublicKey(seed)),
    Buffer.from(kp.rawPublicKey()));
  assert.equal(await stellarSecretToPublic(kp.secret()), kp.publicKey());
  // Our signature verifies under the SDK; SDK signature verifies under ours.
  const ourSig = await ed25519Sign(seed, msg);
  assert.equal(kp.verify(Buffer.from(msg), Buffer.from(ourSig)), true);
  assert.equal(await ed25519Verify(new Uint8Array(kp.rawPublicKey()), msg,
    new Uint8Array(kp.sign(Buffer.from(msg)))), true);
  // WebCrypto (platform implementation) verifies our signature too.
  const wcKey = await crypto.subtle.importKey("raw", kp.rawPublicKey(),
    { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify("Ed25519", wcKey, ourSig, msg), true);
  // Wrong message / flipped signature byte fail everywhere.
  assert.equal(await ed25519Verify(new Uint8Array(kp.rawPublicKey()),
    new TextEncoder().encode("other"), ourSig), false);
  const bad = Uint8Array.from(ourSig); bad[10] ^= 1;
  assert.equal(await ed25519Verify(new Uint8Array(kp.rawPublicKey()), msg, bad), false);
});

test("Ed25519-signed invoice verifies with no secret; any edit breaks it", async () => {
  const kp = Keypair.random();
  const signed = await signInvoiceEd25519(invoice, kp.secret());
  assert.equal(signed.signer, kp.publicKey());
  assert.equal(await verifyInvoiceEd25519(signed), true);
  // Round-trips through the link encoding.
  assert.equal(await verifyInvoiceEd25519(decodeInvoice(encodeInvoice(signed))), true);
  for (const edit of [
    { amount: 1 }, { recipient: PAYER }, { memo: "QM-OTHER" },
    { issuer: DEMO_USDC_ISSUER }, { note: "edited" }, { id: "QM-OTHER" },
    { network: "mainnet", issuer: MAINNET_USDC_ISSUER },
    { signer: PAYER },
  ]) {
    assert.equal(await verifyInvoiceEd25519({ ...signed, ...edit }), false,
      `edit ${JSON.stringify(edit)} must break signature`);
  }
  // Unsigned invoice and bad secret keys.
  assert.equal(await verifyInvoiceEd25519(invoice), false);
  await assert.rejects(() => signInvoiceEd25519(invoice, "SXXXX"), /secret key/);
  await assert.rejects(() => signInvoiceEd25519(invoice, kp.publicKey()), /secret key/);
  assert.equal(await stellarSecretToPublic("not-a-key"), null);
});

test("malformed or half-present Ed25519 pair is rejected, not dropped", async () => {
  const kp = Keypair.random();
  const signed = await signInvoiceEd25519(invoice, kp.secret());
  assert.equal(validateInvoice({ ...signed, sigEd: "short" }).ok, false);
  assert.equal(validateInvoice({ ...invoice, signer: kp.publicKey() }).ok, false);
  assert.equal(validateInvoice({ ...invoice, sigEd: signed.sigEd }).ok, false);
  assert.equal(validateInvoice({ ...signed, signer: "GAAA" }).ok, false);
  // Canonical payload names network + signer (transplant resistance).
  const payload = JSON.parse(canonicalEdPayload(signed));
  assert.equal(payload.v, 3);
  assert.equal(payload.network, "testnet");
  assert.equal(payload.signer, kp.publicKey());
});

test("proof receipt re-derives its verdict; edited totals are caught", () => {
  const result = {
    ...classifyInvoice(invoice, [pay(), pay({ hash: "def", amount: 5,
      amountStroops: "50000000" })]),
    network: "testnet", horizon: "https://horizon-testnet.stellar.org",
    checkedAt: "2026-12-27T00:00:00.000Z", truncated: false, paymentsChecked: 2,
  };
  const receipt = buildProofReceipt(invoice, result);
  assert.equal(receipt.status, "overpaid");
  assert.deepEqual(verifyProofReceipt(receipt),
    { ok: true, status: "overpaid", flags: [] });
  assert.equal(verifyProofReceipt({ ...receipt, status: "paid" }).ok, false);
  assert.equal(verifyProofReceipt(
    { ...receipt, receivedStroops: "250000000" }).ok, false);
  const shrunk = { ...receipt, counted: receipt.counted.slice(0, 1) };
  assert.equal(verifyProofReceipt(shrunk).ok, false);
  assert.equal(verifyProofReceipt({ kind: "nope" }).ok, false);
  assert.equal(verifyProofReceipt(null).ok, false);
});
