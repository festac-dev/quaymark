import {
  TESTNET_USDC_ISSUER,
  verifyInvoice,
  encodeInvoice,
  decodeInvoice,
  validateInvoice,
  issuerLabel,
  buildSep7Link,
} from "./verify.mjs";

const $ = (id) => document.getElementById(id);
const short = (addr) => `${String(addr).slice(0, 6)}…${String(addr).slice(-6)}`;
const fmt = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 7 });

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

// ---- Create form ----
const form = $("createForm");
form.elements.issuer.value = TESTNET_USDC_ISSUER;
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const memo = String(data.get("memo") || "").trim();
  const checked = validateInvoice({
    id: memo,
    recipient: String(data.get("recipient") || "").trim(),
    amount: Number(data.get("amount")),
    assetCode: "USDC",
    issuer: String(data.get("issuer") || "").trim() || TESTNET_USDC_ISSUER,
    memo,
    note: String(data.get("note") || "").trim(),
  });
  const error = $("formError");
  if (!checked.ok) {
    error.textContent = checked.error;
    error.hidden = false;
    return;
  }
  error.hidden = true;
  location.hash = `i=${encodeInvoice(checked.invoice)}`;
});

// ---- Demo list ----
async function loadDemo() {
  try {
    const demo = await (await fetch("demo.json")).json();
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
  panel.append(
    el(
      "p",
      "hint",
      "Send the exact amount with the exact text memo, or this page cannot " +
        "match your payment. Part-payments add up; re-check after paying.",
    ),
  );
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
  renderPayerPanel(invoice);
  await check();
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
    stamp.textContent = STATUS_LABEL[result.status];
    stamp.className = `stamp ${result.status}`;
    $("pReceived").textContent = `${fmt(result.received)} ${code}`;
    $("pRemaining").textContent =
      result.status === "overpaid"
        ? `0 ${code} (${fmt(result.excess)} extra)`
        : `${fmt(result.remaining)} ${code}`;

    const warning = $("pWarning");
    warning.replaceChildren();
    if (result.wrongIssuer.length) {
      const total = result.wrongIssuer.reduce((s, p) => s + p.amount, 0);
      warning.hidden = false;
      warning.append(
        el("strong", null, `Look-alike ${code} spotted. `),
        document.createTextNode(
          `${fmt(total)} ${code} arrived with this memo, but from issuer ` +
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
          el("strong", null, `${fmt(p.amount)} ${code} `),
          document.createTextNode("from "),
          el("span", "mono", short(p.from)),
          el("br"),
          el("span", "hint", new Date(p.createdAt).toLocaleString()),
        );
        const link = el("a", null, "View transaction");
        link.href = `https://stellar.expert/explorer/testnet/tx/${p.hash}`;
        link.target = "_blank";
        link.rel = "noreferrer";
        li.append(left, link);
        return li;
      }),
    );
    $("pNone").hidden = result.counted.length > 0;
    $("pChecked").textContent =
      `Checked against Horizon testnet at ${new Date(result.checkedAt).toLocaleTimeString()}. ` +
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
$("copyLink").addEventListener("click", async () => {
  await navigator.clipboard.writeText(location.href);
  $("copyLink").textContent = "Copied";
  setTimeout(() => ($("copyLink").textContent = "Copy proof link"), 1600);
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
