# Tollbooth 402 — Dual-Protocol (MPP + x402) Stellar Agent Payment Gateway

**Built for Stellar Hacks: Full Orbit** (`stellar:testnet` · Soroban SAC · `@stellar/mpp` + `@x402/stellar`).

- **Live Web Explorer (GitHub Pages):** https://xieyangbaba-lab.github.io/tollbooth-402/
- **GitHub Repository:** https://github.com/xieyangbaba-lab/tollbooth-402
- **Demo Video:** https://x.com/sunxiaochuan31/status/2133187566967120248

Tollbooth 402 lets AI coding agents discover paid Stellar forensic APIs via `/.well-known/agent-payments.json` and automatically pay for them per request using **either** of Stellar's two official 2026 machine-payment protocols—without accounts, subscriptions, or third-party facilitator keys:

1. **Stellar MPP (`@stellar/mpp@0.7.1` + `mppx@0.6.31`)** — HTTP `402` + `WWW-Authenticate: Payment` challenges settling Soroban SEP-41 `ORBIT` SAC transfers directly via pull-mode XDR verification.
2. **x402 v2 (`@x402/stellar@2.34.0` + `@x402/express` + `@x402/fetch`)** — HTTP `402` + `PAYMENT-REQUIRED` challenges paired with a **self-hosted fee-sponsoring facilitator** (`/facilitator/supported`, `/verify`, `/settle`) and explicit client-side `SpendControls` per-transaction caps (`maxAmountPerPayment`).

---

## Verified Stellar Testnet Deployment & On-Chain Receipts

Every contract ID and transaction hash below is real and publicly verifiable on **Stellar Testnet** (and directly inspectable live inside the GitHub Pages explorer):

| Artifact | Value | Explorer |
| --- | --- | --- |
| **ORBIT Soroban SAC Contract** | `CAXZSV2I4W5BTJHWETA3WFR5UMLGNHFJK7C2HDBPBRURHLY6HX57NSII` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAXZSV2I4W5BTJHWETA3WFR5UMLGNHFJK7C2HDBPBRURHLY6HX57NSII) |
| **Native XLM SAC Contract** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **SAC Deployment Tx (Ledger `6280385`)** | `df1458c4f09117864660eb1d7b6cbde4fc2470bb22a0f262e2a263d19393d022` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/df1458c4f09117864660eb1d7b6cbde4fc2470bb22a0f262e2a263d19393d022) |
| **Trustlines & Mint Tx** | `2033570a79f5d7a458777148e49351fbd06f68714e44a1d3e6d62e93a4f1832b` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/2033570a79f5d7a458777148e49351fbd06f68714e44a1d3e6d62e93a4f1832b) |
| **Live MPP Settlement (`0.05 ORBIT`, `6,546ms`)** | `8b7722fb30432ff2b5a1c87d2e4f50b61297685d119194c738b42a442c75e68b` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/8b7722fb30432ff2b5a1c87d2e4f50b61297685d119194c738b42a442c75e68b) |
| **Live x402 Fee-Sponsored Settlement (`0.01 ORBIT`, `20,007ms`)** | `c7a2a050b6885b74d15f4117321ad8ad8d165970f06f0848c6d99e22cdf199d0` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/c7a2a050b6885b74d15f4117321ad8ad8d165970f06f0848c6d99e22cdf199d0) |

- **Merchant Address:** `GCHTFUIKJJW7W7WZOQ4FNXZR36LUSUWHMO7WMNOTGH2XEAMCHL35IXJ7`
- **Agent Payer Address:** `GBRKC4V7RMYVDAAOJGRG6ZKFNMZYMCGESGQ5TITZSYSAKH5IWIVJL4BB`
- **Self-Hosted Facilitator Address:** `GBRDAHILOOMYRZZZVXGTCHASMIENZKAYIMKWYACBJLALV53A65Y7RZQH`

---

## Architecture

```text
  AI Agent Client (src/demo-agent.js)
   ├── MPP Flow:   @stellar/mpp/charge/client (mode: "pull")
   └── x402 Flow:  @x402/fetch + @x402/stellar + SpendControls (<= 0.1 ORBIT/call)
          │                                       │
          ▼ HTTP 402 WWW-Authenticate: Payment    ▼ HTTP 402 PAYMENT-REQUIRED
  Tollbooth 402 Express 5 Gateway (src/server.js)
   ├── GET /.well-known/agent-payments.json      (Machine discovery manifest)
   ├── GET /api/mpp/account/:address             (Horizon account & risk audit)
   ├── POST /api/mpp/budget                      (Charge vs Channel cost calculator)
   ├── GET /api/x402/tx/:hash                    (Horizon + Soroban RPC tx forensics)
   └── /facilitator/{supported,verify,settle}    (Self-hosted x402 Stellar facilitator)
          │
          ▼ Settlement on Stellar Testnet
  ORBIT Soroban SAC (CAXZ...NSII) + Horizon & Soroban RPC
```

---

## Key Engineering Discovery (Protocol 29 SDK Compatibility)

While integrating both official 2026 Stellar agent payment stacks (`@stellar/mpp@0.7.1` and `@x402/stellar@2.34.0`) in one Node service against live **Stellar Testnet (Protocol 29)**:

1. `@stellar/stellar-sdk@15.1.0` (required by `@stellar/mpp@0.7.1` for `.v1()` XDR helpers) fails inside `rpc.Server.getLatestLedger()` with `XdrReaderError: unknown StellarValueType member for value 3` when Testnet `feePayer` mode queries Protocol 29 ledger headers, while `@stellar/stellar-sdk@17.5.0` (used internally by `@x402/stellar@2.34.0`) removes `.v1()` from `TransactionEnvelope`.
2. **Tollbooth 402 Solution:** Let npm resolve `@stellar/stellar-sdk@15.1.0` at root for `@stellar/mpp` and nested `@stellar/stellar-sdk@17.5.0` under `@x402/stellar`, running MPP cleanly in direct pull-mode (no `getLatestLedger()` call) while running x402 with `areFeesSponsored: true` via our self-hosted `ExactStellarScheme` facilitator. Both settle cleanly in the same Node process with zero dependency overrides or `node_modules` patches.

---

## How to Run Locally

Requirements: **Node.js 20+** (tested on Node `v26.13.1`).

```bash
# 1. Install dependencies
npm install

# 2. Generate 4 fresh Testnet accounts, fund via Friendbot, mint ORBIT, deploy Soroban SAC
npm run setup:testnet

# 3. Execute live end-to-end MPP + x402 settlements on Stellar Testnet
npm run demo:testnet

# 4. Run offline unit, 402 challenge & secret-hygiene tests
npm test

# 5. Verify all deployment & receipt tx hashes live against Horizon Testnet
ORBITPAY_LIVE_TEST=1 npm test

# 6. Start the interactive web dashboard & API server
npm start
# Open http://127.0.0.1:3042
```
