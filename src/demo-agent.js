import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { Mppx as MppxClient, stellar as stellarMppClient } from "@stellar/mpp/charge/client";
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarClient } from "@x402/stellar/exact/client";
import { PROJECT_ROOT, loadDeployment, loadLocalKeys } from "./config.js";
import { createOrbitPayApp } from "./server.js";

/**
 * Decodes Stellar MPP Payment-Receipt header when present (base64url JSON per mppx spec).
 */
function decodeMppReceipt(headerValue) {
  if (!headerValue) return null;
  try {
    return JSON.parse(Buffer.from(headerValue, "base64url").toString("utf8"));
  } catch {
    return { raw: headerValue };
  }
}

async function runLiveDemo() {
  const deployment = loadDeployment(PROJECT_ROOT);
  const keys = loadLocalKeys(PROJECT_ROOT);

  if (!keys.agentPayer || !keys.facilitator) {
    throw new Error("Missing .testnet-keys.json secrets. Run npm run setup:testnet first.");
  }

  const { app } = createOrbitPayApp({ deployment, keys });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n[Tollbooth 402 Demo Server] Started at ${baseUrl}`);

  const receipts = [];

  try {
    // ------------------------------------------------------------------
    // Flow 1: MPP (Machine Payments Protocol) Paid Account Forensic Audit
    // ------------------------------------------------------------------
    const mppTargetUrl = `${baseUrl}/api/mpp/account/${deployment.accounts.merchant}`;
    console.log(`\n=== [Flow 1: Stellar MPP Charge] GET ${mppTargetUrl} ===`);

    const probeMpp = await fetch(mppTargetUrl);
    console.log(`[MPP Step 1] Unpaid request -> HTTP ${probeMpp.status}`);
    const wwwAuth = probeMpp.headers.get("www-authenticate") || "";
    console.log(`[MPP Step 1] WWW-Authenticate challenge prefix: ${wwwAuth.slice(0, 72)}...`);

    const agentKp = Keypair.fromSecret(keys.agentPayer);
    const mppEvents = [];
    const mppClient = MppxClient.create({
      polyfill: false,
      methods: [
        stellarMppClient.charge({
          keypair: agentKp,
          mode: "pull",
          rpcUrl: deployment.sorobanRpcUrl,
          onProgress: (ev) => mppEvents.push(ev.type),
        }),
      ],
    });

    const mppStart = Date.now();
    const mppRes = await mppClient.fetch(mppTargetUrl);
    const mppElapsedMs = Date.now() - mppStart;
    if (!mppRes.ok) {
      const errBody = await mppRes.text();
      throw new Error(`MPP paid request failed (${mppRes.status}): ${errBody}`);
    }
    const mppBody = await mppRes.json();
    const mppReceiptHeader = mppRes.headers.get("payment-receipt");
    const mppReceipt = decodeMppReceipt(mppReceiptHeader);

    console.log(`[MPP Step 2] Settled in ${mppElapsedMs}ms -> HTTP ${mppRes.status}`);
    console.log(`[MPP Step 2] Events: ${mppEvents.join(" -> ")}`);
    console.log(`[MPP Step 2] Tx Hash: ${mppReceipt?.reference || "n/a"}`);
    console.log(
      `[MPP Step 2] Audited Merchant Balances: ${mppBody.balances
        .map((b) => `${b.assetCode}=${b.balance}`)
        .join(", ")}`
    );

    receipts.push({
      protocol: "MPP (stellar/charge)",
      endpoint: `/api/mpp/account/${deployment.accounts.merchant}`,
      amountDisplay: "0.05 ORBIT",
      assetContractId: deployment.contracts.orbitSacId,
      payer: deployment.accounts.agentPayer,
      recipient: deployment.accounts.merchant,
      feeSponsor: null,
      transactionHash: mppReceipt?.reference || null,
      explorerUrl: mppReceipt?.reference
        ? `https://stellar.expert/explorer/testnet/tx/${mppReceipt.reference}`
        : null,
      latencyMs: mppElapsedMs,
      lifecycleEvents: mppEvents,
      settledAt: mppReceipt?.timestamp || new Date().toISOString(),
      responseSummary: {
        address: mppBody.address,
        xlmBalance: mppBody.xlmBalance,
        balances: mppBody.balances,
        riskFlags: mppBody.riskFlags,
      },
    });

    // ------------------------------------------------------------------
    // Flow 2: x402 Paid Stellar Transaction & Soroban Event Forensics
    // ------------------------------------------------------------------
    const targetTxHash = deployment.transactions.sacDeployTxHash;
    const x402TargetUrl = `${baseUrl}/api/x402/tx/${targetTxHash}`;
    console.log(`\n=== [Flow 2: x402 ExactStellarScheme] GET ${x402TargetUrl} ===`);

    const probeX402 = await fetch(x402TargetUrl);
    console.log(`[x402 Step 1] Unpaid request -> HTTP ${probeX402.status}`);
    const payReqHeader = probeX402.headers.get("payment-required");
    console.log(
      `[x402 Step 1] PAYMENT-REQUIRED header present: ${Boolean(payReqHeader)} (len=${
        payReqHeader?.length || 0
      })`
    );

    const x402Signer = createEd25519Signer(keys.agentPayer, deployment.network);
    const coreClient = new x402Client()
      .register(
        deployment.network,
        new ExactStellarClient(x402Signer, {
          url: deployment.sorobanRpcUrl,
          horizonUrl: deployment.horizonUrl,
        })
      )
      .setSpendControls({
        allowedAssets: [
          {
            network: deployment.network,
            asset: deployment.contracts.orbitSacId,
            maxAmountPerPayment: "1000000",
          },
        ],
      });
    const fetchWithPayment = wrapFetchWithPayment(fetch, coreClient);

    const x402Start = Date.now();
    const x402Res = await fetchWithPayment(x402TargetUrl);
    const x402ElapsedMs = Date.now() - x402Start;
    if (!x402Res.ok) {
      const errBody = await x402Res.text();
      throw new Error(`x402 paid request failed (${x402Res.status}): ${errBody}`);
    }
    const x402Body = await x402Res.json();
    const payRespHeader = x402Res.headers.get("payment-response");
    const x402Receipt = payRespHeader ? decodePaymentResponseHeader(payRespHeader) : null;

    console.log(`[x402 Step 2] Settled in ${x402ElapsedMs}ms -> HTTP ${x402Res.status}`);
    console.log(`[x402 Step 2] Tx Hash: ${x402Receipt?.transaction || "n/a"}`);
    console.log(
      `[x402 Step 2] Forensics Output: ledger=${x402Body.ledger}, successful=${x402Body.successful}, ops=${x402Body.operationCount}, sorobanStatus=${x402Body.sorobanStatus}`
    );

    receipts.push({
      protocol: "x402 (stellar:testnet/exact)",
      endpoint: `/api/x402/tx/${targetTxHash}`,
      amountDisplay: "0.01 ORBIT",
      assetContractId: deployment.contracts.orbitSacId,
      payer: x402Receipt?.payer || deployment.accounts.agentPayer,
      recipient: deployment.accounts.merchant,
      feeSponsor: deployment.accounts.facilitator,
      transactionHash: x402Receipt?.transaction || null,
      explorerUrl: x402Receipt?.transaction
        ? `https://stellar.expert/explorer/testnet/tx/${x402Receipt.transaction}`
        : null,
      latencyMs: x402ElapsedMs,
      settledAt: new Date().toISOString(),
      responseSummary: {
        auditedTxHash: x402Body.hash,
        ledger: x402Body.ledger,
        successful: x402Body.successful,
        feeChargedStroops: x402Body.feeChargedStroops,
        sorobanStatus: x402Body.sorobanStatus,
      },
    });

    const outPath = path.join(PROJECT_ROOT, "sample-receipts.json");
    fs.writeFileSync(outPath, JSON.stringify(receipts, null, 2), "utf8");
    console.log(`\n[Tollbooth 402 Demo Complete] Saved ${receipts.length} verified receipts to ${outPath}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runLiveDemo().catch((err) => {
  console.error("Live demo error:", err);
  process.exit(1);
});
