import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..");

/**
 * Loads public Stellar Testnet deployment metadata from deployment.testnet.json.
 */
export function loadDeployment(rootDir = PROJECT_ROOT) {
  const deployPath = path.join(rootDir, "deployment.testnet.json");
  if (!fs.existsSync(deployPath)) {
    throw new Error(`Missing ${deployPath}. Run "npm run setup:testnet" first.`);
  }
  return JSON.parse(fs.readFileSync(deployPath, "utf8"));
}

/**
 * Loads local Testnet secrets from .testnet-keys.json or environment variables.
 * Secret keys are strictly kept in memory and never exposed via HTTP responses.
 */
export function loadLocalKeys(rootDir = PROJECT_ROOT) {
  const keysPath = path.join(rootDir, ".testnet-keys.json");
  const fileKeys = fs.existsSync(keysPath)
    ? JSON.parse(fs.readFileSync(keysPath, "utf8"))
    : {};

  return {
    issuer: process.env.ORBITPAY_ISSUER_SECRET || fileKeys.issuer || null,
    merchant: process.env.ORBITPAY_MERCHANT_SECRET || fileKeys.merchant || null,
    agentPayer: process.env.ORBITPAY_AGENT_SECRET || fileKeys.agentPayer || null,
    facilitator: process.env.ORBITPAY_FACILITATOR_SECRET || fileKeys.facilitator || null,
    mppSecretKey:
      process.env.MPP_SECRET_KEY ||
      fileKeys.mppSecretKey ||
      "tollbooth-402-dev-hmac-secret-do-not-use-in-prod",
  };
}

/**
 * Loads saved public settlement proofs from sample-receipts.json if available.
 */
export function loadSampleReceipts(rootDir = PROJECT_ROOT) {
  const receiptsPath = path.join(rootDir, "sample-receipts.json");
  if (!fs.existsSync(receiptsPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(receiptsPath, "utf8"));
    return Array.isArray(parsed) ? parsed : parsed.receipts || [];
  } catch {
    return [];
  }
}

export const PRICING = {
  mppAccountAudit: "0.05", // 0.05 ORBIT (500,000 stroops)
  mppBudgetQuote: "0.02",  // 0.02 ORBIT (200,000 stroops)
  x402TxForensicsStroops: "100000", // 0.01 ORBIT (100,000 stroops)
  x402TxForensicsDisplay: "0.01",
};
