# AGENTS.md — Machine-Readable Guide for AI Agents & Judges

Tollbooth 402 exposes Stellar Testnet forensic endpoints gated by both **MPP** (`@stellar/mpp`) and **x402 v2** (`@x402/stellar`), plus a self-hosted fee-sponsoring x402 facilitator.

## Discovery

- `GET /.well-known/agent-payments.json` — full JSON manifest including deployed SAC contract IDs, routes, pricing, and verified settlement receipts.
- `GET /health` — health check (`network`, `orbitSacId`, `nativeXlmSacId`, `protocols`).

## Quick Local Run

```bash
npm install
npm run setup:testnet   # generates .testnet-keys.json, funds via Friendbot, deploys ORBIT SAC
npm run demo:testnet    # executes 1 live MPP + 1 live x402 payment on Stellar Testnet
npm test                # offline unit, 402-challenge & secret-hygiene tests
```

Run live Testnet Horizon verification:

```bash
ORBITPAY_LIVE_TEST=1 npm test
```

## Paid Endpoints (`stellar:testnet`, `ORBIT` SAC `CAXZSV2I4W5BTJHWETA3WFR5UMLGNHFJK7C2HDBPBRURHLY6HX57NSII`)

| Protocol | Method & Path | Price | Gas Fee Model |
| --- | --- | --- | --- |
| MPP (`@stellar/mpp/charge`) | `GET /api/mpp/account/:address` | `0.05 ORBIT` | Direct agent pull-mode |
| MPP (`@stellar/mpp/charge`) | `POST /api/mpp/budget` | `0.02 ORBIT` | Direct agent pull-mode |
| x402 (`ExactStellarScheme`) | `GET /api/x402/tx/:hash` | `0.01 ORBIT` (`100000` stroops) | Sponsored by `/facilitator` |

## Agent Client Tips

1. For `@x402/core`, explicitly configure `setSpendControls({ allowedAssets: [{ network: "stellar:testnet", asset: "<orbitSacId>", maxAmountPerPayment: "1000000" }] })` when paying with custom SAC tokens.
2. For `@stellar/mpp@0.7.1`, keep `@stellar/stellar-sdk` at `^15.1.0` in direct pull-mode (`@x402/stellar` automatically resolves nested `@stellar/stellar-sdk@17.5.0` for Protocol 29 compatibility).
