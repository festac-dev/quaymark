import {
  TESTNET_USDC_ISSUER,
  verifyInvoice,
  encodeInvoice,
  decodeInvoice,
  isStellarAddress,
} from "./verify.mjs";

const $ = (id) => document.getElementById(id);
const short = (addr) => `${addr.slice(0, 6)}…${addr.slice(-6)}`;
const fmt = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 7 });

const STATUS_LABEL = {
  paid: "Paid",
  "part-paid": "Part-paid",
  overpaid: "Overpaid",
  "wrong-issuer": "Wrong issuer",
  unpaid: "Unpaid",
};

function invoiceLink(invoice) {
  return `${location.pathname}#i=${encodeInvoice(invoice)}`;
}

// ---- Create form ----
const form = $("createForm");
form.elements.issuer.value = TESTNET_USDC_ISSUER;
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const recipient = String(data.get("recipient")).trim();
  const issuer = String(data.get("issuer")).trim() || TESTNET_USDC_ISSUER;
  const amount = Number(data.get("amount"));
  const memo = String(data.get("memo")).trim();
  const error = $("formError");

  const fail = (msg) => {
    error.textContent = msg;
    error.hidden = false;
  };
  if (!isStellarAddress(recipient)) return fail("That recipient address does not look like a Stellar address (starts with G, 56 characters).");
  if (!isStellarAddress(issuer)) return fail("That issuer address does not look like a Stellar address.");
  if (!(amount > 0)) return fail("Enter an amount above zero.");
  if (!memo) return fail("Give the invoice a memo reference. The payer has to include it.");
  error.hidden = true;

  const invoice = {
    id: memo,
    recipient,
    amount,
    assetCode: "USDC",
    issuer,
    memo,
    note: String(data.get("note") || "").trim(),
  };
  location.hash = `i=${encodeInvoice(invoice)}`;
});

// ---- Demo list ----
async function loadDemo() {
  try {
    const demo = await (await fetch("demo.json")).json();
    $("demoList").innerHTML = demo.invoices
      .map((inv) => {
        const status = inv.label.toLowerCase().replace(" ", "-").replace("-in-full", "");
        const key = status === "paid" ? "paid" : status;
        return `<li><a href="${invoiceLink(inv)}">
          <span><span class="demo-id">${inv.id}</span>
          <span class="demo-sub">${fmt(inv.amount)} USDC · memo ${inv.memo}</span></span>
          <span class="pill ${key}">${inv.label}</span></a></li>`;
      })
      .join("");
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

async function renderProof(invoice) {
  currentInvoice = invoice;
  $("homeView").hidden = true;
  $("proofView").hidden = false;
  $("pId").textContent = invoice.id || invoice.memo;
  $("pAmount").textContent = fmt(invoice.amount);
  $("pNote").textContent = invoice.note || "";
  $("pRecipient").textContent = invoice.recipient;
  $("pIssuer").textContent =
    invoice.issuer +
    (invoice.issuer === TESTNET_USDC_ISSUER ? " (canonical testnet USDC)" : " (stand-in demo issuer)");
  $("pMemo").textContent = invoice.memo;
  await check();
}

async function check() {
  const stamp = $("pStamp");
  stamp.textContent = "Checking…";
  stamp.className = "stamp unpaid";
  $("recheck").disabled = true;
  try {
    const result = await verifyInvoice(currentInvoice);
    stamp.textContent = STATUS_LABEL[result.status];
    stamp.className = `stamp ${result.status}`;
    $("pReceived").textContent = `${fmt(result.received)} USDC`;
    $("pRemaining").textContent =
      result.status === "overpaid"
        ? `0 USDC (${fmt(result.excess)} extra)`
        : `${fmt(result.remaining)} USDC`;

    const warning = $("pWarning");
    if (result.wrongIssuer.length) {
      const total = result.wrongIssuer.reduce((s, p) => s + p.amount, 0);
      warning.hidden = false;
      warning.innerHTML =
        `<strong>Look-alike USDC spotted.</strong> ${fmt(total)} USDC arrived with this ` +
        `memo, but from issuer <span class="mono">${short(result.wrongIssuer[0].issuer)}</span>, ` +
        `not the issuer this invoice checks. It does not count toward the bill.`;
    } else if (result.wrongAsset.length) {
      warning.hidden = false;
      warning.textContent =
        "A payment with this memo arrived in a different asset. It does not count toward the bill.";
    } else {
      warning.hidden = true;
    }

    $("pCounted").innerHTML = result.counted
      .map(
        (p) => `<li>
          <span><strong>${fmt(p.amount)} USDC</strong> from <span class="mono">${short(p.from)}</span><br>
          <span class="hint">${new Date(p.createdAt).toLocaleString()}</span></span>
          <a href="https://stellar.expert/explorer/testnet/tx/${p.hash}" target="_blank" rel="noreferrer">View transaction</a>
        </li>`,
      )
      .join("");
    $("pNone").hidden = result.counted.length > 0;
    $("pChecked").textContent =
      `Checked against Horizon testnet at ${new Date(result.checkedAt).toLocaleTimeString()}. ` +
      `Anyone with this link sees the same proof.`;
  } catch (err) {
    stamp.textContent = "Check failed";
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
    } catch {
      /* fall through to home */
    }
  }
  $("proofView").hidden = true;
  $("homeView").hidden = false;
}

window.addEventListener("hashchange", route);
loadDemo();
route();
