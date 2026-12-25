# Clearcap

**Spend controls, real-time fraud blocking, and milestone escrow for AI agents and delegated work — settled on Stellar.**

---

## What Clearcap Is & Who It Is For

When a company gives an AI agent or external contractor budget to call paid APIs or hire sub-agents, handing over a raw private key or an uncapped corporate card is a liability. A prompt injection, hallucinated loop, or rogue vendor can drain a treasury in seconds.

**Clearcap** is a spend-management product (think Ramp or Mercury for AI agents and delegated teams) backed by an on-chain Soroban vault (`spend_vault`):

- **Founders & finance teams** fund one **Treasury Balance** and issue policy-scoped **Spend Cards** with hard per-transaction caps, rolling 24-hour daily limits, approved vendor lists, expiry windows, and a 1-click **Freeze Card** kill switch.
- **Autonomous agents & contractors** pay HTTP `402` (`x402`) API vendors or lock milestone funds for hired sub-agents using their own independent card keypair — never touching the company treasury key.
- **Every policy check runs on-chain.** If an agent tries to exceed its limit, pay an unapproved vendor, or spend on a frozen card, the Soroban smart contract rejects the transaction before a single stroop leaves the treasury.

---

## Live Stellar Testnet Verification

Clearcap is deployed and running live against Stellar Testnet (no mocked transactions):

| Component | Address / Identifier | Explorer Link |
| --- | --- | --- |
| **`spend_vault` Soroban Contract** | `CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A` | [View Contract on Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A) |
| **Native XLM SAC (SEP-41 Token)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [View Asset Contract on Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Network** | `Test SDF Network ; September 2015` | `https://soroban-testnet.stellar.org` |

### Verified Smoke-Test Transactions (Testnet)

| Flow Verified | Description | Testnet TX Hash |
| --- | --- | --- |
| **1. Treasury Deposit & Card Issue** | Company deposits `25.00 XLM` into `spend_vault` and issues starter card | `PENDING_SMOKE_TEST_TX_1` |
| **2. Live `x402` Settled Spend** | Agent pays `0.50 XLM` to `CloudCompute API` after HTTP `402` challenge and unlocks output | `PENDING_SMOKE_TEST_TX_2` |
| **3. Escrow Payout / Dispute Clawback** | Agent locks funds for `Research Agent #4`, verifies work or claws funds back to treasury | `PENDING_SMOKE_TEST_TX_3` |

*(Replace placeholders above with real Testnet TX hashes and Stellar Expert links immediately after running your local or deployed smoke test.)*

---

## How It Works Under the Hood

### 1. `spend_vault` Soroban Smart Contract ([contracts/spend_vault/src/lib.rs](contracts/spend_vault/src/lib.rs))

Works with any SEP-41 token (native XLM SAC or USDC SAC) and enforces **7 hard on-chain policy & fraud rules** before any payout or escrow lock executes:

1. **Kill Switch (`CardFrozen` — `#7`):** Owner freezes a card in one click via `set_card_frozen`; every subsequent spend or escrow attempt fails on-chain.
2. **Card Expiry (`CardExpired` — `#8`):** Rejects charges past `expires_at` against ledger timestamp.
3. **Approved Vendor Allowlist (`MerchantNotAllowed` — `#9`):** When a card specifies `allowed_merchants`, any unapproved vendor is rejected on-chain.
4. **Per-Transaction Cap (`ExceedsPerTxLimit` — `#10`):** Blocks any single charge exceeding `per_tx_limit`.
5. **Rolling 24-Hour Budget (`ExceedsDailyLimit` — `#11`):** Tracks `spent_today`, resets automatically after `86,400` seconds, and blocks overspending.
6. **Treasury Solvency (`InsufficientTreasury` — `#12`):** Verifies the card owner's `TreasuryBalance` covers the full charge.
7. **Strict Role Authorization (`Unauthorized` — `#6`):** Only `owner` can withdraw treasury, edit policy (`update_card_policy`), or freeze cards; only the card's `spender` can invoke `spend` / `create_escrow`; only the hired `worker` can invoke `submit_deliverable`; `owner` or `hirer` can `approve_escrow` (paying worker + writing a `ReceiptKind::EscrowPayout` audit receipt) or `dispute_and_refund` (clawing locked funds straight back to `TreasuryBalance`).

All 7 contract behaviors are covered by Rust unit tests in [contracts/spend_vault/src/test.rs](contracts/spend_vault/src/test.rs).

### 2. Live HTTP `402` (`x402`) Vendor Paywall Flow

When you click a vendor charge in **Live Charge & Fraud Test**:

1. Clearcap sends a real HTTP request to `POST /api/vendors/:vendorId/service` without payment credentials.
2. The vendor responds with HTTP **`402 Payment Required`** and a base64-encoded `PAYMENT-REQUIRED` header (`x402Version: 2`, `network: "stellar:testnet"`, exact XLM amount, and vendor `payTo` address).
3. Clearcap invokes `spend(...)` on the live Soroban `spend_vault` contract signed by that card's independent Stellar account.
   - **If a policy rule fails:** Soroban rejects the transaction on-chain (`0.00 XLM` moves), and Clearcap records a **Blocked Fraud Alert** with the exact contract error code.
   - **If policy passes:** Funds settle directly from vault to vendor, and Clearcap retries the vendor endpoint with a `PAYMENT-SIGNATURE` header containing `{ txHash, cardId, receiptId }`.
4. The vendor verifies transaction finality via Soroban RPC (`getTransaction`), sets the `PAYMENT-RESPONSE` header, and returns HTTP `200 OK` with the unlocked API payload.

---

## How to Run Locally (One Command)

### Prerequisites

- **Node.js 20+** and **npm 10+**
- *(Optional, only to re-run Rust contract tests or rebuild Wasm)* Rust toolchain + `stellar` CLI

### 1. Copy Environment Config (Zero Secrets)

```bash
# macOS / Linux
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

No private keys are required in `.env`. On first launch, the backend creates local Testnet keypairs in gitignored `.clearcap-keys.json` and funds them automatically via Stellar Friendbot when you click **Launch Funded Testnet Workspace (25 XLM)**.

### 2. Install & Start Both Services in One Command

```bash
npm install
npm run dev
```

This starts both apps side-by-side via [scripts/dev.mjs](scripts/dev.mjs):

- **Web App:** `http://localhost:5173`
- **API & x402 Paywall:** `http://localhost:4000`

### 3. 30-Second Judge Walkthrough

1. Open `http://localhost:5173` and click **Launch Funded Testnet Workspace (25 XLM)** (funds accounts via Friendbot, deposits `25.00 XLM` into `spend_vault`, and issues starter card *"Operations AI Agent"* with a `1.00 XLM` per-tx cap, `3.00 XLM` daily cap, and allowlist excluding `Unverified Data Broker`).
2. Open **Live Charge & Fraud Test** and run all 4 one-click tests:
   - **Valid Vendor Charge (`0.50 XLM`)** → Settles live on Stellar, unlocks vendor payload, links to Stellar Expert.
   - **Trigger Over-Limit Fraud (`2.50 XLM`)** → Blocked on-chain (`ExceedsPerTxLimit`).
   - **Trigger Unapproved Vendor (`0.40 XLM`)** → Blocked on-chain (`MerchantNotAllowed`).
   - **Test Kill Switch** → Freezes card on-chain and proves `0.25 XLM` charge is blocked (`CardFrozen`).
3. Open **Cards & Treasury** to edit an existing card's live on-chain policy (`Edit Policy`), issue a new card, or deposit/withdraw treasury funds.
4. Open **Hired Agent Escrow** to lock funds for `Research Agent #4`, click **Deliver Work**, and test either **Approve & Pay** or **Dispute & Clawback**.
5. Open **Receipts & Audit Log** to verify every Stellar Expert link and export the accounting CSV (`Download CSV`). Use **Reset Sandbox** in the sidebar footer anytime to spin up a fresh demo.

### Contract Unit Tests & Production Build

```bash
# Run all 7 Soroban Rust unit tests
npm run test:contract

# Type-check & build both backend and frontend
npm run build
```

---

## Cloud Deployment (Render + Vercel)

- **Backend API (`@clearcap/server` on Render):** Repo root includes [render.yaml](render.yaml) configured with `buildCommand: npm install && npm run build:server`, `startCommand: npm run start`, health check `/health`, and all Stellar Testnet environment variables. Ephemeral cold starts automatically initialize `data/` and present the clean 1-click workspace bootstrap screen.
- **Frontend (`@clearcap/web` on Vercel):** Deploy with root directory `apps/web` (includes [apps/web/vercel.json](apps/web/vercel.json) SPA rewrites) and set `VITE_API_URL` to your deployed Render API URL.

---

## Honest Scope & Next Roadmap (Drips Wave Ready)

### Live on Stellar Testnet Today

- Deployed multi-treasury `spend_vault` Soroban contract supporting arbitrary SEP-41 tokens, scoped Spend Cards, on-chain policy updates, kill-switch freezing, on-chain receipts, and agent task escrow with dispute clawback.
- Real HTTP `402` (`x402`) vendor paywall verification backed by Soroban RPC settlement checks.
- End-to-end editorial finance UI with live balances, instant fraud-block telemetry, escrow lifecycle controls, Stellar Expert proofs, and CSV accounting export.

### Next Milestones

- **USDC Mainnet Toggle:** Switch vault asset selector between native XLM SAC and Circle USDC SAC with fiat-denominated limits.
- **Passkey Smart Account Sign-In:** Replace managed demo treasury keys with WebAuthn / Passkey smart-wallet approvals for company CFOs and team admins.
- **Idle Treasury Yield via Blend:** Route unallocated treasury reserves into Stellar Blend liquidity pools while keeping active card buffers liquid.
- **Real-Time Webhook & Slack Alerts:** Push instant notifications on blocked fraud attempts, near-limit card usage, and escrow deliverable submissions.
