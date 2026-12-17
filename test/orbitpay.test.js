import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PROJECT_ROOT, loadDeployment, loadLocalKeys, loadSampleReceipts } from "../src/config.js";
import { estimateAgentBudget } from "../src/inspector.js";
import { createOrbitPayApp } from "../src/server.js";

test("estimateAgentBudget computes Charge vs Channel fees accurately", () => {
  const res = estimateAgentBudget({
    callsPerDay: 250,
    pricePerCall: 0.01,
    feeStroops: 100,
    channelAmortizationFactor: 25,
  });
  assert.equal(res.chargeModel.dailyAssetSpend, 2.5);
  assert.equal(res.chargeModel.txsPerDay, 250);
  assert.equal(res.channelModel.txsPerDay, 10);
  assert.equal(res.channelModel.feeSavingsPercent, 96);
});

test("HTTP server exposes discovery manifest, facilitator, and 402 challenges for MPP & x402", async () => {
  const deployment = loadDeployment(PROJECT_ROOT);
  const keys = loadLocalKeys(PROJECT_ROOT);
  const { app } = createOrbitPayApp({ deployment, keys });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, "tollbooth-402");
    assert.equal(health.network, "stellar:testnet");
    assert.deepEqual(health.protocols, ["mpp/stellar-charge", "x402/stellar-exact"]);

    const manifestRes = await fetch(`${baseUrl}/.well-known/agent-payments.json`);
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.equal(manifest.contracts.orbitSacId, deployment.contracts.orbitSacId);
    assert.equal(manifest.protocols.x402.feeSponsored, true);

    const facRes = await fetch(`${baseUrl}/facilitator/supported`);
    assert.equal(facRes.status, 200);
    const fac = await facRes.json();
    assert.ok(Array.isArray(fac.kinds));
    assert.ok(fac.kinds.some((k) => k.network === "stellar:testnet" && k.scheme === "exact"));

    const mpp402 = await fetch(`${baseUrl}/api/mpp/account/${deployment.accounts.merchant}`);
    assert.equal(mpp402.status, 402);
    const wwwAuth = mpp402.headers.get("www-authenticate") || "";
    assert.ok(wwwAuth.startsWith("Payment "), `Expected MPP Payment challenge, got: ${wwwAuth}`);

    const x402Challenge = await fetch(`${baseUrl}/api/x402/tx/${deployment.transactions.sacDeployTxHash}`);
    assert.equal(x402Challenge.status, 402);
    assert.ok(
      Boolean(x402Challenge.headers.get("payment-required")),
      "Expected PAYMENT-REQUIRED header on unpaid x402 route"
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("tracked files contain zero Stellar S-secret keys", () => {
  const filesToScan = [
    "package.json",
    "index.html",
    "deployment.testnet.json",
    "sample-receipts.json",
    "scripts/setup-testnet.mjs",
    "src/config.js",
    "src/inspector.js",
    "src/facilitator.js",
    "src/server.js",
    "src/demo-agent.js",
    "test/orbitpay.test.js",
  ];
  const secretRegex = /\bS[A-Z2-7]{55}\b/g;
  for (const rel of filesToScan) {
    const abs = path.join(PROJECT_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const matches = text.match(secretRegex);
    assert.equal(matches, null, `Secret key leaked in ${rel}`);
  }
});

test(
  "live Horizon Testnet verification of SAC deploy and settled MPP + x402 transactions",
  { skip: process.env.ORBITPAY_LIVE_TEST !== "1" },
  async () => {
    const deployment = loadDeployment(PROJECT_ROOT);
    const receipts = loadSampleReceipts(PROJECT_ROOT);
    assert.ok(receipts.length >= 2, "Expected settled MPP and x402 receipts in sample-receipts.json");

    const hashes = [
      deployment.transactions.trustlineTxHash,
      deployment.transactions.sacDeployTxHash,
      ...receipts.map((r) => r.transactionHash),
    ].filter(Boolean);

    for (const hash of hashes) {
      const res = await fetch(`${deployment.horizonUrl}/transactions/${hash}`);
      assert.equal(res.status, 200, `Expected Horizon 200 for tx ${hash}`);
      const tx = await res.json();
      assert.equal(tx.successful, true, `Expected tx ${hash} successful=true`);
    }
  }
);
