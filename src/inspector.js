import { Horizon, StrKey, rpc } from "@stellar/stellar-sdk";

const HORIZON_BY_NETWORK = {
  "stellar:testnet": "https://horizon-testnet.stellar.org",
  "stellar:pubnet": "https://horizon.stellar.org",
};

const SOROBAN_BY_NETWORK = {
  "stellar:testnet": "https://soroban-testnet.stellar.org",
  "stellar:pubnet": "https://soroban-mainnet.stellar.org",
};

const EXPERT_SEGMENT = {
  "stellar:testnet": "testnet",
  "stellar:pubnet": "public",
};

/**
 * Estimates daily and monthly micropayment costs on Stellar across Charge vs Channel settlement.
 */
export function estimateAgentBudget({
  callsPerDay = 200,
  pricePerCall = 0.01,
  feeStroops = 100,
  channelAmortizationFactor = 25,
} = {}) {
  const safeCalls = Math.max(1, Number(callsPerDay) || 1);
  const safePrice = Math.max(0, Number(pricePerCall) || 0);
  const safeFeeStroops = Math.max(100, Number(feeStroops) || 100);
  const feeXlmPerTx = safeFeeStroops / 1e7;

  const dailyAssetSpend = Number((safeCalls * safePrice).toFixed(7));
  const monthlyAssetSpend = Number((dailyAssetSpend * 30).toFixed(7));
  const dailyChargeNetworkFeeXlm = Number((safeCalls * feeXlmPerTx).toFixed(7));
  const channelSettlementsPerDay = Math.max(1, Math.ceil(safeCalls / channelAmortizationFactor));
  const dailyChannelNetworkFeeXlm = Number((channelSettlementsPerDay * feeXlmPerTx).toFixed(7));

  return {
    callsPerDay: safeCalls,
    pricePerCall: safePrice,
    feeStroopsPerTx: safeFeeStroops,
    chargeModel: {
      dailyAssetSpend,
      monthlyAssetSpend,
      dailyNetworkFeeXlm: dailyChargeNetworkFeeXlm,
      txsPerDay: safeCalls,
    },
    channelModel: {
      dailyAssetSpend,
      monthlyAssetSpend,
      dailyNetworkFeeXlm: dailyChannelNetworkFeeXlm,
      txsPerDay: channelSettlementsPerDay,
      feeSavingsPercent: Number(
        (
          ((dailyChargeNetworkFeeXlm - dailyChannelNetworkFeeXlm) /
            Math.max(1e-9, dailyChargeNetworkFeeXlm)) *
          100
        ).toFixed(2)
      ),
    },
  };
}

/**
 * Inspects a Stellar classic G-account on Horizon for balances, trustlines, signers, and hygiene flags.
 */
export async function inspectAccount(address, network = "stellar:testnet", customHorizonUrl) {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error(`Invalid Stellar G-account public key: ${address}`);
  }
  const horizonUrl = customHorizonUrl || HORIZON_BY_NETWORK[network];
  if (!horizonUrl) {
    throw new Error(`Unsupported network: ${network}`);
  }

  const horizon = new Horizon.Server(horizonUrl);
  const account = await horizon.loadAccount(address);

  const balances = account.balances.map((b) => ({
    asset: b.asset_type === "native" ? "XLM" : `${b.asset_code}:${b.asset_issuer}`,
    assetCode: b.asset_type === "native" ? "XLM" : b.asset_code,
    assetIssuer: b.asset_issuer || null,
    balance: b.balance,
    limit: b.limit || null,
  }));

  const xlmEntry = balances.find((b) => b.assetCode === "XLM");
  const xlmBalance = xlmEntry ? Number(xlmEntry.balance) : 0;
  const baseReserveXlm = (2 + account.subentry_count) * 0.5;
  const availableXlm = Number(Math.max(0, xlmBalance - baseReserveXlm).toFixed(7));

  const flags = [];
  if (availableXlm < 2) {
    flags.push("LOW_SPENDABLE_XLM_RESERVE");
  }
  if (account.flags?.auth_clawback_enabled) {
    flags.push("CLAWBACK_ENABLED");
  }
  if (account.signers.length === 1 && account.thresholds.high_threshold === 0) {
    flags.push("SINGLE_SIGNER_NO_MULTISIG");
  }

  return {
    checkedAt: new Date().toISOString(),
    network,
    address,
    sequence: account.sequenceNumber(),
    subentryCount: account.subentry_count,
    xlmBalance,
    baseReserveXlm,
    availableXlm,
    balances,
    thresholds: account.thresholds,
    signers: account.signers.map((s) => ({ key: s.key, weight: s.weight, type: s.type })),
    riskFlags: flags,
    explorerUrl: `https://stellar.expert/explorer/${EXPERT_SEGMENT[network] || "testnet"}/account/${address}`,
  };
}

/**
 * Inspects a Stellar transaction hash via Horizon + Soroban RPC for status, fees, operations, and events.
 */
export async function inspectTransaction(
  hash,
  network = "stellar:testnet",
  customHorizonUrl,
  customSorobanUrl
) {
  if (!/^[a-f0-9]{64}$/i.test(String(hash || ""))) {
    throw new Error(`Invalid Stellar transaction hash: ${hash}`);
  }
  const horizonUrl = customHorizonUrl || HORIZON_BY_NETWORK[network];
  const sorobanUrl = customSorobanUrl || SOROBAN_BY_NETWORK[network];
  if (!horizonUrl || !sorobanUrl) {
    throw new Error(`Unsupported network: ${network}`);
  }

  const horizon = new Horizon.Server(horizonUrl);
  const soroban = new rpc.Server(sorobanUrl);

  const txRecord = await horizon.transactions().transaction(hash).call();
  const opsPage = await horizon.operations().forTransaction(hash).limit(20).call();

  let sorobanStatus = null;
  let diagnosticEventsCount = 0;
  try {
    const sbTx = await soroban.getTransaction(hash);
    sorobanStatus = sbTx.status;
    diagnosticEventsCount = Array.isArray(sbTx.diagnosticEventsXdr)
      ? sbTx.diagnosticEventsXdr.length
      : 0;
  } catch {
    sorobanStatus = "UNAVAILABLE";
  }

  return {
    checkedAt: new Date().toISOString(),
    network,
    hash: txRecord.hash,
    successful: txRecord.successful,
    ledger: txRecord.ledger_attr,
    createdAt: txRecord.created_at,
    sourceAccount: txRecord.source_account,
    feeChargedStroops: Number(txRecord.fee_charged),
    maxFeeStroops: Number(txRecord.max_fee),
    operationCount: txRecord.operation_count,
    operations: opsPage.records.map((op) => ({
      id: op.id,
      type: op.type,
      assetCode: op.asset_code || (op.asset_type === "native" ? "XLM" : undefined),
      amount: op.amount,
      from: op.from || op.source_account,
      to: op.to,
      function: op.function,
    })),
    sorobanStatus,
    diagnosticEventsCount,
    explorerUrl: `https://stellar.expert/explorer/${EXPERT_SEGMENT[network] || "testnet"}/tx/${txRecord.hash}`,
  };
}
