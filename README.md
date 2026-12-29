# Clearcap

**Corporate spend controls, live x402 fraud protection, and task escrow for AI agents on Stellar.**

Clearcap gives engineering and finance teams a single Soroban-backed treasury (`spend_vault`) to issue policy-bound Spend Cards, proxy HTTP `402` (`x402`) API payments, and lock milestone task escrows for autonomous AI agents. Instead of handing agents raw wallet keys or uncapped corporate cards, every per-transaction cap, rolling 24-hour budget, vendor allowlist, card expiry, and 1-click kill switch is enforced directly on-chain before a single stroop leaves treasury.

[**Live App ↗**](https://clearcap-344s.vercel.app) · [**API Health ↗**](https://clearcap-api.onrender.com/health) · [**Soroban Contract on Stellar Expert ↗**](https://stellar.expert/explorer/testnet/contract/CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A)

---

## Live Demo & On-Chain Verification (Stellar Testnet)

Every deposit, card issuance, policy update, kill-switch freeze, `x402` vendor settlement, and escrow payout executes live against Stellar Testnet (`Test SDF Network ; September 2015`) with zero mocked transactions.

| Resource | Address / Endpoint | Link |
| --- | --- | --- |
| **Live Frontend** | `https://clearcap-344s.vercel.app` | [Open App ↗](https://clearcap-344s.vercel.app) |
| **Hosted API** | `https://clearcap-api.onrender.com` | [Check `/health` ↗](https://clearcap-api.onrender.com/health) |
| **Soroban Contract (`spend_vault`)** | `CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A` | [View Contract ↗](https://stellar.expert/explorer/testnet/contract/CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A) |
| **Native XLM SAC (SEP-41 Token)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [View Asset Contract ↗](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Soroban RPC / Horizon** | `https://soroban-testnet.stellar.org` / `https://horizon-testnet.stellar.org` | Stellar Testnet |

> **Cold-Start Note (Render Free Tier):** The hosted API runs on Render's free plan and sleeps after inactivity, so the first request may take **~45–60 seconds** to wake. The frontend handles this automatically (`fetchStateWithWakeRetry` in `apps/web/src/api.ts`), displaying a live *"Waking Clearcap Treasury Engine on Stellar Testnet..."* progress screen and retrying until the node responds.

### Verified Stellar Testnet Receipts

| Transaction | Network | Hash & Explorer Proof |
| --- | --- | --- |
| **Verified Testnet Settlement #1** | Stellar Testnet | [`70b74214...8eff8a` ↗](https://stellar.expert/explorer/testnet/tx/70b7421454c61b42c5818d1ba6114dda4f3919c61e4ff798319093f2d48eff8a) |
| **Verified Testnet Settlement #2** | Stellar Testnet | [`11bda026...666e7a` ↗](https://stellar.expert/explorer/testnet/tx/11bda026f24924d3c4e89b976383a28ce40250150a231041ca280f52b6666e7a) |
| **Live Telegram Governance TX** (`@ClearCapGuardBot`) | Stellar Testnet | [`d75c0212...cb9d6a` ↗](https://stellar.expert/explorer/testnet/tx/d75c021279faeaec53da8500c7bc0fca6253366b00a48f3860a67bc0fccb9d6a) |

### 2-Minute Judge Walkthrough

1. **Launch an isolated company workspace:** Open [clearcap-344s.vercel.app](https://clearcap-344s.vercel.app) *(first load may take ~45–60s if Render's free tier is asleep; the wake screen retries automatically)*, enter a company name (or optionally click **Connect Varial / Freighter Wallet**), and click **Launch Company Treasury (25 XLM Testnet)**. ClearCap provisions an isolated Testnet owner account, funds it via Friendbot, deposits `25.00 XLM` into `spend_vault`, and issues starter card **"Operations AI Agent"** (`1.00 XLM` per-tx cap, `3.00 XLM` rolling 24h cap, `3 tx / 60s` Velocity Guard, approved for `CloudCompute API` and `MarketData Pro`).
2. **Run a valid `x402` charge & inspect the on-chain trace:** Open **Live Charge & Fraud Test**, optionally pick an **Agent Intent** preset chip (e.g., `"Pull Q4 SEC filings"`), and click **Run Valid Charge (`0.50 XLM`)**. ClearCap hits the live HTTP `402` vendor paywall, settles `0.50 XLM` through `spend_vault`, unlocks the GPU inference payload via `PAYMENT-SIGNATURE`, and renders a 3-step **View On-Chain Verification** drawer linking directly to the Stellar Expert transaction and on-chain receipt ID.
3. **Trigger Intent-Aware Escalations & Runaway Loop Circuit Breaker:**
   - Click **Attempt 2.50 XLM Charge** (`Exceeds Cap 2.5x` / `ExceedsPerTxLimit` `#10`) or **Attempt Unapproved Vendor** (`Unlisted Merchant` / `MerchantNotAllowed` `#9`). Soroban blocks the spend (`0.00 XLM` moved) and opens a live 5-minute Spend Escalation with the quoted **Agent Intent** and **Risk Badge** in both **Guard & Approvals** and `@ClearCapGuardBot` (pair in 5 seconds via **Guard & Approvals → Open in Telegram**). Tap **Approve 1-Time Override**, **Deny**, or **Freeze Vault On-Chain** — the dashboard updates live in real time.
   - Click **Simulate Runaway Agent Loop** on an active card to fire 4 rapid under-cap micro-charges (~350ms apart): Charges 1–3 settle normally while Charge 4 trips the Velocity Guard, auto-freezing the card on Soroban Testnet (`set_card_frozen`) with zero human delay and pushing a 1-tap `🔓 Unfreeze Card On-Chain` alert to Telegram & **Guard & Approvals**.
4. **Connect an External Agent (MCP / SDK / `curl`), Test Escrow & Export CSV:**
   - In **Cards & Treasury**, click **Connect Agent** on any card for copy-ready **Cursor / Claude MCP** (`POST /api/mcp`), **Node / Python Drop-In** (`POST /api/agent/fetch`), and **Terminal `curl` Test** snippets (with a **Valid Charge** vs. **Trigger Policy Escalation (Pings Telegram)** toggle), or run the 1-click **Run Live Proxy Test**.
   - In **Hired Agent Escrow**, click **Lock Funds in Escrow** for `Research Agent #4`, click **Deliver Work**, and test **Approve & Pay** or **Dispute & Clawback**.
   - In **Receipts & Audit Log**, expand any row's **Proof** trace and click **Download CSV** to export `clearcap-audit-ledger.csv`.

---

## Real-Time Governance, Circuit Breaker & MCP Capabilities

### 1. Autonomous Runaway Loop Circuit Breaker (Velocity Guard)

Even when every individual API call stays below a card's per-transaction limit, a buggy retry loop can drain a daily budget in seconds. ClearCap's **Velocity Guard** ([apps/server/src/velocity.ts](apps/server/src/velocity.ts)) tracks a rolling 60-second attempt window per Spend Card (`maxChargesPerMinute`, defaulting to `3 tx / 60s`, exposed as `velocityLimitPerMin`) across `POST /api/cards/:id/charge`, `POST /api/agent/fetch`, and MCP `clearcap_pay_x402`:

- **Zero-Delay On-Chain Auto-Freeze:** When a card exceeds its rolling 60-second charge limit, ClearCap rejects the request immediately (`HTTP 429` with `Runaway velocity loop detected: <N> charges in <S>s`), automatically calls Soroban `set_card_frozen(cardId, true)` on Stellar Testnet, records a `RUNAWAY_VELOCITY` audit & escalation entry with the freeze TX hash, and pushes a `🛑 Runaway Loop Auto-Frozen On-Chain` Telegram alert with a 1-tap **`🔓 Unfreeze Card On-Chain`** button.
- **Clean Recovery (`POST /api/cards/:id/unfreeze`):** Restores the card on-chain via `set_card_frozen(cardId, false)` and clears its rolling velocity window from either Telegram or the dashboard.
- **1-Click Live Simulator:** Inside **Live Charge & Fraud Test**, **Simulate Runaway Agent Loop** fires 4 rapid under-cap micro-charges (~350ms apart) with a live 4-step progress strip showing Charges 1–3 settling and Charge 4 tripping the circuit breaker with a clickable Stellar Expert freeze TX receipt.

### 2. Two-Way Telegram Pocket CFO (`@ClearCapGuardBot` + On-Chain Kill-Switch)

ClearCap pairs hard `spend_vault` smart-contract limits with an interactive two-way Telegram bot ([apps/server/src/telegram.ts](apps/server/src/telegram.ts), zero SDK dependencies — native `fetch` + `node:crypto`):

- **5-Second Deep-Link Pairing (Zero BotFather Setup):** Click **Guard & Approvals → Open in Telegram** to open `t.me/ClearCapGuardBot?start=<workspaceId>` and tap **Start**. Every alert is also mirrored live inside the dashboard's **Guard & Approvals** drawer so judges can test end-to-end with or without Telegram.
- **Inline Escalation & Recovery Actions:** Policy violations open a 5-minute TTL Spend Escalation with 1-tap Telegram & dashboard buttons:
  - **Approve 1-Time Override:** Executes a single Testnet settlement (debits `spend_vault` treasury and settles to the vendor without weakening the card's on-chain policy limits) and posts the Stellar Expert TX proof.
  - **Deny:** Cleanly rejects the request (`0.00 XLM` moved).
  - **Freeze Card On-Chain:** Calls `spend_vault::set_card_frozen(..., true)` live on Stellar Testnet, locking that agent card's spending immediately.
  - **Unfreeze Card On-Chain:** Calls `spend_vault::set_card_frozen(..., false)` and resets the card's velocity window (`unfreeze:<cardId>`).
- **Pocket CFO Slash Commands (Auto-Registered via `setMyCommands`):**
  - `/status` — Live Stellar Testnet vault balance, active vs. frozen cards, today's total spend, and pending escalation count.
  - `/panic` — Emergency kill-switch freezing every active Spend Card in the workspace on-chain with per-card Stellar Expert TX links.
  - `/unfreeze` — Lists frozen cards with 1-tap `🔓 Unfreeze <Card Name>` inline buttons.
  - `/help` — Concise command & governance reference.
- **Verified Live Telegram Governance TX:** [`d75c0212...cb9d6a` on Stellar Expert ↗](https://stellar.expert/explorer/testnet/tx/d75c021279faeaec53da8500c7bc0fca6253366b00a48f3860a67bc0fccb9d6a)

### 3. Live Zero-Dependency HTTP MCP Server (`POST /api/mcp`) & Connect Agent Modal

ClearCap exposes a native JSON-RPC 2.0 **Model Context Protocol (MCP)** server at `POST /api/mcp` authenticated via `Authorization: Bearer <agentKey>` (or `x-agent-key`) that resolves the exact workspace & Spend Card globally:

- **Protocol Support:** Handles `initialize` (`protocolVersion: "2025-03-26"`, `serverInfo: { name: "clearcap-stellar-mcp", version: "1.0.0" }`, `capabilities: { tools: {} }`), `tools/list`, and `tools/call`.
- **Exposed MCP Tools:**
  1. `clearcap_check_budget` — Returns live Stellar Testnet treasury balance, per-tx cap, remaining rolling 24h cap, approved merchants, `velocityLimitPerMin`, recent 60s velocity usage, and frozen status.
  2. `clearcap_pay_x402` — Accepts `url`, optional `amount`, `merchant`, and `agentIntent`, executing through ClearCap's full policy engine, Velocity Guard, escalation flow, and `x402` settlement rail and returning structured JSON receipt / TX hash or escalation ID.
- **Connect Agent in 10 Seconds Modal:** Every Spend Card in **Cards & Treasury** includes a **Connect Agent** button opening 3 pre-filled, copy-ready tabs using that card's real agent key and live API origin:
  1. **Cursor / Claude MCP** (`mcpServers` JSON pointing to `<API_URL>/api/mcp` with Bearer header).
  2. **Node / Python Drop-In** (minimal `fetch` and `requests` snippets calling `<API_URL>/api/agent/fetch` with `agentIntent`).
  3. **Terminal `curl` Test** (with a 1-click toggle between **Valid Charge** and **Trigger Policy Escalation (Pings Telegram)**).

### 4. Intent-Aware Escalations & Risk Badges

- **Structured `agentIntent` (max 160 chars):** Accepted across `POST /api/cards/:id/charge`, `POST /api/agent/fetch`, and MCP `clearcap_pay_x402` — with 3 quick-fill preset chips (`"Pull Q4 SEC filings"`, `"Buy high-res satellite tile"`, `"Retry failed inference batch"`) in **Live Charge & Fraud Test**.
- **Auto-Computed Risk Badges:** Every policy block or velocity trip automatically computes a human-readable `riskBadge` (`Exceeds Cap 2.5x`, `Daily Cap Breach`, `Unlisted Merchant`, `Runaway Loop (4 tx / 60s)`) persisted on escalations (`GET /api/escalations`), displayed in Terracotta/Crimson pills alongside the quoted intent inside **Guard & Approvals**, and embedded directly in `@ClearCapGuardBot` Telegram alerts (`💬 Intent: "..."`).

---

## What Clearcap Solves & Core Capabilities

Autonomous agents and delegated contractors increasingly pay usage-based APIs and subcontract work to other agents. Handing an agent a raw private key or uncapped payment credential turns a single prompt injection, retry loop, or malicious endpoint into a total treasury drain. Clearcap separates **treasury custody** from **scoped execution authority** at the smart-contract layer.

### Core Capabilities Implemented in Code

- **Soroban `spend_vault` On-Chain Policy Engine ([contracts/spend_vault/src/lib.rs](contracts/spend_vault/src/lib.rs)):**
  Multi-treasury SEP-41 token vault (`deposit_treasury`, `withdraw_treasury`) supporting native XLM SAC and any SEP-41 asset (e.g., USDC SAC). Each issued Spend Card has its own independent Stellar `spender` keypair and enforces **7 on-chain controls** atomically inside `enforce_policy_and_debit`:
  1. **1-Click Kill Switch (`CardFrozen` `#7`):** Owner toggles `set_card_frozen` on-chain; all spends and escrow locks immediately fail.
  2. **Card Expiry (`CardExpired` `#8`):** Checked against `env.ledger().timestamp()`.
  3. **Approved Vendor Allowlist (`MerchantNotAllowed` `#9`):** Restricts charges to explicit merchant Stellar addresses when `allowed_merchants` is non-empty.
  4. **Per-Transaction Cap (`ExceedsPerTxLimit` `#10`):** Rejects any single charge above `per_tx_limit`.
  5. **Rolling 24-Hour Budget (`ExceedsDailyLimit` `#11`):** Tracks `spent_today` and resets automatically once `86,400` seconds elapse since `window_start`.
  6. **Treasury Solvency (`InsufficientTreasury` `#12`):** Verifies the owner's `TreasuryBalance(owner, token)` covers the full debit.
  7. **Strict Role Separation (`Unauthorized` `#6`):** Only `owner` withdraws treasury, updates card policy (`update_card_policy`), or freezes cards; only `spender` calls `spend` / `create_escrow`; only `worker` calls `submit_deliverable`; `owner` or `hirer` calls `approve_escrow` / `dispute_and_refund`.
- **Live HTTP `402` (`x402`) Vendor Paywall & Cryptographic Settlement Verification ([apps/server/src/index.ts](apps/server/src/index.ts)):**
  Implements a full `x402Version: 2` challenge-response protocol on `POST /api/vendors/:vendorId/service`:
  1. Unauthenticated request returns HTTP `402` with a base64 `PAYMENT-REQUIRED` header (`scheme: "exact"`, `network: "stellar:testnet"`, `asset`, `amountXlm`, `payTo`).
  2. Clearcap submits `spend(...)` on `spend_vault` signed by the card's independent spender account.
  3. On approval, Clearcap retries with a base64 `PAYMENT-SIGNATURE` header (`{ txHash, cardId, receiptId }`).
  4. The vendor verifies transaction finality via Soroban RPC `getTransaction`, returns a base64 `PAYMENT-RESPONSE` header, and unlocks the API payload (`HTTP 200`).
- **External AI Agent x402 Proxy Gateway (`POST /api/agent/fetch`):**
  Every Spend Card mints a scoped `cc_live_<24-hex>` API key (`apps/server/src/store.ts`). External agents, scripts, or LLM tool runners call `POST /api/agent/fetch` with `x-clearcap-key` (or `Authorization: Bearer <key>`) and a `targetUrl` without ever touching Stellar private keys or XDR signing. Clearcap intercepts HTTP `402` challenges, enforces the card's on-chain policy (returning `HTTP 403` with exact `VaultError` details on block), settles on-chain, unlocks the upstream response, and logs the full `VerificationTrace`.
- **Agent-to-Agent Task Escrow & Dispute Clawback:**
  Hiring agents lock card-governed funds on-chain (`create_escrow`, enforcing per-tx limit, daily cap, expiry, and kill-switch state). The hired sub-agent (`Research Agent #4`) signs `submit_deliverable`; the company owner or hirer either calls `approve_escrow` (transferring XLM to the worker and recording `ReceiptKind::EscrowPayout`) or `dispute_and_refund` (crediting locked funds straight back to `TreasuryBalance`).
- **Multi-Tenant Isolated Workspaces & Varial / Freighter Wallet Identity ([apps/web/src/wallet.ts](apps/web/src/wallet.ts), [apps/server/src/store.ts](apps/server/src/store.ts)):**
  Each browser session receives an isolated workspace ID (`ws_*`) sent via `X-Clearcap-Workspace` with its own on-chain treasury owner keypair and persisted workspace ledger (`data/workspaces/<id>.json`). Users can also connect a Stellar wallet via `@stellar/varial-sdk` (Varial / Freighter) to switch to a wallet-scoped workspace (`wallet_<G...>`), rename workspaces inline, spin up fresh sessions, or reset a single workspace without affecting others.
- **Audit Ledger, Expandable On-Chain Proofs & Accounting CSV Export:**
  Every treasury movement, settled `x402` charge, escrow lifecycle event, and pre-settlement fraud block is recorded with an expandable 3-step verification trace (`apps/web/src/components/VerificationDrawer.tsx`), direct Stellar Expert links, and 1-click CSV export (`GET /api/ledger/export.csv`).

---

## System Architecture & Payment Flow

```mermaid
flowchart LR
    UI["Web App (apps/web) — React + Vite + Varial SDK"]
    EXT["External AI Agent (x-clearcap-key: cc_live_...)"]
    API["Clearcap API & x402 Gateway (apps/server)"]
    VEND["x402 Vendors (POST /api/vendors/:id/service)"]
    VAULT["Soroban spend_vault (CA3BAG...2745A)"]
    SAC["SEP-41 Token (Native XLM SAC)"]

    UI -->|"X-Clearcap-Workspace"| API
    EXT -->|"POST /api/agent/fetch"| API
    API -->|"1. Request -> HTTP 402 PAYMENT-REQUIRED"| VEND
    API -->|"2. spend / create_escrow (card spender)"| VAULT
    VAULT -->|"3a. Policy pass -> SEP-41 transfer + Receipt"| SAC
    VAULT -.->|"3b. Policy fail -> VaultError #6-#12 (0 XLM)"| API
    API -->|"4. PAYMENT-SIGNATURE -> RPC check -> HTTP 200"| VEND
```

### Engineering Safeguards

- **Serialized Transaction Queue (`withTxLock` in [apps/server/src/stellar.ts](apps/server/src/stellar.ts)):** Prevents Stellar account sequence-number collisions under concurrent card or workspace operations.
- **Atomic JSON Persistence (`atomicWriteJson` in [apps/server/src/store.ts](apps/server/src/store.ts)):** Writes workspace state (`data/workspaces/<id>.json`) and local Testnet keypairs (`.clearcap-keys.json`) via temp-file rename with a Windows lock fallback.
- **Contract-ID Drift Detection:** On load, `hydrateWorkspaceState` verifies the persisted `contractId` matches the active `CONTRACT_ID` so local caches never desync from on-chain IDs.
- **Proxy Loop & Hairpin Protection (`resolveProxyTargetUrl` in [apps/server/src/index.ts](apps/server/src/index.ts)):** Blocks recursive calls to `/api/agent/fetch` and routes same-host vendor calls safely to `127.0.0.1:${PORT}`.

---

## Soroban Smart Contract Reference

**Source:** [contracts/spend_vault/src/lib.rs](contracts/spend_vault/src/lib.rs) · **Tests:** [contracts/spend_vault/src/test.rs](contracts/spend_vault/src/test.rs) · **SDK:** `soroban-sdk = "29.0.1"` (`#![no_std]`)

### Public Contract Entrypoints (15 Functions)

| Category | Function | Auth Required | Behavior |
| --- | --- | --- | --- |
| **Treasury** | `deposit_treasury(owner, token, amount)` | `owner` | Transfers SEP-41 tokens into vault; credits `TreasuryBalance(owner, token)` |
| **Treasury** | `withdraw_treasury(owner, token, amount)` | `owner` | Debits `TreasuryBalance(owner, token)` and transfers tokens back to `owner` |
| **Treasury** | `get_treasury_balance(owner, token) -> i128` | Read-only | Returns current deposited vault balance in stroops |
| **Spend Cards** | `issue_card(owner, spender, label, token, per_tx_limit, daily_limit, allowed_merchants, expires_at) -> u64` | `owner` | Issues card with policy limits, merchant allowlist, and expiry; emits `CardIssued` |
| **Spend Cards** | `set_card_frozen(owner, card_id, frozen)` | `owner` | 1-click on-chain kill switch (verifies `card.owner == owner`) |
| **Spend Cards** | `update_card_policy(owner, card_id, per_tx_limit, daily_limit, allowed_merchants, expires_at)` | `owner` | Updates live spend caps, allowlist, and expiry (verifies `card.owner == owner`) |
| **Spend Cards** | `spend(card_id, merchant, amount, memo) -> u64` | `card.spender` | Runs full policy check, debits treasury, pays `merchant`, writes `ReceiptKind::DirectSpend`, emits `SpendSettled` |
| **Task Escrow** | `create_escrow(card_id, worker, amount, task_desc) -> u64` | `card.spender` | Enforces card limits & freeze state, locks funds from treasury (`EscrowStatus::Funded`), emits `EscrowCreated` |
| **Task Escrow** | `submit_deliverable(escrow_id, deliverable)` | `escrow.worker` | Attaches deliverable string and transitions `Funded -> Submitted` |
| **Task Escrow** | `approve_escrow(escrow_id, approver) -> u64` | `hirer` or `owner` | Transfers locked funds to `worker`, writes `ReceiptKind::EscrowPayout`, emits `EscrowReleased` |
| **Task Escrow** | `dispute_and_refund(escrow_id, caller)` | `owner` or `hirer` | Marks `EscrowStatus::Refunded`, returns locked amount to `TreasuryBalance`, emits `EscrowRefunded` |
| **Getters** | `get_card(card_id)` / `get_escrow(escrow_id)` / `get_receipt(receipt_id)` / `get_counts()` | Read-only | Inspect on-chain `SpendCard`, `TaskEscrow`, `Receipt`, and `(cards, escrows, receipts)` totals |

### On-Chain Error Codes (`VaultError`)

| Code | Variant | Trigger Condition |
| --- | --- | --- |
| `#1` | `InvalidAmount` | Non-positive deposit, withdrawal, spend, or escrow amount |
| `#2` | `InvalidLimits` | `per_tx_limit <= 0`, `daily_limit <= 0`, or `per_tx_limit > daily_limit` |
| `#3`–`#5` | `CardNotFound` / `EscrowNotFound` / `ReceiptNotFound` | Lookup for non-existent ID |
| `#6` | `Unauthorized` | Caller does not hold required `owner` / `hirer` role |
| `#7` | `CardFrozen` | Spend or escrow attempted while card kill switch is active |
| `#8` | `CardExpired` | Ledger timestamp exceeds `card.expires_at` |
| `#9` | `MerchantNotAllowed` | `merchant` is absent from non-empty `card.allowed_merchants` |
| `#10` | `ExceedsPerTxLimit` | Single charge or escrow exceeds `card.per_tx_limit` |
| `#11` | `ExceedsDailyLimit` | Rolling 24-hour (`86,400s`) `spent_today + amount` exceeds `card.daily_limit` |
| `#12` | `InsufficientTreasury` | Owner's `TreasuryBalance` cannot cover requested debit |
| `#13` | `InvalidEscrowStatus` | Action invalid for current `EscrowStatus` (e.g., approving a refunded escrow) |
| `#14` | `Overflow` | Checked arithmetic (`checked_add` / `checked_sub`) overflow guard |

### Storage TTL Hygiene & Unit Tests

- All persistent ledger entries (`TreasuryBalance`, `Card`, `Escrow`, `Receipt`) and instance counters automatically extend TTL on write (`threshold = 17_280`, `bump = 518_400` ledgers).
- [contracts/spend_vault/src/test.rs](contracts/spend_vault/src/test.rs) covers **7 unit tests**:
  1. `test_deposit_issue_and_valid_spend_creates_receipt`
  2. `test_blocks_spend_exceeding_per_tx_limit`
  3. `test_blocks_spend_exceeding_daily_limit_and_resets_after_24h`
  4. `test_blocks_unapproved_merchant_when_allowlist_set`
  5. `test_kill_switch_freeze_blocks_spend`
  6. `test_agent_escrow_full_hire_submit_and_approve_payout`
  7. `test_agent_escrow_dispute_clawback_returns_funds_to_treasury`

---

## Backend API & External Agent Gateway

**Source:** [apps/server/src/index.ts](apps/server/src/index.ts)

Tenant-scoped routes read `X-Clearcap-Workspace` (defaulting to `"default"`). `/api/ledger/export.csv` also accepts `?workspace=<id>`.

| Method & Path | Purpose |
| --- | --- |
| `GET /` · `GET /health` | Service status, active network (`stellar:testnet`), and deployed `contractId` |
| `GET /api/state` | Workspace state, KPIs, and live on-chain balance + card policy sync |
| `PATCH /api/workspace` | Rename workspace company label (`{ companyName }`) |
| `POST /api/workspace/bootstrap` | Fund Testnet accounts via Friendbot, deposit `25 XLM`, and issue starter card |
| `POST /api/workspace/reset` | Reset active workspace keys & local state without affecting other tenants |
| `POST /api/treasury/deposit` · `/withdraw` | Move XLM between owner wallet and `spend_vault` (`{ amountXlm }`) |
| `POST /api/cards` | Issue scoped Spend Card (`velocityLimitPerMin: 3`, dedicated spender account & `cc_live_*` key) |
| `POST /api/cards/:id/freeze` | Toggle on-chain freeze kill switch (`{ frozen }`) |
| `POST /api/cards/:id/unfreeze` | Unfreeze Spend Card on-chain (`set_card_frozen(false)`) and clear its rolling 60s velocity window |
| `PUT /api/cards/:id/policy` | Update per-tx cap, daily cap, vendor allowlist, and expiry on-chain |
| `POST /api/cards/:id/charge` | Execute `x402` challenge → Velocity Guard → Soroban `spend` → unlock flow (accepts optional `agentIntent`) |
| `POST /api/agent/fetch` | **External AI Agent x402 Proxy** (`Authorization: Bearer`, `x-agent-key`, or `x-clearcap-key`) with `agentIntent` & Velocity Guard |
| `POST /api/mcp` | **Live HTTP MCP Server (JSON-RPC 2.0)** exposing `clearcap_check_budget` & `clearcap_pay_x402` |
| `POST /api/vendors/:vendorId/service` | Live HTTP `402` paywall (`cloudcompute`, `marketdata`, `roguevendor`) |
| `POST /api/escrows` | Lock card-governed task escrow for `Research Agent #4` |
| `POST /api/escrows/:id/deliver` | Worker submits deliverable on-chain (`submit_deliverable`) |
| `POST /api/escrows/:id/approve` | Approve milestone and release payout + audit receipt (`approve_escrow`) |
| `POST /api/escrows/:id/dispute` | Dispute deliverable and claw funds back to treasury (`dispute_and_refund`) |
| `GET /api/escalations` | List workspace Spend Escalations (`riskBadge`, `agentIntent`), card statuses & Telegram Guard deep link |
| `POST /api/escalations/:id/resolve` | Resolve escalation (`approve` 1-time Testnet override, `deny`, or `freeze` card on-chain) |
| `POST /api/telegram/webhook` | Native Telegram webhook (`/start`, `/status`, `/panic`, `/unfreeze`, `/help` & inline governance callbacks) |
| `GET /api/ledger/export.csv` | Download `clearcap-audit-ledger.csv` with policy rules and Stellar Expert URLs |

### External AI Agent Proxy & MCP Examples

Grab any Spend Card's scoped `cc_live_*` key from **Cards & Treasury → Connect Agent**:

```bash
# Direct x402 Proxy (with Agent Intent)
curl -X POST "https://clearcap-api.onrender.com/api/agent/fetch" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer cc_live_YOUR_CARD_API_KEY" \
  -d '{
    "targetUrl": "https://clearcap-api.onrender.com/api/vendors/cloudcompute/service",
    "method": "POST",
    "agentIntent": "Pull Q4 SEC filings"
  }'
```

```json
// Cursor / Claude MCP configuration (POST /api/mcp)
{
  "mcpServers": {
    "clearcap": {
      "url": "https://clearcap-api.onrender.com/api/mcp",
      "headers": {
        "Authorization": "Bearer cc_live_YOUR_CARD_API_KEY"
      }
    }
  }
}
```

- **Policy Approved (`HTTP 200`):** Returns `txHash`, `receiptId`, `paidXlm`, unlocked `vendorResponse`, and `verificationTrace`.
- **Policy Blocked (`HTTP 403`):** Returns `blocked: true`, `riskBadge`, `escalationId`, exact Soroban `errorCode` / `errorName`, and dispatches an instant escalation alert to Telegram & **Guard & Approvals**.
- **Velocity Breaker Tripped (`HTTP 429`):** Automatically freezes the Spend Card on Soroban Testnet (`RUNAWAY_VELOCITY`), returns `freezeTxHash`, and pushes a 1-tap unfreeze alert to Telegram.
- **Non-402 Endpoint (`HTTP 200`):** Passes through upstream response directly (`passthrough: true`).

---

## Repository Structure

```text
clearcap/
├── contracts/spend_vault/
│   ├── Cargo.toml                 # soroban-sdk 29.0.1, release opt-level="z"
│   └── src/
│       ├── lib.rs                 # SpendVault contract, 15 entrypoints, 14 VaultError codes
│       └── test.rs                # 7 Soroban Rust unit tests
├── apps/server/
│   ├── .env.example               # Backend Testnet defaults + optional Telegram Guard env template
│   └── src/
│       ├── index.ts               # Express API, x402 paywall, /api/agent/fetch proxy, /api/mcp, escalations & webhook
│       ├── stellar.ts             # Soroban RPC client, override settlement, tx lock queue, Friendbot funding
│       ├── store.ts               # Per-workspace atomic JSON persistence, escalations & API key/chat lookups
│       ├── telegram.ts            # Native fetch/crypto Telegram Pocket CFO (@ClearCapGuardBot)
│       └── velocity.ts            # Rolling 60s Velocity Guard circuit breaker, intent sanitizer & risk badges
├── apps/web/
│   ├── .env.example               # Frontend API & contract env template
│   ├── vercel.json                # Vercel SPA rewrites & workspace install command
│   ├── vite.config.ts             # Local dev proxy (/api & /health -> :4000)
│   └── src/
│       ├── App.tsx                # Cold-start wake armor, centered workspace shell & live escalation/card polling
│       ├── api.ts                 # Typed API client, workspace header scoping, wake-retry & 429 handling
│       ├── wallet.ts              # Varial / Freighter integration (@stellar/varial-sdk)
│       └── components/
│           ├── WelcomeScreen.tsx      # 1-click company treasury launch & wallet onboarding
│           ├── WalletBar.tsx          # Active workspace balance, Guard & Approvals trigger & wallet switcher
│           ├── ApprovalsDrawer.tsx    # Slide-over Telegram pairing, risk badges, quoted intent & unfreeze controls
│           ├── CardsTreasuryTab.tsx   # KPIs, treasury liquidity, 2-col Spend Cards, Connect Agent MCP/SDK/curl modal
│           ├── LiveChargeTab.tsx      # Intent presets, 4 x402/fraud tests & 1-click Runaway Agent Loop Simulator
│           ├── EscrowTab.tsx          # Sub-agent escrow lock, deliverable submission, approve & clawback
│           ├── ReceiptsLedgerTab.tsx  # Filterable audit log, inline proofs & CSV download
│           └── VerificationDrawer.tsx # 3-step x402 + Soroban on-chain verification trace
├── scripts/dev.mjs                # Concurrent @clearcap/server + @clearcap/web runner
├── render.yaml                    # Render free-tier web service blueprint
├── .env.example                   # Root zero-secret environment template
└── package.json                   # npm workspaces root scripts
```

---

## Local Development, Testing & Deployment

### Prerequisites

- **Node.js 20+** and **npm 10+**
- *(Optional, for contract tests or Wasm rebuilds)* Rust toolchain + `stellar` CLI

### Environment Variables (Zero Secrets Required)

Copy the root template (or configure workspace `.env` files):

```powershell
# Windows PowerShell
Copy-Item .env.example .env
```

```bash
# macOS / Linux
cp .env.example .env
```

No private keys are required in `.env`. On first launch, `apps/server` generates local Stellar Testnet keypairs in gitignored `.clearcap-keys.json`, stores isolated workspace state in gitignored `data/workspaces/<id>.json`, and funds accounts via Friendbot when you launch a workspace.

| Variable | Location | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | `apps/server` | `4000` | Express server listen port |
| `CORS_ORIGIN` | `apps/server` | `*` | Allowed browser origin (`*` allows all) |
| `STELLAR_NETWORK` | `apps/server` | `TESTNET` | Target Stellar network |
| `STELLAR_RPC_URL` | `apps/server` | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint |
| `STELLAR_HORIZON_URL` | `apps/server` | `https://horizon-testnet.stellar.org` | Horizon endpoint for native XLM balances |
| `FRIENDBOT_URL` | `apps/server` *(optional)* | `https://friendbot.stellar.org` | Testnet account faucet |
| `CONTRACT_ID` | `apps/server` | `CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A` | Deployed `spend_vault` contract ID |
| `XLM_SAC` | `apps/server` | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | SEP-41 token address used by treasury |
| `TELEGRAM_BOT_TOKEN` | `apps/server` *(optional)* | *(unset)* | Telegram Bot API token for `@ClearCapGuardBot` live alerts & webhook registration |
| `TELEGRAM_BOT_USERNAME` | `apps/server` *(optional)* | *(unset)* | Bot username (without `@`, e.g., `ClearCapGuardBot`) used for deep-link pairing |
| `TELEGRAM_WEBHOOK_SECRET` | `apps/server` *(optional)* | *(unset)* | Shared secret verified against `X-Telegram-Bot-Api-Secret-Token` via `crypto.timingSafeEqual` |
| `PUBLIC_API_URL` | `apps/server` *(optional)* | *(unset)* | Public HTTPS API origin used to auto-register `POST /api/telegram/webhook` on startup |
| `VITE_API_URL` | `apps/web` | `""` *(uses Vite proxy locally)* | Deployed API origin (e.g., `https://clearcap-api.onrender.com`) |
| `VITE_CONTRACT_ID` | `apps/web` *(optional)* | `CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A` | Contract reference in `apps/web/.env.example` |

> **Graceful Local Degradation (Telegram Optional):** All four Telegram server variables (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, `PUBLIC_API_URL`) are completely optional. When omitted in local development or judge clones, Telegram API calls are skipped silently with zero crashes, and every Spend Escalation, 1-time Testnet override, deny, and on-chain freeze action works natively inside the dashboard's **Guard & Approvals** drawer.

### Run Locally & Verify

```powershell
# 1. Install workspace dependencies
npm install

# 2. Start API (:4000) and Web (:5173) concurrently
npm run dev

# 3. Run all 7 Soroban Rust unit tests
npm run test:contract

# 4. Build Wasm contract (optional)
npm run build:contract

# 5. Type-check and build both server and web for production
npm run build
```

Local URLs:
- **Web App:** `http://localhost:5173`
- **API & x402 Paywall:** `http://localhost:4000`

### Cloud Deployment

- **Backend API on Render ([render.yaml](render.yaml)):** Preconfigured Node service (`clearcap-api`) running `npm install --include=dev && npm run build:server` and `npm run start`, with health check `/health` and Testnet environment variables.
- **Frontend on Vercel ([apps/web/vercel.json](apps/web/vercel.json)):** Deploy with Root Directory `apps/web` and set `VITE_API_URL=https://clearcap-api.onrender.com`.

---

## Current Scope & Roadmap

### Shipped Live on Stellar Testnet

- Multi-treasury `spend_vault` Soroban contract (`soroban-sdk 29.0.1`) with SEP-41 token support, scoped Spend Cards, live on-chain policy updates, kill-switch freezing, on-chain receipts, task escrow, and dispute clawback (7/7 Rust unit tests passing).
- Live HTTP `402` (`x402Version: 2`) vendor paywall verification backed by Soroban RPC settlement checks.
- Scoped `cc_live_*` External AI Agent proxy (`POST /api/agent/fetch`) and zero-dependency HTTP MCP Server (`POST /api/mcp` exposing `clearcap_check_budget` & `clearcap_pay_x402`) with a 3-tab **Connect Agent** modal (Cursor/Claude MCP, Node/Python, `curl`).
- Autonomous **Velocity Guard** runaway loop circuit breaker (`3 tx / 60s`) with zero-delay on-chain auto-freeze (`set_card_frozen`), `POST /api/cards/:id/unfreeze`, and a 1-click **Simulate Runaway Agent Loop** UI test.
- Two-way Telegram Pocket CFO ([`@ClearCapGuardBot`](https://t.me/ClearCapGuardBot)) with `/status`, `/panic`, `/unfreeze`, `/help`, 5-minute TTL Intent-Aware Spend Escalations & Risk Badges mirrored live in the dashboard **Guard & Approvals** drawer.
- Multi-tenant isolated workspaces (`ws_*` and Varial / Freighter `wallet_*`), cold-start wake recovery, expandable on-chain verification traces, and accounting CSV export.

### Next Milestones

- **Circle USDC Mainnet Vaults:** Toggle between native XLM SAC and Mainnet USDC SAC so teams set fiat-denominated agent budgets.
- **WebAuthn / Passkey Smart-Account Governance:** Upgrade treasury owner authorization from managed demo keys to passkey and multi-sig CFO approvals on Stellar.
- **Idle Treasury Yield via Blend:** Route unallocated treasury reserves into Stellar Blend liquidity pools while keeping active card spend buffers liquid.
- **Real-Time Fraud Webhooks & Slack Alerts:** Push immediate notifications on blocked `VaultError` events, high daily cap utilization, and escrow deliverable submissions.
