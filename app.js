import {
  TESTNET_USDC_ISSUER,
  NETWORKS,
  verifyInvoice,
  encodeInvoice,
  decodeInvoice,
  validateInvoice,
  issuerLabel,
  buildSep7Link,
  signInvoice,
  verifyInvoiceSignature,
  signInvoiceEd25519,
  verifyInvoiceEd25519,
  buildProofReceipt,
  verifyProofReceipt,
  classifyInvoice,
  runTamperDemo,
  buildSelectiveDisclosure,
  verifySelectiveDisclosure,
  fetchRecipientReadiness,
  buildShareMessage,
  formatStroops,
  parseStroops,
  recordLocalEvent,
  emptyLocalStats,
} from "./verify.mjs";
import { qrDataUri } from "./qr.mjs";

const $ = (id) => document.getElementById(id);
const short = (addr) => `${String(addr).slice(0, 6)}…${String(addr).slice(-6)}`;
// Exact formatting only: amounts never pass through Number for display,
// so huge invoices render to the stroop.
const fmt = (decimal) => {
  const stroops = parseStroops(String(decimal));
  return stroops === null ? String(decimal) : formatStroops(stroops);
};

const STATUS_LABEL = {
  paid: "Paid",
  "part-paid": "Part-paid",
  overpaid: "Overpaid",
  "wrong-issuer": "Wrong issuer",
  unpaid: "Unpaid",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function invoiceLink(invoice) {
  return `${location.pathname}#i=${encodeInvoice(invoice)}`;
}

// ---- Privacy-safe local counters (counts only, this browser) ----
const STATS_KEY = "quaymark-local-stats-v1";
function loadStats() {
  try { return JSON.parse(localStorage.getItem(STATS_KEY)) || emptyLocalStats(); }
  catch { return emptyLocalStats(); }
}
function recordEvent(event, detail = {}) {
  try {
    const next = recordLocalEvent(loadStats(), event,
      { ...detail, day: new Date().toISOString().slice(0, 10) });
    localStorage.setItem(STATS_KEY, JSON.stringify(next));
    renderStats(next);
  } catch { /* counters are best-effort, never block the invoice */ }
}
function renderStats(stats = loadStats()) {
  const node = $("localStats");
  if (!node) return;
  const e = stats.events || {};
  node.textContent =
    `Invoices created here: ${e["invoice-created"] || 0} · ` +
    `Proof checks here: ${e["proof-checked"] || 0} · ` +
    `Receipts downloaded: ${e["receipt-downloaded"] || 0}` +
    (stats.lastDay ? ` · Last used ${stats.lastDay}` : "");
}
$("statsExport")?.addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob(
    [JSON.stringify(loadStats(), null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url; a.download = "quaymark-local-counters.json"; a.click();
  URL.revokeObjectURL(url);
});
$("statsClear")?.addEventListener("click", () => {
  try { localStorage.removeItem(STATS_KEY); } catch {}
  renderStats(emptyLocalStats());
});
renderStats();

// ---- Receipt verifier (offline re-derivation) ----
$("receiptVerifyBtn")?.addEventListener("click", () => {
  const out = $("receiptResult");
  try {
    const receipt = JSON.parse($("receiptInput").value);
    const verdict = verifyProofReceipt(receipt);
    out.textContent = verdict.ok
      ? `Receipt is internally consistent: status "${verdict.status}", ` +
        `${(receipt.counted || []).length} counted payment(s). ` +
        "Re-check those hashes on Horizon to prove payment itself."
      : `Receipt rejected: ${verdict.error}`;
  } catch {
    out.textContent = "That is not valid JSON. Paste the whole receipt file.";
  }
});

// ---- Tamper demo + selective disclosure (offline, synthetic) ----
// A made-up settled receipt, built and checked entirely in this page.
// Labelled synthetic everywhere: its hash is not a real transaction and
// nothing here touches Horizon.
$("tamperDemoBtn")?.addEventListener("click", async () => {
  const list = $("tamperDemoResults");
  const sdOut = $("selectiveDisclosureResult");
  const invoice = {
    id: "QM-SYNTHETIC",
    recipient: "GDXBOASSXQA2EPCDPPQE4X2PEYXS43QTDUDMAFWLO5YFX22Z2SCI3IZO",
    amount: "25", assetCode: "USDC", issuer: TESTNET_USDC_ISSUER,
    memo: "QM-SYNTHETIC", network: "testnet",
    note: "Synthetic private note (hidden in the disclosure below)",
  };
  const payment = {
    operationId: "synthetic-op-1",
    hash: "synthetic-not-a-real-transaction-hash",
    from: "GDYAZF5PJMFJYOTTGCLZPX3OZZQ6JXB75U4ASM5KZTLT4E2XH2REEX62",
    to: invoice.recipient, amount: "25", amountStroops: "250000000",
    assetCode: "USDC", issuer: TESTNET_USDC_ISSUER, memo: invoice.memo,
    memoType: "text", createdAt: new Date().toISOString(),
    successful: true, type: "payment",
  };
  const result = {
    ...classifyInvoice(invoice, [payment]),
    network: "testnet", horizon: NETWORKS.testnet.horizon,
    checkedAt: new Date().toISOString(), paymentsChecked: 1, truncated: false,
  };
  const demo = runTamperDemo(buildProofReceipt(invoice, result));
  list.replaceChildren(...demo.cases.map((c) => {
    const li = el("li");
    const passed = c.id === "original" ? c.verdict.ok : c.rejected;
    li.append(
      el("span", `pill ${passed ? "paid" : "wrong-issuer"}`,
        c.id === "original"
          ? (c.verdict.ok ? "Accepted" : "Rejected")
          : (c.rejected ? "Rejected" : "Accepted — problem!")),
      document.createTextNode(
        ` ${c.label}. ${c.verdict.ok ? c.description : c.verdict.error}`),
    );
    return li;
  }));
  try {
    const bundle = await buildSelectiveDisclosure(invoice, result,
      ["status", "amount", "assetCode", "network", "receivedStroops"]);
    const verdict = await verifySelectiveDisclosure(bundle);
    const hidden = Object.entries(bundle.fields)
      .filter(([, entry]) => !entry.disclosed).map(([name]) => name);
    sdOut.textContent = verdict.ok
      ? `Selective disclosure verified offline. Disclosed: status=${verdict.disclosed.status}, ` +
        `${fmt(verdict.disclosed.amount)} ${verdict.disclosed.assetCode} on ${verdict.disclosed.network}. ` +
        `Hidden (commitment-only): ${hidden.join(", ")}. Root ${bundle.root.slice(0, 16)}… ` +
        "The note, memo and recipient never appear in the bundle."
      : `Selective disclosure rejected: ${verdict.error}`;
  } catch (err) {
    sdOut.textContent = `Selective disclosure could not run here (${err.message}).`;
  }
});

// ---- Create form ----
const form = $("createForm");
form.elements.issuer.value = TESTNET_USDC_ISSUER;
// Switching network swaps in that network's canonical USDC issuer, so a
// mainnet invoice never silently carries the testnet issuer (the core
// refuses that combination anyway — this just prevents the dead end).
form.elements.network.addEventListener("change", () => {
  form.elements.issuer.value = NETWORKS[form.elements.network.value].usdcIssuer;
  $("netBadge").textContent = NETWORKS[form.elements.network.value].label;
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const memo = String(data.get("memo") || "").trim();
  const checked = validateInvoice({
    id: memo,
    recipient: String(data.get("recipient") || "").trim(),
    amount: String(data.get("amount") || "").trim(), // exact string: Number() loses stroops on huge amounts
    assetCode: "USDC",
    issuer: String(data.get("issuer") || "").trim() || TESTNET_USDC_ISSUER,
    memo,
    network: String(data.get("network") || "testnet"),
    note: String(data.get("note") || "").trim(),
    due: String(data.get("due") || "").trim() || undefined,
  });
  const error = $("formError");
  if (!checked.ok) {
    error.textContent = checked.error;
    error.hidden = false;
    return;
  }
  error.hidden = true;
  // Optional HMAC signing: the secret stays in this form, only the
  // signature travels in the link. Share the secret with the payer
  // out-of-band so they can verify the link was not edited.
  const secret = String(data.get("signSecret") || "");
  const signKey = String(data.get("signKey") || "").trim();
  try {
    let invoice = checked.invoice;
    if (secret) invoice = await signInvoice(invoice, secret);
    if (signKey) invoice = await signInvoiceEd25519(invoice, signKey);
    form.elements.signKey.value = "";
    form.elements.signSecret.value = "";
    recordEvent("invoice-created", { network: invoice.network });
    location.hash = `i=${encodeInvoice(invoice)}`;
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
});

// Readiness preflight: confirm the recipient account exists on the
// chosen network and can actually receive this asset/issuer, before a
// payer discovers otherwise in their wallet.
$("readinessBtn")?.addEventListener("click", async () => {
  const out = $("readinessResult");
  const data = new FormData(form);
  const checked = validateInvoice({
    id: String(data.get("memo") || "READINESS").trim() || "READINESS",
    recipient: String(data.get("recipient") || "").trim(),
    amount: String(data.get("amount") || "").trim() || "1",
    assetCode: "USDC",
    issuer: String(data.get("issuer") || "").trim() || TESTNET_USDC_ISSUER,
    memo: String(data.get("memo") || "READINESS").trim() || "READINESS",
    network: String(data.get("network") || "testnet"),
  });
  if (!checked.ok) { out.textContent = checked.error; return; }
  out.textContent = "Checking Horizon…";
  try {
    const r = await fetchRecipientReadiness(checked.invoice);
    out.textContent = (r.ready ? "Ready. " : "Not ready yet. ") + r.message;
  } catch (err) {
    out.textContent = `Could not reach Horizon (${err.message}). Try again.`;
  }
});

// ---- Demo list ----
async function loadDemo() {
  try {
    const res = await fetch("demo.json");
    if (!res.ok) throw new Error(`demo.json ${res.status}`);
    const demo = await res.json();
    const list = $("demoList");
    list.replaceChildren(
      ...demo.invoices.map((inv) => {
        const status = inv.status || "unpaid";
        const a = el("a");
        a.href = invoiceLink(inv);
        const left = el("span");
        left.append(
          el("span", "demo-id", inv.id),
          el("span", "demo-sub", `${fmt(inv.amount)} ${inv.assetCode} · memo ${inv.memo}`),
        );
        a.append(left, el("span", `pill ${status}`, inv.label));
        const li = el("li");
        li.append(a);
        return li;
      }),
    );
    $("demoNote").textContent =
      "Demo invoices settle in testnet USDC from a stand-in issuer we control, " +
      "because canonical testnet USDC only comes from Circle's browser faucet. " +
      "The wrong-issuer invoice was paid with look-alike USDC on purpose.";
  } catch {
    $("demoNote").textContent = "Demo data not seeded yet. Run: npm run seed";
  }
}

// ---- Proof page ----
let currentInvoice = null;
let lastResult = null;

function copyButton(label, value) {
  const btn = el("button", "copy-btn", label);
  btn.type = "button";
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Copy failed";
    }
    setTimeout(() => (btn.textContent = label), 1600);
  });
  return btn;
}

function renderPayerPanel(invoice) {
  const panel = $("payerPanel");
  panel.replaceChildren();
  const rows = [
    ["Pay to", invoice.recipient],
    ["Amount", `${fmt(invoice.amount)} ${invoice.assetCode}`],
    ["Asset issuer", invoice.issuer],
    ["Memo (required, text)", invoice.memo],
  ];
  for (const [label, value] of rows) {
    const row = el("div", "pay-row");
    const text = el("span");
    text.append(el("strong", null, `${label}: `), el("span", "mono", value));
    row.append(text, copyButton("Copy", value));
    panel.append(row);
  }
  const sep7 = el("a", "sep7-link", "Open in a Stellar wallet (SEP-7)");
  sep7.href = buildSep7Link(invoice);
  panel.append(sep7);
  // QR of the same SEP-7 link, generated locally in the page (vendored
  // encoder, no network): scan with a Stellar wallet to pre-fill payment.
  try {
    const figure = el("figure", "qr-figure");
    const img = document.createElement("img");
    img.src = qrDataUri(buildSep7Link(invoice), { size: 220 });
    img.alt = "QR code encoding the SEP-7 payment link for this invoice";
    img.width = 220;
    img.height = 220;
    figure.append(
      img,
      el("figcaption", "hint", "Scan with a Stellar wallet — amount, issuer and memo are pre-filled."),
    );
    panel.append(figure);
  } catch {
    panel.append(el("p", "hint", "QR code unavailable for this link; use the copy fields above."));
  }
  if (invoice.sigEd) panel.append(edSignaturePanel(invoice));
  if (invoice.sig) panel.append(signaturePanel(invoice));
  panel.append(
    el(
      "p",
      "hint",
      "Send the exact amount with the exact text memo, or this page cannot " +
        "match your payment. Part-payments add up; re-check after paying.",
    ),
  );
}

// Signed-link check: the payer enters the shared secret the creator
// gave them out-of-band. Until it verifies, the page says so plainly —
// a signature nobody checked is decoration, not proof.
function signaturePanel(invoice) {
  const box = el("div", "sig-box");
  const status = el(
    "p", "hint",
    "This link is signed. Enter the secret the sender gave you to verify " +
      "the amount, recipient, issuer and memo were not edited.",
  );
  const input = document.createElement("input");
  input.type = "password";
  input.placeholder = "Shared signing secret";
  input.autocomplete = "off";
  const btn = el("button", "copy-btn", "Verify signature");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const ok = await verifyInvoiceSignature(invoice, input.value);
      status.textContent = ok
        ? "Signature verified: this invoice is exactly as the signer made it."
        : "Signature does NOT match. Do not pay from this link — ask the sender for a fresh one.";
      box.className = ok ? "sig-box sig-ok" : "sig-box sig-bad";
    } catch (err) {
      status.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
  const row = el("div", "sig-row");
  row.append(input, btn);
  box.append(el("strong", null, "Signed invoice link"), status, row);
  return box;
}

// Ed25519-signed link: verification needs no secret — the signer's public
// address is in the link — so it runs automatically and says plainly
// whether this invoice is exactly as that account signed it.
function edSignaturePanel(invoice) {
  const box = el("div", "sig-box");
  const status = el("p", "hint", "Verifying signature…");
  box.append(
    el("strong", null, "Signed by a Stellar account"),
    el("p", "hint", `Signer: ${invoice.signer}`),
    status,
  );
  verifyInvoiceEd25519(invoice).then((ok) => {
    status.textContent = ok
      ? "Signature verified: amount, recipient, issuer, memo and network " +
        "are exactly as this account signed them. Check the signer is " +
        "who you expect before paying."
      : "Signature does NOT match. Do not pay from this link — ask the " +
        "sender for a fresh one.";
    box.className = ok ? "sig-box sig-ok" : "sig-box sig-bad";
  }).catch(() => {
    status.textContent = "Signature could not be checked in this browser.";
  });
  return box;
}

async function renderProof(invoice) {
  currentInvoice = invoice;
  $("homeView").hidden = true;
  $("proofView").hidden = false;
  $("pId").textContent = invoice.id || invoice.memo;
  $("pAmount").textContent = fmt(invoice.amount);
  $("pUnit").textContent = invoice.assetCode;
  $("pNote").textContent = invoice.note || "";
  $("pRecipient").textContent = invoice.recipient;
  $("pIssuer").textContent = `${invoice.issuer} (${issuerLabel(invoice.issuer)})`;
  $("pMemo").textContent = invoice.memo;
  $("netBadge").textContent = NETWORKS[invoice.network].label;
  $("pNetwork").textContent =
    invoice.network === "mainnet"
      ? "Stellar mainnet — real funds"
      : "Stellar testnet — test funds, no value";
  $("pDueRow").hidden = !invoice.due;
  $("pDue").textContent = invoice.due || "";
  renderPayerPanel(invoice);
  checkReadiness(invoice);
  await check();
}

async function checkReadiness(invoice) {
  const box = $("pReadiness");
  box.hidden = false;
  box.className = "readiness";
  box.textContent = "Checking whether the recipient can receive this asset…";
  try {
    const r = await fetchRecipientReadiness(invoice);
    if (currentInvoice !== invoice) return; // navigated away meanwhile
    box.className = r.ready ? "readiness" : "readiness not-ready";
    box.textContent = (r.ready ? "Recipient ready. " : "Recipient not ready. ") + r.message;
  } catch {
    if (currentInvoice !== invoice) return;
    box.textContent = "Recipient readiness could not be checked (Horizon unreachable).";
  }
}

async function check() {
  if (!currentInvoice) return;
  const stamp = $("pStamp");
  const code = currentInvoice.assetCode;
  stamp.textContent = "Checking…";
  stamp.className = "stamp unpaid";
  $("recheck").disabled = true;
  try {
    const result = await verifyInvoice(currentInvoice);
    lastResult = result;
    stamp.textContent = STATUS_LABEL[result.status] + (result.overdue ? " · Overdue" : "");
    recordEvent("proof-checked", { status: result.status, network: result.network });
    stamp.className = `stamp ${result.status}`;
    $("pReceived").textContent = `${formatStroops(result.receivedStroops)} ${code}`;
    $("pRemaining").textContent =
      result.status === "overpaid"
        ? `0 ${code} (${formatStroops(result.excessStroops)} extra)`
        : `${formatStroops(result.remainingStroops)} ${code}`;

    const warning = $("pWarning");
    warning.replaceChildren();
    if (result.wrongIssuer.length) {
      const total = result.wrongIssuer.reduce(
        (s, p) => s + BigInt(p.amountStroops ?? parseStroops(p.amount) ?? 0n), 0n);
      warning.hidden = false;
      warning.append(
        el("strong", null, `Look-alike ${code} spotted. `),
        document.createTextNode(
          `${formatStroops(total)} ${code} arrived with this memo, but from issuer ` +
            `${short(result.wrongIssuer[0].issuer)}, not the issuer this ` +
            `invoice checks. It does not count toward the bill.`,
        ),
      );
    } else if (result.wrongAsset.length) {
      warning.hidden = false;
      warning.textContent =
        "A payment with this memo arrived in a different asset. It does not count toward the bill.";
    } else {
      warning.hidden = true;
    }

    $("pCounted").replaceChildren(
      ...result.counted.map((p) => {
        const li = el("li");
        const left = el("span");
        left.append(
          el("strong", null,
            `${formatStroops(p.amountStroops ?? parseStroops(p.amount) ?? 0n)} ${code} `),
          document.createTextNode("from "),
          el("span", "mono", short(p.from)),
          el("br"),
          el("span", "hint", new Date(p.createdAt).toLocaleString()),
        );
        const link = el("a", null, "View transaction");
        link.href = `${NETWORKS[currentInvoice.network].explorer}/tx/${p.hash}`;
        link.target = "_blank";
        link.rel = "noreferrer";
        li.append(left, link);
        return li;
      }),
    );
    $("pNone").hidden = result.counted.length > 0;
    $("pNone").textContent =
      `No matching payment on ${result.network} yet. Pay the address above ` +
      "with the exact memo, then re-check.";
    $("pChecked").textContent =
      `Checked against Horizon ${result.network} at ${new Date(result.checkedAt).toLocaleTimeString()} ` +
      `(${result.paymentsChecked} payments across ${result.pagesChecked} page${result.pagesChecked === 1 ? "" : "s"}). ` +
      (result.truncated
        ? "This account has more payment history than was read, so an older payment may be missed — treat \"unpaid\" with care. "
        : "") +
      `Anyone with this link sees the same proof.`;
  } catch (err) {
    stamp.textContent = "Check failed";
    stamp.className = "stamp unpaid";
    $("pChecked").textContent = `Could not reach Horizon (${err.message}). Try re-checking.`;
  } finally {
    $("recheck").disabled = false;
  }
}

$("recheck").addEventListener("click", check);
const receiptBtn = document.createElement("button");
receiptBtn.type = "button";
receiptBtn.textContent = "Download proof receipt (JSON)";
receiptBtn.addEventListener("click", () => {
  if (!currentInvoice || !lastResult) return;
  const receipt = buildProofReceipt(currentInvoice, lastResult);
  const url = URL.createObjectURL(new Blob(
    [JSON.stringify(receipt, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `quaymark-receipt-${currentInvoice.id}.json`;
  recordEvent("receipt-downloaded", { network: currentInvoice.network });
  a.click();
  URL.revokeObjectURL(url);
});
$("copyLink").after(receiptBtn);
$("copyLink").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $("copyLink").textContent = "Copied";
  } catch { $("copyLink").textContent = "Copy failed — copy the address bar"; }
  setTimeout(() => ($("copyLink").textContent = "Copy proof link"), 1600);
});
$("copyShare")?.addEventListener("click", async () => {
  if (!currentInvoice) return;
  try {
    await navigator.clipboard.writeText(buildShareMessage(currentInvoice, location.href));
    $("copyShare").textContent = "Copied";
  } catch { $("copyShare").textContent = "Copy failed"; }
  setTimeout(() => ($("copyShare").textContent = "Copy share message"), 1600);
});

function route() {
  const match = location.hash.match(/^#i=(.+)$/);
  if (match) {
    try {
      renderProof(decodeInvoice(match[1]));
      return;
    } catch (err) {
      // A damaged or crafted link gets a plain error, never a half-proof.
      $("homeView").hidden = true;
      $("proofView").hidden = false;
      $("pId").textContent = "—";
      $("pAmount").textContent = "—";
      $("pUnit").textContent = "";
      $("pNote").textContent = err.message;
      $("pStamp").textContent = "Invalid link";
      $("pStamp").className = "stamp wrong-issuer";
      currentInvoice = null;
      lastResult = null;
      $("payerPanel").replaceChildren();
      $("pCounted").replaceChildren();
      $("pWarning").hidden = true;
      $("pReadiness").hidden = true;
      $("pDueRow").hidden = true;
      $("pRecipient").textContent = $("pIssuer").textContent =
        $("pMemo").textContent = $("pNetwork").textContent = "—";
      $("pReceived").textContent = $("pRemaining").textContent = "—";
      $("pNone").hidden = true;
      $("pChecked").textContent =
        "Ask the sender for a fresh invoice link. Nothing was checked.";
      return;
    }
  }
  $("proofView").hidden = true;
  $("homeView").hidden = false;
}

window.addEventListener("hashchange", route);
loadDemo();
route();
