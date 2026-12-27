// Opt-in live verification (network, read-only, no keys, no funds):
//
//   node scripts/live-check.mjs           demo testnet + mainnet proof
//   node scripts/live-check.mjs --site    also report what the live
//                                         site is actually serving
//
// 1. The five demo invoices are re-checked against Horizon testnet and
//    must land in their labelled states.
// 2. Mainnet proof: a real, recent canonical-USDC payment with a text
//    memo is discovered on Horizon mainnet, an invoice is built around
//    exactly that payment, and verifyInvoice must settle it (paid, or
//    overpaid if the same memo was paid more than once) with that
//    transaction counted. This proves the mainnet path against real
//    funds movement without spending anything or holding a key.
// Exit code is non-zero if either check fails. --site never fails the
// run: it reports old-vs-current build markers honestly (the redeploy
// needs Vercel auth this script does not have).
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  verifyInvoice, MAINNET_USDC_ISSUER, NETWORKS,
} from "../verify.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const report = (ok, label, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? " — " + detail : ""}`);
  if (!ok) failures++;
};

const demo = JSON.parse(await readFile(join(root, "demo.json"), "utf8"));
for (const inv of demo.invoices) {
  try {
    const r = await verifyInvoice(inv);
    report(r.status === inv.status, `testnet demo ${inv.id}`,
      `expected ${inv.status}, got ${r.status}, received ${r.received} USDC, ` +
      `${r.paymentsChecked} payments / ${r.pagesChecked} page(s)`);
  } catch (err) {
    report(false, `testnet demo ${inv.id}`, err.message);
  }
}

async function discoverMainnetPayment() {
  let url = `${NETWORKS.mainnet.horizon}/payments?limit=200&order=desc&join=transactions`;
  for (let page = 0; page < 6 && url; page++) {
    const res = await fetch(url, { headers: { "user-agent": "quaymark/0.4 (+read-only live-check)" } });
    if (!res.ok) throw new Error(`Horizon mainnet returned ${res.status}`);
    const body = await res.json();
    for (const rec of body._embedded?.records || []) {
      const tx = rec.transaction || {};
      if (rec.type === "payment" && rec.asset_code === "USDC" &&
          rec.asset_issuer === MAINNET_USDC_ISSUER &&
          tx.memo_type === "text" && tx.memo && tx.successful === true) {
        return rec;
      }
    }
    url = body._links?.next?.href;
  }
  return null;
}

try {
  const rec = await discoverMainnetPayment();
  if (!rec) {
    report(false, "mainnet proof", "no canonical USDC text-memo payment in recent pages");
  } else {
    const invoice = {
      id: "LIVE-CHECK-MAINNET", recipient: rec.to, amount: rec.amount,
      assetCode: "USDC", issuer: MAINNET_USDC_ISSUER,
      memo: rec.transaction.memo, network: "mainnet",
    };
    const r = await verifyInvoice(invoice);
    const counted = r.counted.some((p) => p.hash === rec.transaction_hash);
    report(counted && (r.status === "paid" || r.status === "overpaid"),
      "mainnet proof (real USDC, read-only)",
      `${rec.amount} USDC to ${rec.to.slice(0, 6)}… memo ${JSON.stringify(rec.transaction.memo)} ` +
      `tx ${rec.transaction_hash.slice(0, 12)}… settled as ${r.status}, ` +
      `${r.paymentsChecked} payments checked${r.truncated ? " (history truncated)" : ""}`);
  }
} catch (err) {
  report(false, "mainnet proof", err.message);
}

if (process.argv.includes("--site")) {
  for (const site of ["https://quaymark.vercel.app", "https://quaymark.eyechainlabs.cv"]) {
    try {
      const res = await fetch(`${site}/app.js`);
      const body = await res.text();
      const current = body.includes("signaturePanel") && body.includes("NETWORKS");
      console.log(`SITE  ${site} app.js HTTP ${res.status}, ` +
        (current ? "current build (signing + mainnet markers present)"
                 : "OLD build (no signing/mainnet markers) — redeploy pending, see DEPLOY.md"));
    } catch (err) {
      console.log(`SITE  ${site} unreachable: ${err.message}`);
    }
  }
}

console.log(failures ? `\n${failures} live check(s) FAILED` : "\nAll live checks passed.");
process.exit(failures ? 1 : 0);
