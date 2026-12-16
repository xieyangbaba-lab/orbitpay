import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const NETWORK_PASSPHRASE = Networks.TESTNET;

const horizon = new Horizon.Server(HORIZON_URL);
const soroban = new rpc.Server(SOROBAN_RPC_URL);

async function fundWithFriendbot(publicKey, label) {
  const url = `${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      console.log(`[Friendbot] Funded ${label} (${publicKey}) -> tx ${json.hash || "ok"}`);
      return json.hash || null;
    }
    const text = await res.text();
    if (attempt === 3) {
      throw new Error(`Friendbot failed for ${label} (${publicKey}): ${res.status} ${text}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function pollSorobanTx(hash) {
  for (let i = 0; i < 30; i++) {
    const res = await soroban.getTransaction(hash);
    if (res.status === "SUCCESS") return res;
    if (res.status === "FAILED") {
      throw new Error(`Soroban tx ${hash} FAILED`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out polling Soroban tx ${hash}`);
}

async function main() {
  const keysPath = path.join(ROOT, ".testnet-keys.json");
  const deployPath = path.join(ROOT, "deployment.testnet.json");

  let keys;
  if (fs.existsSync(keysPath)) {
    keys = JSON.parse(fs.readFileSync(keysPath, "utf8"));
    console.log("Reusing existing .testnet-keys.json...");
  } else {
    keys = {
      issuer: Keypair.random().secret(),
      merchant: Keypair.random().secret(),
      agentPayer: Keypair.random().secret(),
      facilitator: Keypair.random().secret(),
      mppSecretKey: Buffer.from(Keypair.random().rawSecretKey()).toString("hex"),
    };
    fs.writeFileSync(keysPath, JSON.stringify(keys, null, 2), "utf8");
    console.log("Generated 4 fresh Testnet keypairs in .testnet-keys.json (gitignored).");
  }

  const issuerKp = Keypair.fromSecret(keys.issuer);
  const merchantKp = Keypair.fromSecret(keys.merchant);
  const agentKp = Keypair.fromSecret(keys.agentPayer);
  const facilitatorKp = Keypair.fromSecret(keys.facilitator);

  // 1. Ensure all 4 accounts exist on Stellar Testnet via Friendbot
  const pairs = [
    ["issuer", issuerKp],
    ["merchant", merchantKp],
    ["agentPayer", agentKp],
    ["facilitator", facilitatorKp],
  ];
  for (const [label, kp] of pairs) {
    try {
      await horizon.loadAccount(kp.publicKey());
      console.log(`[Horizon] Account ${label} (${kp.publicKey()}) already exists.`);
    } catch {
      await fundWithFriendbot(kp.publicKey(), label);
    }
  }

  // 2. Establish ORBIT asset trustlines + mint initial supply
  const orbitAsset = new Asset("ORBIT", issuerKp.publicKey());
  const merchantAcc = await horizon.loadAccount(merchantKp.publicKey());
  const agentAcc = await horizon.loadAccount(agentKp.publicKey());

  const hasTrustline = (acc) =>
    acc.balances.some((b) => b.asset_code === "ORBIT" && b.asset_issuer === issuerKp.publicKey());

  let trustlineTxHash = null;
  if (!hasTrustline(merchantAcc) || !hasTrustline(agentAcc)) {
    const issuerAcc = await horizon.loadAccount(issuerKp.publicKey());
    const tb = new TransactionBuilder(issuerAcc, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    });
    if (!hasTrustline(merchantAcc)) {
      tb.addOperation(
        Operation.changeTrust({
          asset: orbitAsset,
          source: merchantKp.publicKey(),
        })
      );
    }
    if (!hasTrustline(agentAcc)) {
      tb.addOperation(
        Operation.changeTrust({
          asset: orbitAsset,
          source: agentKp.publicKey(),
        })
      );
    }
    tb.addOperation(
      Operation.payment({
        destination: agentKp.publicKey(),
        asset: orbitAsset,
        amount: "1000.0000000",
        source: issuerKp.publicKey(),
      })
    );
    tb.addOperation(
      Operation.payment({
        destination: merchantKp.publicKey(),
        asset: orbitAsset,
        amount: "10.0000000",
        source: issuerKp.publicKey(),
      })
    );
    const tx = tb.setTimeout(120).build();
    tx.sign(issuerKp);
    if (!hasTrustline(merchantAcc)) tx.sign(merchantKp);
    if (!hasTrustline(agentAcc)) tx.sign(agentKp);
    const submitRes = await horizon.submitTransaction(tx);
    trustlineTxHash = submitRes.hash;
    console.log(`[Horizon] Created ORBIT trustlines & minted supply -> tx ${trustlineTxHash}`);
  } else {
    console.log("[Horizon] ORBIT trustlines already established.");
  }

  // 3. Compute & deploy Soroban Stellar Asset Contract (SAC) for ORBIT
  const orbitSacId = orbitAsset.contractId(NETWORK_PASSPHRASE);
  const nativeXlmSacId = Asset.native().contractId(NETWORK_PASSPHRASE);

  let sacDeployTxHash = null;
  let sacDeployLedger = null;

  const issuerAccForSac = await horizon.loadAccount(issuerKp.publicKey());
  const deployTxRaw = new TransactionBuilder(issuerAccForSac, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.createStellarAssetContract({ asset: orbitAsset }))
    .setTimeout(120)
    .build();

  try {
    const prepared = await soroban.prepareTransaction(deployTxRaw);
    prepared.sign(issuerKp);
    const sendRes = await soroban.sendTransaction(prepared);
    if (sendRes.status === "ERROR") {
      throw new Error(`sendTransaction ERROR: ${JSON.stringify(sendRes.errorResult || sendRes)}`);
    }
    const confirmed = await pollSorobanTx(sendRes.hash);
    sacDeployTxHash = sendRes.hash;
    sacDeployLedger = confirmed.ledger;
    console.log(`[Soroban] Deployed ORBIT SAC (${orbitSacId}) -> tx ${sacDeployTxHash} (ledger ${sacDeployLedger})`);
  } catch (err) {
    // If SAC already exists on-chain, reuse existing deployment metadata if present
    if (fs.existsSync(deployPath)) {
      const prev = JSON.parse(fs.readFileSync(deployPath, "utf8"));
      if (prev.contracts?.orbitSacId === orbitSacId && prev.transactions?.sacDeployTxHash) {
        sacDeployTxHash = prev.transactions.sacDeployTxHash;
        sacDeployLedger = prev.transactions.sacDeployLedger;
        trustlineTxHash = trustlineTxHash || prev.transactions.trustlineTxHash;
        console.log(`[Soroban] ORBIT SAC already deployed (${orbitSacId}) -> tx ${sacDeployTxHash}`);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const deployment = {
    network: "stellar:testnet",
    networkPassphrase: NETWORK_PASSPHRASE,
    horizonUrl: HORIZON_URL,
    sorobanRpcUrl: SOROBAN_RPC_URL,
    deployedAt: new Date().toISOString(),
    accounts: {
      issuer: issuerKp.publicKey(),
      merchant: merchantKp.publicKey(),
      agentPayer: agentKp.publicKey(),
      facilitator: facilitatorKp.publicKey(),
    },
    assets: {
      orbitCode: "ORBIT",
      orbitIssuer: issuerKp.publicKey(),
      decimals: 7,
    },
    contracts: {
      orbitSacId,
      nativeXlmSacId,
    },
    transactions: {
      trustlineTxHash,
      sacDeployTxHash,
      sacDeployLedger,
    },
    explorer: {
      orbitSacUrl: `https://stellar.expert/explorer/testnet/contract/${orbitSacId}`,
      nativeXlmSacUrl: `https://stellar.expert/explorer/testnet/contract/${nativeXlmSacId}`,
      sacDeployTxUrl: sacDeployTxHash
        ? `https://stellar.expert/explorer/testnet/tx/${sacDeployTxHash}`
        : null,
      merchantUrl: `https://stellar.expert/explorer/testnet/account/${merchantKp.publicKey()}`,
      agentPayerUrl: `https://stellar.expert/explorer/testnet/account/${agentKp.publicKey()}`,
    },
  };

  fs.writeFileSync(deployPath, JSON.stringify(deployment, null, 2), "utf8");
  console.log(`Saved public deployment manifest to ${deployPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
