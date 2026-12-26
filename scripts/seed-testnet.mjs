// Seeds real Stellar testnet transactions for the Quaymark demo.
//
// The canonical testnet USDC issuer (GBBD47IF...FLA5) only distributes
// through Circle's faucet, which needs a human in a browser. So the demo
// uses a clearly-labelled stand-in issuer we control on testnet, plus a
// second look-alike issuer to prove the wrong-issuer check. Every hash
// written to demo.json is a real testnet transaction. No mainnet funds,
// no custody: Quaymark itself never holds keys.
//
// Secrets for the throwaway demo accounts go to .local-secrets.json
// (gitignored) so the seed can be re-run. They control testnet play money.

import {
  Keypair,
  Networks,
  TransactionBuilder,
  Operation,
  Asset,
  Memo,
  Horizon,
  BASE_FEE,
} from "@stellar/stellar-sdk";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = new Horizon.Server("https://horizon-testnet.stellar.org");
const secretsPath = join(root, ".local-secrets.json");

async function friendbot(publicKey) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${publicKey}`);
  if (!res.ok) throw new Error(`friendbot ${res.status} for ${publicKey}`);
}

async function submit(keypair, build) {
  const account = await server.loadAccount(keypair.publicKey());
  const tx = build(
    new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    }),
  )
    .setTimeout(60)
    .build();
  tx.sign(keypair);
  const result = await server.submitTransaction(tx);
  return result.hash;
}

const roles = ["demoIssuer", "lookalikeIssuer", "payer", "recipient"];
let keys;
if (existsSync(secretsPath)) {
  const saved = JSON.parse(readFileSync(secretsPath, "utf8"));
  keys = Object.fromEntries(roles.map((r) => [r, Keypair.fromSecret(saved[r])]));
  console.log("Reusing demo accounts from .local-secrets.json");
} else {
  keys = Object.fromEntries(roles.map((r) => [r, Keypair.random()]));
  writeFileSync(
    secretsPath,
    JSON.stringify(
      Object.fromEntries(roles.map((r) => [r, keys[r].secret()])),
      null,
      2,
    ),
  );
  for (const r of roles) {
    await friendbot(keys[r].publicKey());
    console.log(`funded ${r} ${keys[r].publicKey()}`);
  }
}

const demoUSDC = new Asset("USDC", keys.demoIssuer.publicKey());
const lookalikeUSDC = new Asset("USDC", keys.lookalikeIssuer.publicKey());

// Trustlines: payer and recipient accept both flavours of "USDC".
for (const who of ["payer", "recipient"]) {
  for (const asset of [demoUSDC, lookalikeUSDC]) {
    try {
      const hash = await submit(keys[who], (b) =>
        b.addOperation(Operation.changeTrust({ asset })),
      );
      console.log(`trustline ${who} -> ${asset.issuer.slice(0, 8)} ${hash}`);
    } catch (e) {
      console.log(`trustline ${who} already set or failed: ${e.message}`);
    }
  }
}

// Issue demo balances to the payer.
for (const [issuer, asset] of [
  ["demoIssuer", demoUSDC],
  ["lookalikeIssuer", lookalikeUSDC],
]) {
  const hash = await submit(keys[issuer], (b) =>
    b.addOperation(
      Operation.payment({
        destination: keys.payer.publicKey(),
        asset,
        amount: "500",
      }),
    ),
  );
  console.log(`issued 500 ${issuer} USDC to payer ${hash}`);
}

// The four invoice scenarios, each tied to its memo/reference.
const scenarios = [
  { id: "QM-DEMO-001", label: "Paid in full", status: "paid", due: "25", pay: "25", asset: demoUSDC },
  { id: "QM-DEMO-002", label: "Part-paid", status: "part-paid", due: "25", pay: "10", asset: demoUSDC },
  { id: "QM-DEMO-003", label: "Overpaid", status: "overpaid", due: "25", pay: "30", asset: demoUSDC },
  { id: "QM-DEMO-004", label: "Wrong issuer", status: "wrong-issuer", due: "25", pay: "25", asset: lookalikeUSDC },
  { id: "QM-DEMO-005", label: "Unpaid", status: "unpaid", due: "25", pay: null, asset: demoUSDC },
];

const invoices = [];
for (const s of scenarios) {
  let hash = null;
  if (s.pay) {
    hash = await submit(keys.payer, (b) =>
      b
        .addOperation(
          Operation.payment({
            destination: keys.recipient.publicKey(),
            asset: s.asset,
            amount: s.pay,
          }),
        )
        .addMemo(Memo.text(s.id)),
    );
    console.log(`${s.id} paid ${s.pay} (${s.label}) ${hash}`);
  }
  invoices.push({
    id: s.id,
    label: s.label,
    status: s.status,
    recipient: keys.recipient.publicKey(),
    amount: Number(s.due),
    assetCode: "USDC",
    issuer: keys.demoIssuer.publicKey(),
    memo: s.id,
    paymentHash: hash,
  });
}

const demo = {
  network: "testnet",
  horizon: "https://horizon-testnet.stellar.org",
  note:
    "Demo invoices settle in testnet USDC issued by a stand-in issuer we control, because canonical testnet USDC is only distributed via Circle's browser faucet. The wrong-issuer invoice was paid with look-alike USDC from a second issuer. All hashes are real testnet transactions.",
  canonicalTestnetUsdcIssuer:
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  demoIssuer: keys.demoIssuer.publicKey(),
  lookalikeIssuer: keys.lookalikeIssuer.publicKey(),
  payer: keys.payer.publicKey(),
  recipient: keys.recipient.publicKey(),
  invoices,
  seededAt: new Date().toISOString(),
};
writeFileSync(join(root, "demo.json"), JSON.stringify(demo, null, 2));
console.log("Wrote demo.json");
