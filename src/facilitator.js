import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarFacilitator } from "@x402/stellar/exact/facilitator";
import express from "express";

/**
 * Builds a self-hosted x402 Stellar facilitator backed by @x402/stellar ExactStellarScheme.
 * Sponsors Soroban transaction inclusion/resource fees so AI clients only sign SEP-43 auth entries.
 */
export function createOrbitFacilitator({
  facilitatorSecret,
  network = "stellar:testnet",
  sorobanRpcUrl = "https://soroban-testnet.stellar.org",
  horizonUrl = "https://horizon-testnet.stellar.org",
  onSettled,
}) {
  if (!facilitatorSecret) {
    throw new Error("facilitatorSecret is required to instantiate Tollbooth 402 x402 Facilitator");
  }

  const signer = createEd25519Signer(facilitatorSecret, network);
  const stellarFacilitator = new ExactStellarFacilitator([signer], {
    rpcConfig: { url: sorobanRpcUrl, horizonUrl },
    areFeesSponsored: true,
    maxTransactionFeeStroops: 200_000,
    inclusionFeeStroops: 1000,
  });

  const facilitator = new x402Facilitator().register(network, stellarFacilitator);

  facilitator.onAfterSettle(async ({ paymentPayload, requirements, result }) => {
    if (result?.success && typeof onSettled === "function") {
      onSettled({
        protocol: "x402",
        scheme: requirements.scheme,
        network: result.network || requirements.network,
        asset: requirements.asset,
        amount: requirements.amount,
        payTo: requirements.payTo,
        payer: result.payer || null,
        transaction: result.transaction,
        timestamp: new Date().toISOString(),
        meta: paymentPayload?.accepted?.extra || null,
      });
    }
  });

  /**
   * Direct in-process FacilitatorClient adapter matching @x402/core FacilitatorClient interface.
   */
  const clientAdapter = {
    async getSupported() {
      return facilitator.getSupported();
    },
    async verify(paymentPayload, paymentRequirements) {
      return facilitator.verify(paymentPayload, paymentRequirements);
    },
    async settle(paymentPayload, paymentRequirements) {
      return facilitator.settle(paymentPayload, paymentRequirements);
    },
  };

  /**
   * Express router exposing /supported, /verify, and /settle over HTTP for remote agents.
   */
  const router = express.Router();
  router.get("/supported", (_req, res) => {
    res.json(facilitator.getSupported());
  });
  router.post("/verify", async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body || {};
      const result = await facilitator.verify(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (err) {
      res.status(400).json({ isValid: false, invalidReason: err.message });
    }
  });
  router.post("/settle", async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body || {};
      const result = await facilitator.settle(paymentPayload, paymentRequirements);
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, errorReason: err.message });
    }
  });

  return {
    facilitator,
    signerAddress: signer.address,
    clientAdapter,
    router,
  };
}
