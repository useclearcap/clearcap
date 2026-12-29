import "dotenv/config";
import cors from "cors";
import express, { type Request, type Response } from "express";
import {
  CONTRACT_ID,
  ContractCallError,
  XLM_SAC_ADDRESS,
  approveTaskEscrow,
  createTaskEscrow,
  depositTreasury,
  disputeTaskEscrow,
  executeCardSpend,
  executeOverrideSettlement,
  fundCoreAccounts,
  getNativeXlmBalance,
  getOnChainCard,
  getOwnerPublicKey,
  getTreasuryBalance,
  getVendorByAddress,
  getVendorById,
  getVendorsPublic,
  getWorkerPublic,
  issueCard,
  resetWorkspaceKeys,
  setCardFrozen,
  submitTaskDeliverable,
  updateCardPolicy,
  verifySettledTransaction,
  withdrawTreasury,
} from "./stellar.js";
import {
  type EscalationResolutionSource,
  type SpendEscalation,
  type StoredCard,
  type StoredEscrow,
  type VerificationTrace,
  appendLedgerEntry,
  createSpendEscalation,
  ensureDataDir,
  expireStaleEscalations,
  findCardByApiKey,
  findEscalationById,
  generateCardApiKey,
  inferWorkspaceIdentity,
  loadState,
  resetState,
  sanitizeCompanyName,
  sanitizeWorkspaceId,
  saveState,
} from "./store.js";
import {
  type TelegramUpdate,
  answerTelegramCallbackQuery,
  editEscalationResolutionMessage,
  escapeHtml,
  getTelegramBotUsername,
  getTelegramDeepLinkUrl,
  initTelegramBot,
  isTelegramConfigured,
  sendEscalationAlert,
  sendTelegramMessage,
  verifyTelegramWebhookSecret,
} from "./telegram.js";

// Ensure ephemeral cloud containers start with a valid data directory
ensureDataDir();

const PORT = Number(process.env.PORT ?? 4000);
const HOST = "0.0.0.0";
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";

const app = express();

app.use(
  cors({
    origin: CORS_ORIGIN === "*" ? true : CORS_ORIGIN,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
  }),
);
app.use(express.json({ limit: "1mb" }));

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function getRequestWorkspaceId(req: Request, allowQueryParam = false): string {
  const headerVal = req.header("X-Clearcap-Workspace");
  if (headerVal && headerVal.trim()) {
    return sanitizeWorkspaceId(headerVal);
  }
  if (allowQueryParam && typeof req.query.workspace === "string") {
    return sanitizeWorkspaceId(req.query.workspace);
  }
  return sanitizeWorkspaceId(undefined);
}

function formatError(err: unknown): string {
  if (err instanceof ContractCallError) {
    return err.blockedReason ?? err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return "Unexpected server error";
}

function roundXlm(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function buildVendorPayload(
  vendorId: string,
  vendorName: string,
  amountXlm: number,
  memo: string,
  txHash: string,
) {
  const generatedAt = new Date().toISOString();

  if (vendorId === "cloudcompute") {
    return {
      vendor: vendorName,
      service: "GPU Inference Cluster — H100 Batch API",
      jobId: `cc_job_${txHash.slice(0, 10)}`,
      model: "clearcap-analyst-70b-v2",
      tokensProcessed: 18_420,
      latencyMs: 614,
      amountPaidXlm: amountXlm,
      memo,
      generatedAt,
      summary:
        "Completed batch financial document extraction across 14 vendor filings with 99.4% schema confidence. Zero anomalous line items detected.",
    };
  }

  if (vendorId === "marketdata") {
    return {
      vendor: vendorName,
      service: "Institutional Treasury & FX Snapshot",
      feedId: `md_snap_${txHash.slice(0, 10)}`,
      amountPaidXlm: amountXlm,
      memo,
      generatedAt,
      quotes: [
        { pair: "EUR/USD", bid: "1.0842", ask: "1.0844", change24h: "+0.18%" },
        { pair: "XLM/USD", bid: "0.3125", ask: "0.3128", change24h: "+2.40%" },
        { pair: "US10Y", bid: "4.215%", ask: "4.218%", change24h: "-3 bps" },
      ],
      summary:
        "Live multi-venue FX and sovereign rate feed unlocked with verified settlement receipt.",
    };
  }

  return {
    vendor: vendorName,
    service: "Third-Party Data Feed",
    requestId: `rv_req_${txHash.slice(0, 10)}`,
    amountPaidXlm: amountXlm,
    memo,
    generatedAt,
    summary: "External third-party dataset delivered after payment verification.",
  };
}

function csvEscape(value: unknown): string {
  const str = value === undefined || value === null ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const ESCALATABLE_POLICY_ERROR_CODES = new Set<number>([
  9,  // MerchantNotAllowed (Unlisted merchant)
  10, // ExceedsPerTxLimit (Exceeds per-tx cap)
  11, // ExceedsDailyLimit (Exceeds 24h daily cap)
]);

type EscalationAction = "approve" | "deny" | "freeze";

const resolvingEscalations = new Set<string>();

function dispatchEscalationIfEligible(input: {
  workspaceId: string;
  cardId: number;
  agentName: string;
  vendor: string;
  vendorId?: string;
  payTo: string;
  endpoint: string;
  amountXlm: number;
  memo: string;
  reason: string;
  errorCode: number;
  errorName: string;
}): SpendEscalation | null {
  if (!ESCALATABLE_POLICY_ERROR_CODES.has(input.errorCode)) {
    return null;
  }

  const state = loadState(CONTRACT_ID, input.workspaceId);
  expireStaleEscalations(state);
  const escalation = createSpendEscalation(state, {
    cardId: input.cardId,
    agentName: input.agentName,
    vendor: input.vendor,
    vendorId: input.vendorId,
    payTo: input.payTo,
    endpoint: input.endpoint,
    amountXlm: input.amountXlm,
    memo: input.memo,
    reason: input.reason,
    errorCode: input.errorCode,
    errorName: input.errorName,
  });

  const chatId = state.telegramChatId;
  const companyName = state.companyName;
  if (chatId) {
    void sendEscalationAlert(chatId, companyName, escalation)
      .then((messageId) => {
        if (!messageId) return;
        const latest = loadState(CONTRACT_ID, input.workspaceId);
        const match = latest.escalations.find((e) => e.id === escalation.id);
        if (match) {
          match.telegramMessageId = messageId;
          saveState(latest);
        }
      })
      .catch(() => undefined);
  }

  return escalation;
}

function buildEscalationsPayload(workspaceId: string) {
  const safeWorkspaceId = sanitizeWorkspaceId(workspaceId);
  const state = loadState(CONTRACT_ID, safeWorkspaceId);
  expireStaleEscalations(state);

  const pendingCount = state.escalations.filter(
    (e) => e.status === "pending",
  ).length;

  return {
    workspaceId: state.workspaceId,
    companyName: state.companyName,
    escalations: state.escalations,
    pendingCount,
    telegram: {
      configured: isTelegramConfigured(),
      connected: Boolean(state.telegramChatId),
      username: state.telegramUsername ?? null,
      botUsername: getTelegramBotUsername(),
      deepLinkUrl: getTelegramDeepLinkUrl(state.workspaceId),
    },
  };
}

class EscalationResolutionError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "EscalationResolutionError";
    this.statusCode = statusCode;
  }
}

async function resolveWorkspaceEscalation(input: {
  workspaceId: string;
  escalationId: string;
  action: EscalationAction;
  source: EscalationResolutionSource;
  telegramMessageIdOverride?: number;
}): Promise<{
  alreadyResolved: boolean;
  escalation: SpendEscalation;
}> {
  const safeWorkspaceId = sanitizeWorkspaceId(input.workspaceId);

  if (resolvingEscalations.has(input.escalationId)) {
    throw new EscalationResolutionError(
      409,
      "This escalation is already being resolved.",
    );
  }

  resolvingEscalations.add(input.escalationId);
  try {
    const state = loadState(CONTRACT_ID, safeWorkspaceId);
    expireStaleEscalations(state);

    const escalation = state.escalations.find(
      (e) => e.id === input.escalationId,
    );
    if (!escalation) {
      throw new EscalationResolutionError(
        404,
        `Escalation ${input.escalationId} not found in this workspace.`,
      );
    }

    if (escalation.status !== "pending") {
      return { alreadyResolved: true, escalation };
    }

    const sourceLabel =
      input.source === "telegram" ? "Telegram" : "Dashboard";

    let updatedEscalation: SpendEscalation;

    if (input.action === "deny") {
      escalation.status = "denied";
      escalation.resolvedAt = new Date().toISOString();
      escalation.resolvedBy = input.source;
      saveState(state);
      updatedEscalation = escalation;
    } else if (input.action === "approve") {
      const card = state.cards.find((c) => c.id === escalation.cardId);
      if (card?.frozen) {
        throw new EscalationResolutionError(
          400,
          `Spend Card #${card.id} is currently frozen on-chain. Unfreeze it before approving an override.`,
        );
      }

      const settled = await executeOverrideSettlement({
        workspaceId: safeWorkspaceId,
        payTo: escalation.payTo,
        amountXlm: escalation.amountXlm,
      });

      const freshState = loadState(CONTRACT_ID, safeWorkspaceId);
      const target =
        freshState.escalations.find((e) => e.id === input.escalationId) ??
        escalation;

      target.status = "approved_override";
      target.resolvedAt = new Date().toISOString();
      target.resolvedBy = input.source;
      target.txHash = settled.txHash;
      target.vaultWithdrawTxHash = settled.vaultWithdrawTxHash;

      const verificationTrace: VerificationTrace = {
        challengeStatus: 402,
        payTo: target.payTo,
        amountXlm: target.amountXlm,
        contractId: CONTRACT_ID,
        policyResult: "APPROVED",
        txHash: settled.txHash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${settled.txHash}`,
      };

      appendLedgerEntry(freshState, {
        type: "settled_spend",
        status: "settled",
        cardId: target.cardId,
        cardLabel: target.agentName,
        vendorId: target.vendorId,
        vendorName: target.vendor,
        amountXlm: target.amountXlm,
        memo: `[1-Time Override via ${sourceLabel}] ${target.memo}`,
        txHash: settled.txHash,
        verificationTrace,
      });

      updatedEscalation = target;
    } else {
      const { txHash } = await setCardFrozen(
        escalation.cardId,
        true,
        safeWorkspaceId,
      );

      const freshState = loadState(CONTRACT_ID, safeWorkspaceId);
      const card = freshState.cards.find((c) => c.id === escalation.cardId);
      if (card) {
        card.frozen = true;
      }

      const target =
        freshState.escalations.find((e) => e.id === input.escalationId) ??
        escalation;
      target.status = "frozen_vault";
      target.resolvedAt = new Date().toISOString();
      target.resolvedBy = input.source;
      target.txHash = txHash;
      saveState(freshState);

      updatedEscalation = target;
    }

    const latestState = loadState(CONTRACT_ID, safeWorkspaceId);
    const telegramChatId = latestState.telegramChatId;
    const messageId =
      input.telegramMessageIdOverride ?? updatedEscalation.telegramMessageId;

    if (telegramChatId && messageId) {
      await editEscalationResolutionMessage(
        telegramChatId,
        messageId,
        latestState.companyName,
        updatedEscalation,
      );
    }

    return { alreadyResolved: false, escalation: updatedEscalation };
  } finally {
    resolvingEscalations.delete(input.escalationId);
  }
}

async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  // 1. Handle /start <workspaceId> pairing commands
  if (update.message?.text) {
    const chatId = String(update.message.chat.id);
    const text = update.message.text.trim();
    const startMatch = text.match(/^\/start(?:@\w+)?(?:\s+([a-zA-Z0-9_-]{1,80}))?$/i);

    if (startMatch) {
      const rawWorkspaceId = startMatch[1];
      if (!rawWorkspaceId) {
        await sendTelegramMessage(
          chatId,
          `👋 Welcome to <b>ClearCap Guard</b>.\n\nOpen your ClearCap dashboard, click <b>Guard &amp; Approvals</b>, and tap <b>Open in Telegram</b> to pair your company workspace automatically.`,
        );
        return;
      }

      const workspaceId = sanitizeWorkspaceId(rawWorkspaceId);
      const state = loadState(CONTRACT_ID, workspaceId);
      state.telegramChatId = chatId;
      const username =
        update.message.from?.username?.trim() ||
        update.message.from?.first_name?.trim() ||
        undefined;
      if (username) {
        state.telegramUsername = username;
      } else {
        delete state.telegramUsername;
      }
      saveState(state);

      await sendTelegramMessage(
        chatId,
        `✅ ClearCap Guard linked to workspace <b>${escapeHtml(state.companyName)}</b>. You will receive live alerts with instant override &amp; on-chain freeze controls whenever an AI agent violates a spend rule.`,
      );
      return;
    }
  }

  // 2. Handle inline governance buttons (approve:<id>, deny:<id>, freeze:<id>)
  const cq = update.callback_query;
  if (!cq?.data) {
    return;
  }

  const parts = cq.data.trim().split(":");
  if (parts.length !== 2) {
    await answerTelegramCallbackQuery(cq.id, "Unrecognized action.");
    return;
  }

  const [rawAction, escalationId] = parts;
  if (
    rawAction !== "approve" &&
    rawAction !== "deny" &&
    rawAction !== "freeze"
  ) {
    await answerTelegramCallbackQuery(cq.id, "Unsupported governance action.");
    return;
  }
  const action: EscalationAction = rawAction;

  const found = findEscalationById(CONTRACT_ID, escalationId);
  if (!found) {
    await answerTelegramCallbackQuery(
      cq.id,
      "Escalation no longer exists (workspace may have been reset).",
      true,
    );
    return;
  }

  const callbackChatId = cq.message?.chat?.id
    ? String(cq.message.chat.id)
    : null;
  if (
    found.state.telegramChatId &&
    callbackChatId &&
    found.state.telegramChatId !== callbackChatId
  ) {
    await answerTelegramCallbackQuery(
      cq.id,
      "Unauthorized chat for this workspace.",
      true,
    );
    return;
  }

  if (resolvingEscalations.has(escalationId)) {
    await answerTelegramCallbackQuery(
      cq.id,
      "Already processing on Stellar Testnet...",
    );
    return;
  }

  expireStaleEscalations(found.state);
  const currentEsc = found.state.escalations.find((e) => e.id === escalationId);
  if (!currentEsc || currentEsc.status !== "pending") {
    const statusText = currentEsc ? currentEsc.status : "resolved";
    await answerTelegramCallbackQuery(
      cq.id,
      `Already resolved (${statusText}).`,
    );
    if (callbackChatId && cq.message?.message_id && currentEsc) {
      await editEscalationResolutionMessage(
        callbackChatId,
        cq.message.message_id,
        found.state.companyName,
        currentEsc,
      );
    }
    return;
  }

  const immediateToast =
    action === "approve"
      ? "Executing 1-time override on Stellar Testnet..."
      : action === "freeze"
        ? "Freezing Spend Card on Stellar Testnet..."
        : "Denying escalation...";

  await answerTelegramCallbackQuery(cq.id, immediateToast);

  try {
    await resolveWorkspaceEscalation({
      workspaceId: found.workspaceId,
      escalationId,
      action,
      source: "telegram",
      telegramMessageIdOverride: cq.message?.message_id,
    });
  } catch (err) {
    const errMsg = formatError(err);
    if (callbackChatId) {
      await sendTelegramMessage(
        callbackChatId,
        `❌ <b>ClearCap Guard Action Failed</b>\n\n${escapeHtml(errMsg)}`,
      );
    }
  }
}

async function buildFullState(workspaceId: string) {
  const safeWorkspaceId = sanitizeWorkspaceId(workspaceId);
  const state = loadState(CONTRACT_ID, safeWorkspaceId);
  expireStaleEscalations(state);
  const ownerAddress = getOwnerPublicKey(safeWorkspaceId);
  const vendors = getVendorsPublic();
  const worker = getWorkerPublic();

  let ownerWalletXlm = 0;
  let treasuryBalanceXlm = 0;

  if (state.initialized) {
    const [walletBal, vaultBal] = await Promise.all([
      getNativeXlmBalance(ownerAddress).catch(() => 0),
      getTreasuryBalance(safeWorkspaceId).catch(() => 0),
    ]);
    ownerWalletXlm = walletBal;
    treasuryBalanceXlm = vaultBal;

    if (state.cards.length > 0) {
      let dirty = false;
      const synced = await Promise.all(
        state.cards.map(async (card) => {
          const live = await getOnChainCard(card.id);
          if (!live) {
            return card;
          }
          if (
            card.spentTodayXlm !== live.spentTodayXlm ||
            card.totalSpentXlm !== live.totalSpentXlm ||
            card.frozen !== live.frozen ||
            card.perTxLimitXlm !== live.perTxLimitXlm ||
            card.dailyLimitXlm !== live.dailyLimitXlm ||
            card.expiresAt !== live.expiresAt
          ) {
            dirty = true;
            return {
              ...card,
              spentTodayXlm: live.spentTodayXlm,
              totalSpentXlm: live.totalSpentXlm,
              windowStart: live.windowStart,
              frozen: live.frozen,
              perTxLimitXlm: live.perTxLimitXlm,
              dailyLimitXlm: live.dailyLimitXlm,
              expiresAt: live.expiresAt,
            };
          }
          return card;
        }),
      );
      if (dirty) {
        state.cards = synced;
        saveState(state);
      }
    }
  }

  const activeCardsCount = state.cards.filter((c) => !c.frozen).length;
  const totalSettledXlm = roundXlm(
    state.ledger
      .filter(
        (e) => e.type === "settled_spend" || e.type === "escrow_released",
      )
      .reduce((acc, e) => acc + e.amountXlm, 0),
  );
  const blockedEntries = state.ledger.filter((e) => e.type === "blocked_fraud");
  const fraudBlockedCount = blockedEntries.length;
  const fraudSavedXlm = roundXlm(
    blockedEntries.reduce((acc, e) => acc + e.amountXlm, 0),
  );
  const lockedEscrowXlm = roundXlm(
    state.escrows
      .filter((e) => e.status === "Funded" || e.status === "Submitted")
      .reduce((acc, e) => acc + e.amountXlm, 0),
  );

  return {
    workspaceId: state.workspaceId,
    companyName: state.companyName,
    identityType: state.identityType,
    walletAddress: state.walletAddress ?? null,
    createdAt: state.createdAt,
    initialized: state.initialized,
    bootstrappedAt: state.bootstrappedAt ?? null,
    contractId: CONTRACT_ID,
    xlmSacAddress: XLM_SAC_ADDRESS,
    ownerAddress,
    ownerWalletXlm: roundXlm(ownerWalletXlm),
    treasuryBalanceXlm: roundXlm(treasuryBalanceXlm),
    vendors,
    worker,
    cards: state.cards,
    escrows: state.escrows,
    ledger: state.ledger,
    pendingEscalationsCount: state.escalations.filter(
      (e) => e.status === "pending",
    ).length,
    telegramConnected: Boolean(state.telegramChatId),
    kpis: {
      treasuryBalanceXlm: roundXlm(treasuryBalanceXlm),
      activeCardsCount,
      totalCardsCount: state.cards.length,
      totalSettledXlm,
      fraudBlockedCount,
      fraudSavedXlm,
      lockedEscrowXlm,
    },
  };
}

// -----------------------------------------------------------------------------
// Health & Root
// -----------------------------------------------------------------------------

app.get("/", (_req: Request, res: Response) => {
  res.json({
    service: "Clearcap Spend Control API",
    status: "ok",
    network: "stellar:testnet",
    contractId: CONTRACT_ID,
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    network: "stellar:testnet",
    contractId: CONTRACT_ID,
    timestamp: new Date().toISOString(),
  });
});

// -----------------------------------------------------------------------------
// Real HTTP 402 (x402) Vendor Paywall Endpoint
// -----------------------------------------------------------------------------

app.post("/api/vendors/:vendorId/service", async (req: Request, res: Response) => {
  const vendor = getVendorById(String(req.params.vendorId));
  if (!vendor) {
    res.status(404).json({ error: "Unknown vendor" });
    return;
  }

  const rawAmount = Number(req.body?.amountXlm);
  const amountXlm =
    Number.isFinite(rawAmount) && rawAmount > 0
      ? roundXlm(rawAmount)
      : vendor.defaultPriceXlm;
  const memo =
    typeof req.body?.memo === "string" && req.body.memo.trim()
      ? req.body.memo.trim()
      : `${vendor.name} API request`;

  const paymentSigHeader = req.header("PAYMENT-SIGNATURE");

  if (!paymentSigHeader) {
    const challenge = {
      x402Version: 2,
      scheme: "exact",
      network: "stellar:testnet",
      asset: XLM_SAC_ADDRESS,
      amountXlm,
      payTo: vendor.publicKey,
      vendorId: vendor.id,
      vendorName: vendor.name,
    };

    const encodedChallenge = Buffer.from(
      JSON.stringify(challenge),
      "utf8",
    ).toString("base64");

    res.setHeader("PAYMENT-REQUIRED", encodedChallenge);
    res.status(402).json({
      error: "Payment Required",
      paymentRequired: challenge,
    });
    return;
  }

  // Decode PAYMENT-SIGNATURE (base64 JSON or raw JSON)
  let parsedSig: { txHash?: string; cardId?: number; receiptId?: number } = {};
  try {
    const trimmed = paymentSigHeader.trim();
    const jsonStr = trimmed.startsWith("{")
      ? trimmed
      : Buffer.from(trimmed, "base64").toString("utf8");
    parsedSig = JSON.parse(jsonStr) as {
      txHash?: string;
      cardId?: number;
      receiptId?: number;
    };
  } catch {
    res.status(402).json({ error: "Malformed PAYMENT-SIGNATURE header" });
    return;
  }

  if (!parsedSig.txHash || typeof parsedSig.txHash !== "string") {
    res.status(402).json({ error: "Missing txHash in PAYMENT-SIGNATURE" });
    return;
  }

  const verification = await verifySettledTransaction(parsedSig.txHash);
  if (!verification.verified) {
    res.status(402).json({
      error: "Stellar Testnet transaction is not settled",
      txHash: parsedSig.txHash,
    });
    return;
  }

  const paymentResponse = {
    settled: true,
    network: "stellar:testnet",
    txHash: parsedSig.txHash,
    cardId: parsedSig.cardId ?? null,
    receiptId: parsedSig.receiptId ?? null,
    ledger: verification.ledger ?? null,
    vendorId: vendor.id,
    vendorName: vendor.name,
  };

  res.setHeader(
    "PAYMENT-RESPONSE",
    Buffer.from(JSON.stringify(paymentResponse), "utf8").toString("base64"),
  );

  res.status(200).json({
    ok: true,
    paymentResponse,
    data: buildVendorPayload(
      vendor.id,
      vendor.name,
      amountXlm,
      memo,
      parsedSig.txHash,
    ),
  });
});

// -----------------------------------------------------------------------------
// Workspace State & 1-Click Bootstrap
// -----------------------------------------------------------------------------

app.get("/api/state", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const payload = await buildFullState(workspaceId);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

app.patch("/api/workspace", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const rawName = req.body?.companyName;
    if (typeof rawName !== "string" || !rawName.trim()) {
      res.status(400).json({ error: "Company name is required." });
      return;
    }

    const state = loadState(CONTRACT_ID, workspaceId);
    state.companyName = sanitizeCompanyName(rawName, state.companyName);
    saveState(state);

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      workspaceId: state.workspaceId,
      companyName: state.companyName,
      state: fullState,
    });
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

app.post("/api/workspace/bootstrap", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const force = Boolean(req.body?.force);
    const requestedCompanyName =
      typeof req.body?.companyName === "string"
        ? req.body.companyName
        : undefined;
    const requestedWalletAddress =
      typeof req.body?.walletAddress === "string"
        ? req.body.walletAddress.trim()
        : undefined;

    const state = loadState(CONTRACT_ID, workspaceId);

    if (state.initialized && state.cards.length > 0 && !force) {
      const current = await buildFullState(workspaceId);
      res.json({ ok: true, alreadyInitialized: true, state: current });
      return;
    }

    const identity = inferWorkspaceIdentity(
      workspaceId,
      requestedWalletAddress || state.walletAddress,
    );
    const companyName = sanitizeCompanyName(
      requestedCompanyName,
      state.companyName,
    );

    // Step 1: Fund this workspace's dedicated treasury owner + shared vendors & worker via Friendbot
    await fundCoreAccounts(workspaceId);

    // Step 2: Ensure 25 XLM is funded in this workspace's isolated Soroban spend_vault treasury
    const targetTreasuryXlm = 25;
    const existingTreasuryXlm = await getTreasuryBalance(workspaceId).catch(
      () => 0,
    );
    const depositAmountXlm =
      existingTreasuryXlm >= targetTreasuryXlm
        ? 0
        : roundXlm(targetTreasuryXlm - existingTreasuryXlm);

    let depositTxHash: string | null = null;
    if (depositAmountXlm > 0) {
      const depositRes = await depositTreasury(depositAmountXlm, workspaceId);
      depositTxHash = depositRes.txHash;
    }

    // Step 3: Issue 1 starter spend card owned by this workspace's treasury with real allowlist
    const starterAllowedVendors = ["cloudcompute", "marketdata"];
    const cardRes = await issueCard(
      {
        label: "Operations AI Agent",
        perTxLimitXlm: 1,
        dailyLimitXlm: 3,
        allowedVendorIds: starterAllowedVendors,
        expiresInDays: 30,
      },
      workspaceId,
    );

    const nowIso = new Date().toISOString();
    const starterCard: StoredCard = {
      id: cardRes.cardId,
      label: "Operations AI Agent",
      apiKey: generateCardApiKey(),
      spenderPublicKey: cardRes.spenderPublicKey,
      perTxLimitXlm: 1,
      dailyLimitXlm: 3,
      spentTodayXlm: 0,
      totalSpentXlm: 0,
      windowStart: Math.floor(Date.now() / 1000),
      allowedVendorIds: starterAllowedVendors,
      expiresAt: cardRes.expiresAt,
      frozen: false,
      issuedTxHash: cardRes.txHash,
      createdAt: nowIso,
    };

    state.workspaceId = workspaceId;
    state.companyName = companyName;
    state.identityType = identity.identityType;
    if (identity.walletAddress) {
      state.walletAddress = identity.walletAddress;
    } else {
      delete state.walletAddress;
    }
    state.initialized = true;
    state.bootstrappedAt = nowIso;
    state.cards = [
      starterCard,
      ...state.cards.filter((c) => c.id !== starterCard.id),
    ];
    saveState(state);

    if (depositTxHash && depositAmountXlm > 0) {
      appendLedgerEntry(state, {
        type: "treasury_deposit",
        status: "settled",
        cardLabel: "Company Treasury",
        vendorName: "Clearcap Treasury Vault",
        amountXlm: depositAmountXlm,
        memo: `Initial workspace treasury funding (${depositAmountXlm.toFixed(2)} XLM)`,
        txHash: depositTxHash,
      });
    }

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      bootstrapped: true,
      workspaceId,
      depositTxHash,
      cardTxHash: cardRes.txHash,
      starterCardId: cardRes.cardId,
      state: fullState,
    });
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

app.post("/api/workspace/reset", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const existing = loadState(CONTRACT_ID, workspaceId);
    const cardIdsToRemove = existing.cards.map((c) => c.id);

    resetWorkspaceKeys(workspaceId, cardIdsToRemove);
    resetState(CONTRACT_ID, workspaceId);

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      reset: true,
      workspaceId,
      state: fullState,
    });
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// Treasury Deposit & Withdraw
// -----------------------------------------------------------------------------

app.post("/api/treasury/deposit", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const amountXlm = Number(req.body?.amountXlm);
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) {
      res.status(400).json({ error: "Please enter a positive XLM deposit amount." });
      return;
    }

    const result = await depositTreasury(amountXlm, workspaceId);
    const state = loadState(CONTRACT_ID, workspaceId);
    const entry = appendLedgerEntry(state, {
      type: "treasury_deposit",
      status: "settled",
      cardLabel: "Company Treasury",
      vendorName: "Clearcap Treasury Vault",
      amountXlm: roundXlm(amountXlm),
      memo: "Treasury vault deposit",
      txHash: result.txHash,
    });

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      txHash: result.txHash,
      ledgerEntry: entry,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/treasury/withdraw", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const amountXlm = Number(req.body?.amountXlm);
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) {
      res.status(400).json({ error: "Please enter a positive XLM withdrawal amount." });
      return;
    }

    const result = await withdrawTreasury(amountXlm, workspaceId);
    const state = loadState(CONTRACT_ID, workspaceId);
    const entry = appendLedgerEntry(state, {
      type: "treasury_withdraw",
      status: "settled",
      cardLabel: "Company Treasury",
      vendorName: "Company Owner Wallet",
      amountXlm: roundXlm(amountXlm),
      memo: "Treasury vault withdrawal",
      txHash: result.txHash,
    });

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      txHash: result.txHash,
      ledgerEntry: entry,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// Spend Cards: Issue, Freeze (Kill Switch), Live x402 Charge
// -----------------------------------------------------------------------------

app.post("/api/cards", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const label = String(req.body?.label ?? "").trim();
    const perTxLimitXlm = Number(req.body?.perTxLimitXlm);
    const dailyLimitXlm = Number(req.body?.dailyLimitXlm);
    const expiresInDays = Number(req.body?.expiresInDays ?? 30);
    const allowedVendorIds: string[] = Array.isArray(req.body?.allowedVendorIds)
      ? req.body.allowedVendorIds.map(String)
      : [];

    if (!label) {
      res.status(400).json({ error: "Card name is required." });
      return;
    }
    if (!Number.isFinite(perTxLimitXlm) || perTxLimitXlm <= 0) {
      res.status(400).json({ error: "Per-transaction limit must be greater than zero." });
      return;
    }
    if (!Number.isFinite(dailyLimitXlm) || dailyLimitXlm < perTxLimitXlm) {
      res.status(400).json({
        error: "Daily limit must be greater than or equal to the per-transaction limit.",
      });
      return;
    }

    const issued = await issueCard(
      {
        label,
        perTxLimitXlm,
        dailyLimitXlm,
        allowedVendorIds,
        expiresInDays,
      },
      workspaceId,
    );

    const state = loadState(CONTRACT_ID, workspaceId);
    const card: StoredCard = {
      id: issued.cardId,
      label,
      apiKey: generateCardApiKey(),
      spenderPublicKey: issued.spenderPublicKey,
      perTxLimitXlm: roundXlm(perTxLimitXlm),
      dailyLimitXlm: roundXlm(dailyLimitXlm),
      spentTodayXlm: 0,
      totalSpentXlm: 0,
      windowStart: Math.floor(Date.now() / 1000),
      allowedVendorIds,
      expiresAt: issued.expiresAt,
      frozen: false,
      issuedTxHash: issued.txHash,
      createdAt: new Date().toISOString(),
    };

    state.cards.unshift(card);
    saveState(state);

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      card,
      txHash: issued.txHash,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/cards/:id/freeze", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const cardId = Number(req.params.id);
    const frozen = Boolean(req.body?.frozen);
    if (!Number.isInteger(cardId) || cardId <= 0) {
      res.status(400).json({ error: "Invalid card ID." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    if (!existingState.cards.some((c) => c.id === cardId)) {
      res.status(404).json({ error: `Spend Card #${cardId} not found in this workspace.` });
      return;
    }

    const { txHash } = await setCardFrozen(cardId, frozen, workspaceId);
    const state = loadState(CONTRACT_ID, workspaceId);
    const card = state.cards.find((c) => c.id === cardId);
    if (card) {
      card.frozen = frozen;
      saveState(state);
    }

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      cardId,
      frozen,
      txHash,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.put("/api/cards/:id/policy", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const cardId = Number(req.params.id);
    const perTxLimitXlm = Number(req.body?.perTxLimitXlm);
    const dailyLimitXlm = Number(req.body?.dailyLimitXlm);
    const allowedVendorIds: string[] = Array.isArray(req.body?.allowedVendorIds)
      ? req.body.allowedVendorIds.map(String)
      : [];
    const rawExpiresInDays = req.body?.expiresInDays;

    if (!Number.isInteger(cardId) || cardId <= 0) {
      res.status(400).json({ error: "Invalid card ID." });
      return;
    }
    if (!Number.isFinite(perTxLimitXlm) || perTxLimitXlm <= 0) {
      res
        .status(400)
        .json({ error: "Per-transaction limit must be greater than zero." });
      return;
    }
    if (!Number.isFinite(dailyLimitXlm) || dailyLimitXlm < perTxLimitXlm) {
      res.status(400).json({
        error:
          "Daily limit must be greater than or equal to the per-transaction limit.",
      });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const existingCard = existingState.cards.find((c) => c.id === cardId);
    if (!existingCard) {
      res.status(404).json({ error: `Spend Card #${cardId} not found in this workspace.` });
      return;
    }

    let nextExpiresAt = existingCard.expiresAt;
    if (
      rawExpiresInDays !== undefined &&
      rawExpiresInDays !== null &&
      rawExpiresInDays !== ""
    ) {
      const days = Number(rawExpiresInDays);
      if (Number.isFinite(days) && days > 0) {
        nextExpiresAt =
          Math.floor(Date.now() / 1000) +
          Math.min(3650, Math.round(days)) * 86_400;
      }
    }

    const { txHash, expiresAt } = await updateCardPolicy(
      {
        cardId,
        perTxLimitXlm,
        dailyLimitXlm,
        allowedVendorIds,
        expiresAt: nextExpiresAt,
      },
      workspaceId,
    );

    const state = loadState(CONTRACT_ID, workspaceId);
    const card = state.cards.find((c) => c.id === cardId);
    if (card) {
      card.perTxLimitXlm = roundXlm(perTxLimitXlm);
      card.dailyLimitXlm = roundXlm(dailyLimitXlm);
      card.allowedVendorIds = allowedVendorIds;
      card.expiresAt = expiresAt;
      saveState(state);
    }

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      card: card ?? existingCard,
      txHash,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/cards/:id/charge", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const cardId = Number(req.params.id);
    const vendorId = String(req.body?.vendorId ?? "").trim();
    const rawAmount = Number(req.body?.amountXlm);
    const vendor = getVendorById(vendorId);

    if (!Number.isInteger(cardId) || cardId <= 0) {
      res.status(400).json({ error: "Invalid card ID." });
      return;
    }
    if (!vendor) {
      res.status(400).json({ error: "Please choose a valid vendor." });
      return;
    }

    const amountXlm =
      Number.isFinite(rawAmount) && rawAmount > 0
        ? roundXlm(rawAmount)
        : vendor.defaultPriceXlm;
    const memo =
      typeof req.body?.memo === "string" && req.body.memo.trim()
        ? req.body.memo.trim()
        : `${vendor.name} charge`;

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const card = existingState.cards.find((c) => c.id === cardId);
    if (!card) {
      res.status(404).json({ error: `Spend Card #${cardId} not found in this workspace.` });
      return;
    }
    const cardLabel = card.label;

    // Step 1: Call the live HTTP 402 vendor paywall without PAYMENT-SIGNATURE
    const vendorUrl = `http://127.0.0.1:${PORT}/api/vendors/${encodeURIComponent(vendor.id)}/service`;
    const challengeRes = await fetch(vendorUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountXlm, memo }),
    });

    if (challengeRes.status !== 402) {
      res.status(502).json({
        error: `Expected HTTP 402 payment challenge from vendor, got ${challengeRes.status}`,
      });
      return;
    }

    const paymentRequiredHeader = challengeRes.headers.get("PAYMENT-REQUIRED");
    if (!paymentRequiredHeader) {
      res.status(502).json({
        error: "Vendor returned 402 without a PAYMENT-REQUIRED challenge header.",
      });
      return;
    }

    const x402Challenge = JSON.parse(
      Buffer.from(paymentRequiredHeader, "base64").toString("utf8"),
    ) as {
      x402Version: number;
      scheme: string;
      network: string;
      asset: string;
      amountXlm: number;
      payTo: string;
      vendorId: string;
      vendorName: string;
    };

    // Step 2: Enforce card policy & settle directly through Soroban spend_vault
    const spendResult = await executeCardSpend(
      cardId,
      x402Challenge.payTo,
      x402Challenge.amountXlm,
      memo,
    );

    if (!spendResult.ok) {
      const verificationTrace: VerificationTrace = {
        challengeStatus: 402,
        payTo: x402Challenge.payTo,
        amountXlm: x402Challenge.amountXlm,
        contractId: CONTRACT_ID,
        policyResult: "BLOCKED",
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        reason: spendResult.blockedReason,
      };

      const freshState = loadState(CONTRACT_ID, workspaceId);
      const ledgerEntry = appendLedgerEntry(freshState, {
        type: "blocked_fraud",
        status: "blocked",
        cardId,
        cardLabel,
        vendorId: vendor.id,
        vendorName: vendor.name,
        amountXlm: x402Challenge.amountXlm,
        memo,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        blockedReason: spendResult.blockedReason,
        verificationTrace,
      });

      const escalation = dispatchEscalationIfEligible({
        workspaceId,
        cardId,
        agentName: cardLabel,
        vendor: vendor.name,
        vendorId: vendor.id,
        payTo: x402Challenge.payTo,
        endpoint: `/api/vendors/${vendor.id}/service`,
        amountXlm: x402Challenge.amountXlm,
        memo,
        reason: spendResult.blockedReason,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
      });

      const fullState = await buildFullState(workspaceId);
      res.status(200).json({
        ok: false,
        blocked: true,
        reason: spendResult.blockedReason,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        escalationId: escalation?.id ?? null,
        escalation,
        x402Challenge,
        verificationTrace,
        ledgerEntry,
        state: fullState,
      });
      return;
    }

    // Step 3: Retry vendor endpoint with cryptographic PAYMENT-SIGNATURE proof
    const paymentSig = Buffer.from(
      JSON.stringify({
        txHash: spendResult.txHash,
        cardId,
        receiptId: spendResult.receiptId,
      }),
      "utf8",
    ).toString("base64");

    const unlockedRes = await fetch(vendorUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentSig,
      },
      body: JSON.stringify({ amountXlm: x402Challenge.amountXlm, memo }),
    });

    const unlockedJson = (await unlockedRes.json()) as {
      ok?: boolean;
      paymentResponse?: Record<string, unknown>;
      data?: Record<string, unknown>;
      error?: string;
    };

    if (!unlockedRes.ok) {
      res.status(502).json({
        error: unlockedJson.error ?? "Vendor failed to unlock after settlement",
        txHash: spendResult.txHash,
      });
      return;
    }

    const verificationTrace: VerificationTrace = {
      challengeStatus: 402,
      payTo: x402Challenge.payTo,
      amountXlm: x402Challenge.amountXlm,
      contractId: CONTRACT_ID,
      policyResult: "APPROVED",
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${spendResult.txHash}`,
    };

    const freshState = loadState(CONTRACT_ID, workspaceId);
    const ledgerEntry = appendLedgerEntry(freshState, {
      type: "settled_spend",
      status: "settled",
      cardId,
      cardLabel,
      vendorId: vendor.id,
      vendorName: vendor.name,
      amountXlm: x402Challenge.amountXlm,
      memo,
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      verificationTrace,
    });

    const fullState = await buildFullState(workspaceId);
    res.status(200).json({
      ok: true,
      blocked: false,
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      x402Challenge,
      paymentResponse: unlockedJson.paymentResponse ?? null,
      vendorPayload: unlockedJson.data ?? null,
      verificationTrace,
      ledgerEntry,
      state: fullState,
    });
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// External AI Agent x402 Proxy Gateway (Scoped Per-Card API Key)
// -----------------------------------------------------------------------------

function extractCardApiKey(req: Request): string | null {
  const direct = req.header("x-clearcap-key");
  if (direct && direct.trim()) {
    return direct.trim();
  }
  const auth = req.header("authorization");
  if (auth && /^bearer\s+/i.test(auth.trim())) {
    return auth.trim().replace(/^bearer\s+/i, "").trim();
  }
  return null;
}

function resolveProxyTargetUrl(rawUrl: string, req: Request): string {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error("targetUrl must start with http:// or https://");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("targetUrl is not a valid URL");
  }

  if (parsed.pathname.replace(/\/+$/, "") === "/api/agent/fetch") {
    throw new Error("Recursive proxy requests to /api/agent/fetch are not allowed");
  }

  // Safely route self-calls to local vendor endpoints without external proxy hairpin loops
  const reqHosts = new Set<string>(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);
  const hostHeader = req.get("host");
  if (hostHeader) {
    reqHosts.add(hostHeader.split(":")[0].toLowerCase());
  }
  const forwardedHost = req.header("x-forwarded-host");
  if (forwardedHost) {
    for (const h of forwardedHost.split(",")) {
      reqHosts.add(h.trim().split(":")[0].toLowerCase());
    }
  }

  const isLocalVendorPath = /^\/api\/vendors\/[a-z0-9_-]+\/service\/?$/i.test(
    parsed.pathname,
  );
  if (isLocalVendorPath && reqHosts.has(parsed.hostname.toLowerCase())) {
    return `http://127.0.0.1:${PORT}${parsed.pathname}${parsed.search}`;
  }

  return parsed.toString();
}

async function parseUpstreamResponse(res: globalThis.Response): Promise<unknown> {
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

app.post("/api/agent/fetch", async (req: Request, res: Response) => {
  try {
    const apiKey = extractCardApiKey(req);
    if (!apiKey) {
      res.status(401).json({
        ok: false,
        error: "Missing API key. Provide x-clearcap-key or Authorization: Bearer <key>.",
      });
      return;
    }

    const match = findCardByApiKey(CONTRACT_ID, apiKey);
    if (!match) {
      res.status(401).json({
        ok: false,
        error: "Invalid Clearcap card API key.",
      });
      return;
    }
    const { workspaceId, card } = match;

    const rawTargetUrl = String(req.body?.targetUrl ?? "").trim();
    if (!rawTargetUrl) {
      res.status(400).json({ ok: false, error: "targetUrl is required." });
      return;
    }

    let resolvedUrl: string;
    try {
      resolvedUrl = resolveProxyTargetUrl(rawTargetUrl, req);
    } catch (urlErr) {
      res.status(400).json({ ok: false, error: formatError(urlErr) });
      return;
    }

    const rawMethod = String(req.body?.method ?? (req.body?.body !== undefined ? "POST" : "GET"))
      .trim()
      .toUpperCase();
    if (rawMethod !== "GET" && rawMethod !== "POST") {
      res.status(400).json({ ok: false, error: 'method must be "GET" or "POST".' });
      return;
    }

    const upstreamBody =
      rawMethod === "POST" && req.body?.body !== undefined
        ? JSON.stringify(req.body.body)
        : rawMethod === "POST"
          ? JSON.stringify({})
          : undefined;

    // Step 1: Initial upstream call to targetUrl
    const initialRes = await fetch(resolvedUrl, {
      method: rawMethod,
      headers:
        rawMethod === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: upstreamBody,
    });

    if (initialRes.status !== 402) {
      const passthroughBody = await parseUpstreamResponse(initialRes);
      res.status(200).json({
        ok: initialRes.ok,
        passthrough: true,
        status: initialRes.status,
        vendorResponse: passthroughBody,
        verificationTrace: null,
      });
      return;
    }

    // Step 2: Parse PAYMENT-REQUIRED challenge header (or 402 JSON fallback)
    const paymentRequiredHeader = initialRes.headers.get("PAYMENT-REQUIRED");
    const challengeBody = (await parseUpstreamResponse(initialRes)) as {
      paymentRequired?: Record<string, unknown>;
    };

    let challengeObj: Record<string, unknown> | null = null;
    if (paymentRequiredHeader) {
      const trimmed = paymentRequiredHeader.trim();
      const decoded = trimmed.startsWith("{")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");
      challengeObj = JSON.parse(decoded) as Record<string, unknown>;
    } else if (challengeBody && typeof challengeBody === "object" && challengeBody.paymentRequired) {
      challengeObj = challengeBody.paymentRequired;
    }

    if (!challengeObj || typeof challengeObj.payTo !== "string") {
      res.status(502).json({
        ok: false,
        error: "Upstream 402 response did not include a valid PAYMENT-REQUIRED payTo address.",
      });
      return;
    }

    const payTo = challengeObj.payTo.trim();
    const rawAmountXlm = Number(challengeObj.amountXlm ?? challengeObj.amount);
    if (!Number.isFinite(rawAmountXlm) || rawAmountXlm <= 0) {
      res.status(502).json({
        ok: false,
        error: "Upstream 402 PAYMENT-REQUIRED header is missing a valid positive amountXlm.",
      });
      return;
    }
    const amountXlm = roundXlm(rawAmountXlm);

    const matchedVendor = getVendorByAddress(payTo);
    const vendorName =
      typeof challengeObj.vendorName === "string" && challengeObj.vendorName.trim()
        ? challengeObj.vendorName.trim()
        : matchedVendor?.name ?? `External x402 (${payTo.slice(0, 6)}...${payTo.slice(-4)})`;
    const memo =
      typeof req.body?.memo === "string" && req.body.memo.trim()
        ? req.body.memo.trim()
        : `Agent proxy call → ${vendorName}`;

    // Step 3: Enforce card policy live on Soroban spend_vault
    const spendResult = await executeCardSpend(card.id, payTo, amountXlm, memo);

    if (!spendResult.ok) {
      const verificationTrace: VerificationTrace = {
        challengeStatus: 402,
        payTo,
        amountXlm,
        contractId: CONTRACT_ID,
        policyResult: "BLOCKED",
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        reason: spendResult.blockedReason,
      };

      const freshState = loadState(CONTRACT_ID, workspaceId);
      const ledgerEntry = appendLedgerEntry(freshState, {
        type: "blocked_fraud",
        status: "blocked",
        cardId: card.id,
        cardLabel: card.label,
        vendorId: matchedVendor?.id,
        vendorName,
        amountXlm,
        memo,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        blockedReason: spendResult.blockedReason,
        verificationTrace,
      });

      const escalation = dispatchEscalationIfEligible({
        workspaceId,
        cardId: card.id,
        agentName: card.label,
        vendor: vendorName,
        vendorId: matchedVendor?.id,
        payTo,
        endpoint: rawTargetUrl,
        amountXlm,
        memo,
        reason: spendResult.blockedReason,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
      });

      const fullState = await buildFullState(workspaceId);
      res.status(403).json({
        ok: false,
        blocked: true,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        reason: spendResult.blockedReason,
        escalationId: escalation?.id ?? null,
        escalation,
        verificationTrace,
        ledgerEntry,
        state: fullState,
      });
      return;
    }

    // Step 4: Retry upstream targetUrl with PAYMENT-SIGNATURE proof
    const paymentSig = Buffer.from(
      JSON.stringify({
        txHash: spendResult.txHash,
        cardId: card.id,
        receiptId: spendResult.receiptId,
      }),
      "utf8",
    ).toString("base64");

    const retryHeaders: Record<string, string> = {
      "PAYMENT-SIGNATURE": paymentSig,
    };
    if (rawMethod === "POST") {
      retryHeaders["Content-Type"] = "application/json";
    }

    const unlockedRes = await fetch(resolvedUrl, {
      method: rawMethod,
      headers: retryHeaders,
      body: upstreamBody,
    });

    const vendorResponse = await parseUpstreamResponse(unlockedRes);
    const verificationTrace: VerificationTrace = {
      challengeStatus: 402,
      payTo,
      amountXlm,
      contractId: CONTRACT_ID,
      policyResult: "APPROVED",
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${spendResult.txHash}`,
    };

    const freshState = loadState(CONTRACT_ID, workspaceId);
    const ledgerEntry = appendLedgerEntry(freshState, {
      type: "settled_spend",
      status: "settled",
      cardId: card.id,
      cardLabel: card.label,
      vendorId: matchedVendor?.id,
      vendorName,
      amountXlm,
      memo,
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      verificationTrace,
    });

    const fullState = await buildFullState(workspaceId);
    res.status(200).json({
      ok: true,
      blocked: false,
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      paidXlm: amountXlm,
      vendorResponse,
      verificationTrace,
      ledgerEntry,
      state: fullState,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// Hired Agent Task Escrow
// -----------------------------------------------------------------------------

app.post("/api/escrows", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const cardId = Number(req.body?.cardId);
    const amountXlm = Number(req.body?.amountXlm);
    const taskDesc = String(req.body?.taskDesc ?? "").trim();

    if (!Number.isInteger(cardId) || cardId <= 0) {
      res.status(400).json({ error: "Please select a Spend Card." });
      return;
    }
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) {
      res.status(400).json({ error: "Escrow amount must be greater than zero." });
      return;
    }
    if (!taskDesc) {
      res.status(400).json({ error: "Task description is required." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const card = existingState.cards.find((c) => c.id === cardId);
    if (!card) {
      res.status(404).json({ error: `Spend Card #${cardId} not found in this workspace.` });
      return;
    }
    const cardLabel = card.label;
    const worker = getWorkerPublic();

    const result = await createTaskEscrow(cardId, roundXlm(amountXlm), taskDesc);

    if (!result.ok) {
      const freshState = loadState(CONTRACT_ID, workspaceId);
      const ledgerEntry = appendLedgerEntry(freshState, {
        type: "blocked_fraud",
        status: "blocked",
        cardId,
        cardLabel,
        vendorName: worker.name,
        amountXlm: roundXlm(amountXlm),
        memo: `Escrow request blocked: ${taskDesc}`,
        errorCode: result.errorCode,
        errorName: result.errorName,
        blockedReason: result.blockedReason,
      });

      const fullState = await buildFullState(workspaceId);
      res.status(200).json({
        ok: false,
        blocked: true,
        reason: result.blockedReason,
        errorCode: result.errorCode,
        errorName: result.errorName,
        ledgerEntry,
        state: fullState,
      });
      return;
    }

    const escrow: StoredEscrow = {
      id: result.escrowId,
      cardId,
      cardLabel,
      workerName: worker.name,
      workerPublicKey: worker.publicKey,
      amountXlm: roundXlm(amountXlm),
      taskDesc,
      deliverable: "",
      status: "Funded",
      createdAt: new Date().toISOString(),
      fundedTxHash: result.txHash,
    };

    const freshState = loadState(CONTRACT_ID, workspaceId);
    freshState.escrows.unshift(escrow);
    saveState(freshState);

    const ledgerEntry = appendLedgerEntry(freshState, {
      type: "escrow_funded",
      status: "locked",
      cardId,
      cardLabel,
      vendorName: worker.name,
      amountXlm: escrow.amountXlm,
      memo: `Escrow funded: ${taskDesc}`,
      txHash: result.txHash,
      escrowId: escrow.id,
    });

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      blocked: false,
      escrow,
      txHash: result.txHash,
      ledgerEntry,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/escrows/:id/deliver", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const escrowId = Number(req.params.id);
    if (!Number.isInteger(escrowId) || escrowId <= 0) {
      res.status(400).json({ error: "Invalid escrow ID." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const existingEscrow = existingState.escrows.find((e) => e.id === escrowId);
    if (!existingEscrow) {
      res.status(404).json({ error: "Escrow not found in this workspace." });
      return;
    }

    const deliverable =
      typeof req.body?.deliverable === "string" && req.body.deliverable.trim()
        ? req.body.deliverable.trim()
        : `Deliverable completed for "${existingEscrow.taskDesc}" — verified analysis summary & structured data report attached.`;

    const { txHash } = await submitTaskDeliverable(escrowId, deliverable);

    const state = loadState(CONTRACT_ID, workspaceId);
    const escrow = state.escrows.find((e) => e.id === escrowId);
    if (escrow) {
      escrow.deliverable = deliverable;
      escrow.status = "Submitted";
      escrow.deliverTxHash = txHash;
      saveState(state);
    }

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      escrow: escrow ?? existingEscrow,
      txHash,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/escrows/:id/approve", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const escrowId = Number(req.params.id);
    if (!Number.isInteger(escrowId) || escrowId <= 0) {
      res.status(400).json({ error: "Invalid escrow ID." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const existingEscrow = existingState.escrows.find((e) => e.id === escrowId);
    if (!existingEscrow) {
      res.status(404).json({ error: "Escrow not found in this workspace." });
      return;
    }

    const { txHash, receiptId } = await approveTaskEscrow(escrowId, workspaceId);

    const state = loadState(CONTRACT_ID, workspaceId);
    const escrow = state.escrows.find((e) => e.id === escrowId) ?? existingEscrow;
    escrow.status = "Released";
    escrow.settledTxHash = txHash;
    escrow.receiptId = receiptId;
    saveState(state);

    const ledgerEntry = appendLedgerEntry(state, {
      type: "escrow_released",
      status: "settled",
      cardId: escrow.cardId,
      cardLabel: escrow.cardLabel,
      vendorName: escrow.workerName,
      amountXlm: escrow.amountXlm,
      memo: `Escrow approved & paid: ${escrow.taskDesc}`,
      txHash,
      receiptId,
      escrowId: escrow.id,
    });

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      escrow,
      txHash,
      receiptId,
      ledgerEntry,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/escrows/:id/dispute", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const escrowId = Number(req.params.id);
    if (!Number.isInteger(escrowId) || escrowId <= 0) {
      res.status(400).json({ error: "Invalid escrow ID." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const existingEscrow = existingState.escrows.find((e) => e.id === escrowId);
    if (!existingEscrow) {
      res.status(404).json({ error: "Escrow not found in this workspace." });
      return;
    }

    const { txHash } = await disputeTaskEscrow(escrowId, workspaceId);

    const state = loadState(CONTRACT_ID, workspaceId);
    const escrow = state.escrows.find((e) => e.id === escrowId) ?? existingEscrow;
    escrow.status = "Refunded";
    escrow.settledTxHash = txHash;
    saveState(state);

    const ledgerEntry = appendLedgerEntry(state, {
      type: "escrow_clawback",
      status: "refunded",
      cardId: escrow.cardId,
      cardLabel: escrow.cardLabel,
      vendorName: escrow.workerName,
      amountXlm: escrow.amountXlm,
      memo: `Dispute clawback returned to treasury: ${escrow.taskDesc}`,
      txHash,
      escrowId: escrow.id,
    });

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      escrow,
      txHash,
      ledgerEntry,
      state: fullState,
    });
  } catch (err) {
    res.status(400).json({ error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// Human-in-the-Loop Spend Escalations & Live Telegram Bot Governance
// -----------------------------------------------------------------------------

app.get("/api/escalations", (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    res.json(buildEscalationsPayload(workspaceId));
  } catch (err) {
    res.status(500).json({ error: formatError(err) });
  }
});

app.post("/api/escalations/:id/resolve", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const escalationId = String(req.params.id ?? "").trim();
    const rawAction = String(req.body?.action ?? "").trim().toLowerCase();
    const rawSource = String(req.body?.source ?? "dashboard")
      .trim()
      .toLowerCase();

    if (!escalationId) {
      res.status(400).json({ error: "Escalation ID is required." });
      return;
    }

    if (
      rawAction !== "approve" &&
      rawAction !== "deny" &&
      rawAction !== "freeze"
    ) {
      res.status(400).json({
        error: 'action must be one of "approve", "deny", or "freeze".',
      });
      return;
    }

    const source: EscalationResolutionSource =
      rawSource === "telegram" ? "telegram" : "dashboard";

    const result = await resolveWorkspaceEscalation({
      workspaceId,
      escalationId,
      action: rawAction,
      source,
    });

    const fullState = await buildFullState(workspaceId);
    const escalationsPayload = buildEscalationsPayload(workspaceId);

    res.json({
      ok: true,
      alreadyResolved: result.alreadyResolved,
      escalation: result.escalation,
      txHash: result.escalation.txHash ?? null,
      escalations: escalationsPayload.escalations,
      pendingCount: escalationsPayload.pendingCount,
      telegram: escalationsPayload.telegram,
      state: fullState,
    });
  } catch (err) {
    if (err instanceof EscalationResolutionError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: formatError(err) });
  }
});

app.post("/api/telegram/webhook", (req: Request, res: Response) => {
  const secretHeader = req.header("X-Telegram-Bot-Api-Secret-Token");
  if (!verifyTelegramWebhookSecret(secretHeader)) {
    res.status(401).json({ ok: false, error: "Invalid Telegram webhook secret" });
    return;
  }

  // Acknowledge Telegram webhook immediately to avoid retry storms while
  // Soroban Testnet transactions confirm asynchronously.
  res.status(200).json({ ok: true });

  const update = req.body as TelegramUpdate | undefined;
  if (update && typeof update === "object") {
    void handleTelegramUpdate(update).catch((err) => {
      console.warn(
        `[clearcap/telegram] Webhook update error: ${formatError(err)}`,
      );
    });
  }
});

// -----------------------------------------------------------------------------
// Accounting CSV Export
// -----------------------------------------------------------------------------

app.get("/api/ledger/export.csv", (req: Request, res: Response) => {
  const workspaceId = getRequestWorkspaceId(req, true);
  const state = loadState(CONTRACT_ID, workspaceId);
  const headers = [
    "Timestamp",
    "Event Type",
    "Status",
    "Spend Card",
    "Vendor / Counterparty",
    "Amount (XLM)",
    "Memo / Policy Reason",
    "Policy Rule",
    "Receipt ID",
    "Transaction Hash",
    "Stellar Expert URL",
  ];

  const rows = state.ledger.map((entry) => [
    entry.timestamp,
    entry.type,
    entry.status,
    entry.cardLabel,
    entry.vendorName,
    entry.amountXlm.toFixed(2),
    entry.blockedReason
      ? `${entry.memo} — BLOCKED: ${entry.blockedReason}`
      : entry.memo,
    entry.errorName ?? "",
    entry.receiptId ?? "",
    entry.txHash ?? "",
    entry.txHash
      ? `https://stellar.expert/explorer/testnet/tx/${entry.txHash}`
      : "",
  ]);

  const csvLines = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map(csvEscape).join(",")),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="clearcap-audit-ledger.csv"',
  );
  res.send(`${csvLines.join("\r\n")}\r\n`);
});

app.listen(PORT, HOST, () => {
  console.log(
    `[clearcap/server] Listening on http://${HOST}:${PORT} | Stellar Testnet contract ${CONTRACT_ID}`,
  );
  void initTelegramBot();
});
