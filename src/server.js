import path from "node:path";
import { stellar as stellarMppServer } from "@stellar/mpp/charge/server";
import { Mppx, Store } from "mppx/server";
import { x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { ExactStellarScheme as ExactStellarServer } from "@x402/stellar/exact/server";
import express from "express";
import {
  PRICING,
  PROJECT_ROOT,
  loadDeployment,
  loadLocalKeys,
  loadSampleReceipts,
} from "./config.js";
import { createOrbitFacilitator } from "./facilitator.js";
import { estimateAgentBudget, inspectAccount, inspectTransaction } from "./inspector.js";

/**
 * Builds the Express application uniting Stellar MPP and x402 agent payment endpoints,
 * self-hosted x402 facilitator routes, and live Stellar Testnet forensic tools.
 */
export function createOrbitPayApp(options = {}) {
  const rootDir = options.rootDir || PROJECT_ROOT;
  const deployment = options.deployment || loadDeployment(rootDir);
  const keys = options.keys || loadLocalKeys(rootDir);
  const network = deployment.network || "stellar:testnet";
  const orbitSacId = deployment.contracts.orbitSacId;
  const merchantPublicKey = deployment.accounts.merchant;

  const sessionReceipts = [];
  const sampleReceipts = loadSampleReceipts(rootDir);

  const recordReceipt = (entry) => {
    sessionReceipts.unshift(entry);
    if (sessionReceipts.length > 50) sessionReceipts.pop();
  };

  // 1. Self-hosted x402 facilitator (sponsors Soroban inclusion & resource fees)
  const facilitatorBundle = keys.facilitator
    ? createOrbitFacilitator({
        facilitatorSecret: keys.facilitator,
        network,
        sorobanRpcUrl: deployment.sorobanRpcUrl,
        horizonUrl: deployment.horizonUrl,
        onSettled: recordReceipt,
      })
    : null;

  // 2. MPP (Machine Payments Protocol) server handler in direct pull-mode
  // (avoids getLatestLedger() Protocol 29 XDR mismatch in @stellar/stellar-sdk v15)
  const mppx = Mppx.create({
    secretKey: keys.mppSecretKey,
    methods: [
      stellarMppServer.charge({
        recipient: merchantPublicKey,
        currency: orbitSacId,
        decimals: deployment.assets.decimals ?? 7,
        network,
        rpcUrl: deployment.sorobanRpcUrl,
        store: Store.memory(),
      }),
    ],
  });

  mppx.onPaymentSuccess(({ method, receipt, request }) => {
    recordReceipt({
      protocol: `${method.name}/${method.intent}`,
      network,
      asset: request?.currency || orbitSacId,
      amount: request?.amount || null,
      payTo: request?.recipient || merchantPublicKey,
      transaction: receipt?.reference || null,
      timestamp: receipt?.timestamp || new Date().toISOString(),
    });
  });

  // 3. x402 ResourceServer & routes
  const x402Server = new x402ResourceServer(facilitatorBundle?.clientAdapter).register(
    network,
    new ExactStellarServer()
  );

  const x402Routes = {
    "GET /api/x402/tx/:hash": {
      accepts: {
        scheme: "exact",
        network,
        payTo: merchantPublicKey,
        price: {
          amount: PRICING.x402TxForensicsStroops,
          asset: orbitSacId,
          extra: {
            name: deployment.assets.orbitCode,
            decimals: deployment.assets.decimals ?? 7,
            sponsoredBy: "Tollbooth 402 Self-Hosted Facilitator",
          },
        },
      },
      description: "Live Stellar Horizon + Soroban transaction & event forensics",
    },
  };

  const app = express();
  app.use(express.json());

  // Static files for local dashboard preview (never serve .testnet-keys.json!)
  app.get("/", (_req, res) => {
    res.sendFile(path.join(rootDir, "index.html"));
  });
  app.get("/deployment.testnet.json", (_req, res) => {
    res.json(deployment);
  });
  app.get("/sample-receipts.json", (_req, res) => {
    res.json(loadSampleReceipts(rootDir));
  });

  // Free machine-readable health & dual-protocol discovery endpoints
  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "tollbooth-402",
      network,
      orbitSacId,
      nativeXlmSacId: deployment.contracts.nativeXlmSacId,
      protocols: ["mpp/stellar-charge", "x402/stellar-exact"],
    });
  });

  const buildManifest = () => ({
    name: "Tollbooth 402",
    tagline: "Dual-protocol (MPP + x402) Stellar AI Agent Payment Gateway & Testnet Inspector",
    network,
    contracts: deployment.contracts,
    accounts: {
      merchant: merchantPublicKey,
      facilitator: deployment.accounts.facilitator,
      issuer: deployment.accounts.issuer,
      agentPayerDemo: deployment.accounts.agentPayer,
    },
    assets: deployment.assets,
    protocols: {
      mpp: {
        standard: "paymentauth.org/draft-stellar-charge-00",
        mode: "direct-pull",
        feeSponsored: false,
        endpoints: [
          {
            method: "GET",
            path: "/api/mpp/account/:address",
            priceDisplay: `${PRICING.mppAccountAudit} ORBIT`,
            description: "Live Stellar Horizon account, trustline & hygiene audit",
          },
          {
            method: "POST",
            path: "/api/mpp/budget",
            priceDisplay: `${PRICING.mppBudgetQuote} ORBIT`,
            description: "Agent micropayment Charge vs Channel cost estimator",
          },
        ],
      },
      x402: {
        standard: "x402 v2 ExactStellarScheme",
        feeSponsored: true,
        facilitatorPath: facilitatorBundle ? "/facilitator" : null,
        endpoints: [
          {
            method: "GET",
            path: "/api/x402/tx/:hash",
            priceStroops: PRICING.x402TxForensicsStroops,
            priceDisplay: `${PRICING.x402TxForensicsDisplay} ORBIT`,
            description: "Live Stellar Horizon + Soroban RPC transaction forensics",
          },
        ],
      },
    },
    deployments: deployment.transactions,
    explorer: deployment.explorer,
    receipts: [...sessionReceipts, ...sampleReceipts].slice(0, 20),
  });

  app.get("/.well-known/agent-payments.json", (_req, res) => {
    res.json(buildManifest());
  });
  app.get("/api/manifest", (_req, res) => {
    res.json(buildManifest());
  });

  if (facilitatorBundle) {
    app.use("/facilitator", facilitatorBundle.router);
  }

  // Apply x402 payment middleware for /api/x402/*
  app.use(paymentMiddleware(x402Routes, x402Server, undefined, undefined, Boolean(facilitatorBundle)));

  app.get("/api/x402/tx/:hash", async (req, res) => {
    try {
      const report = await inspectTransaction(
        req.params.hash,
        network,
        deployment.horizonUrl,
        deployment.sorobanRpcUrl
      );
      res.json({ paidVia: "x402", ...report });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // MPP protected endpoints via Mppx.toNodeListener
  app.get("/api/mpp/account/:address", async (req, res) => {
    const result = await Mppx.toNodeListener(
      mppx.stellar.charge({
        amount: PRICING.mppAccountAudit,
        description: `Tollbooth 402 MPP Account Audit for ${req.params.address}`,
      })
    )(req, res);

    if (result.status === 402) return;

    try {
      const report = await inspectAccount(
        req.params.address,
        network,
        deployment.horizonUrl
      );
      res.json({ paidVia: "mpp", ...report });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/mpp/budget", async (req, res) => {
    const result = await Mppx.toNodeListener(
      mppx.stellar.charge({
        amount: PRICING.mppBudgetQuote,
        description: "Tollbooth 402 MPP Agent Micropayment Budget Quote",
      })
    )(req, res);

    if (result.status === 402) return;

    const estimate = estimateAgentBudget(req.body || {});
    res.json({ paidVia: "mpp", ...estimate });
  });

  return {
    app,
    deployment,
    sessionReceipts,
    facilitatorAddress: facilitatorBundle?.signerAddress || null,
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename || "");

if (isEntrypoint) {
  const port = Number(process.env.PORT || 3042);
  const { app, deployment } = createOrbitPayApp();
  app.listen(port, () => {
    console.log(`Tollbooth 402 listening on http://127.0.0.1:${port}`);
    console.log(`  Network:      ${deployment.network}`);
    console.log(`  ORBIT SAC:    ${deployment.contracts.orbitSacId}`);
    console.log(`  Native SAC:   ${deployment.contracts.nativeXlmSacId}`);
    console.log(`  Merchant:     ${deployment.accounts.merchant}`);
  });
}
