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
  DEFAULT_VELOCITY_LIMIT_PER_MIN,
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
  findCardById,
  findEscalationById,
  findWorkspaceByTelegramChatId,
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
  editTelegramMessageHtml,
  escapeHtml,
  formatStellarExpertAnchor,
  getTelegramBotUsername,
  getTelegramDeepLinkUrl,
  initTelegramBot,
  isTelegramConfigured,
  sendEscalationAlert,
  sendRunawayAutoFreezeAlert,
  sendTelegramMessage,
  verifyTelegramWebhookSecret,
} from "./telegram.js";
import {
  checkVelocityBeforeCharge,
  clearCardVelocity,
  computeRiskMetadata,
  getRecentChargeCount,
  recordChargeAttempt,
  removeChargeAttempt,
  sanitizeAgentIntent,
} from "./velocity.js";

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
const autoFreezingCards = new Set<number>();
const unfreezingCards = new Set<number>();

function dispatchEscalationIfEligible(input: {
  workspaceId: string;
  cardId: number;
  agentName: string;
  vendor: string;
  vendorId?: string;
  payTo: string;
  endpoint: string;
  amountXlm: number;
  perTxLimitXlm?: number;
  memo: string;
  reason: string;
  agentIntent?: string;
  errorCode: number;
  errorName: string;
}): SpendEscalation | null {
  if (!ESCALATABLE_POLICY_ERROR_CODES.has(input.errorCode)) {
    return null;
  }

  const riskMeta = computeRiskMetadata({
    errorCode: input.errorCode,
    amountXlm: input.amountXlm,
    perTxLimitXlm: input.perTxLimitXlm,
  });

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
    agentIntent: input.agentIntent,
    riskBadge: riskMeta.riskBadge,
    riskTag: riskMeta.riskTag,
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

async function triggerVelocityCircuitBreaker(input: {
  workspaceId: string;
  card: StoredCard;
  vendorName: string;
  vendorId?: string;
  payTo: string;
  endpoint: string;
  amountXlm: number;
  memo: string;
  agentIntent?: string;
  attemptCount: number;
  elapsedSec: number;
  velocityLimit: number;
}) {
  const reason = `Runaway velocity loop detected: ${input.attemptCount} charges in ${input.elapsedSec}s`;
  const riskMeta = computeRiskMetadata({
    amountXlm: input.amountXlm,
    velocityTripped: true,
    attemptCount: input.attemptCount,
  });

  let freezeTxHash: string | undefined;
  let alreadyFreezing = false;

  if (!autoFreezingCards.has(input.card.id)) {
    autoFreezingCards.add(input.card.id);
    try {
      const frozenRes = await setCardFrozen(
        input.card.id,
        true,
        input.workspaceId,
      );
      freezeTxHash = frozenRes.txHash;
    } finally {
      autoFreezingCards.delete(input.card.id);
    }
  } else {
    alreadyFreezing = true;
  }

  const freshState = loadState(CONTRACT_ID, input.workspaceId);
  const targetCard = freshState.cards.find((c) => c.id === input.card.id);
  if (targetCard) {
    targetCard.frozen = true;
  }
  saveState(freshState);

  const verificationTrace: VerificationTrace = {
    challengeStatus: 402,
    payTo: input.payTo,
    amountXlm: input.amountXlm,
    contractId: CONTRACT_ID,
    policyResult: "BLOCKED",
    errorCode: 7,
    errorName: "RUNAWAY_VELOCITY",
    reason,
    ...(freezeTxHash
      ? {
          txHash: freezeTxHash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${freezeTxHash}`,
        }
      : {}),
  };

  const ledgerEntry = appendLedgerEntry(freshState, {
    type: "blocked_fraud",
    status: "blocked",
    cardId: input.card.id,
    cardLabel: input.card.label,
    vendorId: input.vendorId,
    vendorName: input.vendorName,
    amountXlm: input.amountXlm,
    memo: input.memo,
    txHash: freezeTxHash,
    errorCode: 7,
    errorName: "RUNAWAY_VELOCITY",
    blockedReason: reason,
    riskTag: riskMeta.riskTag,
    riskBadge: riskMeta.riskBadge,
    agentIntent: input.agentIntent,
    verificationTrace,
  });

  const escalation = createSpendEscalation(freshState, {
    cardId: input.card.id,
    agentName: input.card.label,
    vendor: input.vendorName,
    vendorId: input.vendorId,
    payTo: input.payTo,
    endpoint: input.endpoint,
    amountXlm: input.amountXlm,
    memo: input.memo,
    reason,
    agentIntent: input.agentIntent,
    riskBadge: riskMeta.riskBadge,
    riskTag: riskMeta.riskTag,
    velocityCount: input.attemptCount,
    velocityWindowSec: input.elapsedSec,
    errorCode: 7,
    errorName: "RUNAWAY_VELOCITY",
    status: "frozen_vault",
    resolvedAt: new Date().toISOString(),
    resolvedBy: "velocity_guard",
    txHash: freezeTxHash,
  });

  const chatId = freshState.telegramChatId;
  if (chatId && freezeTxHash && !alreadyFreezing) {
    void sendRunawayAutoFreezeAlert({
      chatId,
      companyName: freshState.companyName,
      cardId: input.card.id,
      cardLabel: input.card.label,
      attemptCount: input.attemptCount,
      elapsedSec: input.elapsedSec,
      velocityLimit: input.velocityLimit,
      riskBadge: riskMeta.riskBadge,
      agentIntent: input.agentIntent,
      freezeTxHash,
    })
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

  return {
    reason,
    riskTag: riskMeta.riskTag,
    riskBadge: riskMeta.riskBadge,
    freezeTxHash: freezeTxHash ?? null,
    verificationTrace,
    ledgerEntry,
    escalation,
  };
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
    cardsSummary: state.cards.map((c) => ({
      id: c.id,
      label: c.label,
      frozen: c.frozen,
      velocityLimitPerMin:
        c.velocityLimitPerMin || DEFAULT_VELOCITY_LIMIT_PER_MIN,
    })),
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
  // 1. Handle slash commands (/start, /status, /panic, /unfreeze, /help)
  if (update.message?.text) {
    const chatId = String(update.message.chat.id);
    const text = update.message.text.trim();

    const startMatch = text.match(
      /^\/start(?:@\w+)?(?:\s+([a-zA-Z0-9_-]{1,80}))?$/i,
    );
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
      state.telegramLinkedAt = new Date().toISOString();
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
        `✅ ClearCap Guard linked to workspace <b>${escapeHtml(state.companyName)}</b>. You will receive live alerts with instant override &amp; on-chain freeze controls whenever an AI agent violates a spend rule.\n\nType /status, /panic, /unfreeze, or /help anytime.`,
      );
      return;
    }

    if (/^\/help(?:@\w+)?(?:\s.*)?$/i.test(text)) {
      await sendTelegramMessage(
        chatId,
        [
          `🛡️ <b>ClearCap Guard — Pocket CFO Commands</b>`,
          ``,
          `/status — Live Stellar Testnet treasury balance, active vs. frozen cards, today's spend &amp; pending escalations`,
          `/panic — Emergency kill-switch: freeze every active Spend Card on-chain immediately`,
          `/unfreeze — Select any frozen Spend Card to restore on-chain`,
          `/help — Show this command reference`,
          ``,
          `<i>Policy breaches &amp; runaway velocity loops also push real-time alerts with 1-tap Override, Deny, Freeze, and Unfreeze controls.</i>`,
        ].join("\n"),
      );
      return;
    }

    const isStatus = /^\/status(?:@\w+)?(?:\s.*)?$/i.test(text);
    const isPanic = /^\/panic(?:@\w+)?(?:\s.*)?$/i.test(text);
    const isUnfreeze = /^\/unfreeze(?:@\w+)?(?:\s.*)?$/i.test(text);

    if (isStatus || isPanic || isUnfreeze) {
      const linked = findWorkspaceByTelegramChatId(CONTRACT_ID, chatId);
      if (!linked) {
        await sendTelegramMessage(
          chatId,
          `⚠️ No ClearCap workspace is linked to this chat yet.\n\nOpen your ClearCap dashboard → click <b>Guard &amp; Approvals</b> → tap <b>Open in Telegram</b> to pair in 5 seconds.`,
        );
        return;
      }

      if (isStatus) {
        try {
          const full = await buildFullState(linked.workspaceId);
          const activeCards = full.cards.filter((c) => !c.frozen);
          const frozenCards = full.cards.filter((c) => c.frozen);
          const spentTodayTotal = roundXlm(
            full.cards.reduce((sum, c) => sum + c.spentTodayXlm, 0),
          );
          const cardLines =
            full.cards.length === 0
              ? ["<i>No Spend Cards issued yet.</i>"]
              : full.cards.map((c) => {
                  const dot = c.frozen ? "🔴 Frozen" : "🟢 Active";
                  const vel =
                    c.velocityLimitPerMin || DEFAULT_VELOCITY_LIMIT_PER_MIN;
                  return `• <b>${escapeHtml(c.label)}</b> (#${c.id}) — ${dot} · ${c.spentTodayXlm.toFixed(2)}/${c.dailyLimitXlm.toFixed(2)} XLM today · ${vel}/min cap`;
                });

          await sendTelegramMessage(
            chatId,
            [
              `📊 <b>ClearCap Pocket CFO — ${escapeHtml(full.companyName)}</b>`,
              ``,
              `<b>Vault Balance:</b> ${full.treasuryBalanceXlm.toFixed(2)} XLM`,
              `<b>Spend Cards:</b> ${activeCards.length} active · ${frozenCards.length} frozen`,
              `<b>Today's Card Spend:</b> ${spentTodayTotal.toFixed(2)} XLM`,
              `<b>Pending Escalations:</b> ${full.pendingEscalationsCount}`,
              ``,
              ...cardLines,
            ].join("\n"),
          );
        } catch (err) {
          await sendTelegramMessage(
            chatId,
            `❌ Could not fetch live workspace status: ${escapeHtml(formatError(err))}`,
          );
        }
        return;
      }

      if (isPanic) {
        const current = loadState(CONTRACT_ID, linked.workspaceId);
        const activeCards = current.cards.filter((c) => !c.frozen);
        if (activeCards.length === 0) {
          await sendTelegramMessage(
            chatId,
            `ℹ️ All Spend Cards in <b>${escapeHtml(current.companyName)}</b> are already frozen on-chain.`,
          );
          return;
        }

        await sendTelegramMessage(
          chatId,
          `🚨 <b>Emergency Kill-Switch Triggered</b> — freezing ${activeCards.length} active Spend Card${activeCards.length === 1 ? "" : "s"} on Stellar Testnet...`,
        );

        const frozenResults: Array<{
          cardId: number;
          label: string;
          txHash?: string;
          error?: string;
        }> = [];

        for (const card of activeCards) {
          try {
            const { txHash } = await setCardFrozen(
              card.id,
              true,
              linked.workspaceId,
            );
            const latest = loadState(CONTRACT_ID, linked.workspaceId);
            const target = latest.cards.find((c) => c.id === card.id);
            if (target) {
              target.frozen = true;
              saveState(latest);
            }
            frozenResults.push({ cardId: card.id, label: card.label, txHash });
          } catch (err) {
            frozenResults.push({
              cardId: card.id,
              label: card.label,
              error: formatError(err),
            });
          }
        }

        const resultLines = frozenResults.map((r) =>
          r.txHash
            ? `• <b>${escapeHtml(r.label)}</b> (#${r.cardId}) — ${formatStellarExpertAnchor(r.txHash)}`
            : `• <b>${escapeHtml(r.label)}</b> (#${r.cardId}) — ❌ ${escapeHtml(r.error ?? "Failed")}`,
        );

        const unfreezeButtons = frozenResults
          .filter((r) => Boolean(r.txHash))
          .map((r) => [
            {
              text: `🔓 Unfreeze ${r.label}`,
              callback_data: `unfreeze:${r.cardId}`,
            },
          ]);

        await sendTelegramMessage(
          chatId,
          [
            `🛑 <b>Panic Complete — Cards Frozen On-Chain</b>`,
            `<b>Workspace:</b> ${escapeHtml(current.companyName)}`,
            ``,
            ...resultLines,
          ].join("\n"),
          unfreezeButtons.length > 0
            ? { reply_markup: { inline_keyboard: unfreezeButtons } }
            : undefined,
        );
        return;
      }

      if (isUnfreeze) {
        const current = loadState(CONTRACT_ID, linked.workspaceId);
        const frozenCards = current.cards.filter((c) => c.frozen);
        if (frozenCards.length === 0) {
          await sendTelegramMessage(
            chatId,
            `✅ All Spend Cards in <b>${escapeHtml(current.companyName)}</b> are currently active — nothing to unfreeze.`,
          );
          return;
        }

        await sendTelegramMessage(
          chatId,
          `🔓 <b>Restore Frozen Spend Cards (${escapeHtml(current.companyName)})</b>\n\nSelect a card below to unfreeze it on Stellar Testnet and reset its velocity window:`,
          {
            reply_markup: {
              inline_keyboard: frozenCards.map((c) => [
                {
                  text: `🔓 Unfreeze ${c.label} (#${c.id})`,
                  callback_data: `unfreeze:${c.id}`,
                },
              ]),
            },
          },
        );
        return;
      }
    }
  }

  // 2. Handle inline governance buttons (approve:<id>, deny:<id>, freeze:<id>, unfreeze:<cardId>)
  const cq = update.callback_query;
  if (!cq?.data) {
    return;
  }

  const parts = cq.data.trim().split(":");
  if (parts.length !== 2) {
    await answerTelegramCallbackQuery(cq.id, "Unrecognized action.");
    return;
  }

  const [rawAction, targetId] = parts;
  const callbackChatId = cq.message?.chat?.id
    ? String(cq.message.chat.id)
    : null;

  if (rawAction === "unfreeze") {
    const cardId = Number(targetId);
    if (!Number.isInteger(cardId) || cardId <= 0) {
      await answerTelegramCallbackQuery(cq.id, "Invalid Spend Card ID.", true);
      return;
    }

    const foundCard = findCardById(
      CONTRACT_ID,
      cardId,
      callbackChatId ?? undefined,
    );
    if (!foundCard) {
      await answerTelegramCallbackQuery(
        cq.id,
        `Spend Card #${cardId} was not found (workspace may have been reset).`,
        true,
      );
      return;
    }

    if (
      foundCard.state.telegramChatId &&
      callbackChatId &&
      foundCard.state.telegramChatId !== callbackChatId
    ) {
      await answerTelegramCallbackQuery(
        cq.id,
        "Unauthorized chat for this workspace.",
        true,
      );
      return;
    }

    if (unfreezingCards.has(cardId)) {
      await answerTelegramCallbackQuery(
        cq.id,
        "Unfreezing card on Stellar Testnet...",
      );
      return;
    }

    if (!foundCard.card.frozen) {
      clearCardVelocity(cardId);
      await answerTelegramCallbackQuery(cq.id, "Card is already active.");
      if (callbackChatId && cq.message?.message_id) {
        await editTelegramMessageHtml(
          callbackChatId,
          cq.message.message_id,
          `✅ <b>Card Already Active</b>\n\n<b>Card:</b> ${escapeHtml(foundCard.card.label)} (Card #${cardId})\n<b>Workspace:</b> ${escapeHtml(foundCard.state.companyName)}`,
        );
      }
      return;
    }

    await answerTelegramCallbackQuery(
      cq.id,
      `Unfreezing ${foundCard.card.label} on Stellar Testnet...`,
    );

    unfreezingCards.add(cardId);
    try {
      const { txHash } = await setCardFrozen(
        cardId,
        false,
        foundCard.workspaceId,
      );
      clearCardVelocity(cardId);

      const latest = loadState(CONTRACT_ID, foundCard.workspaceId);
      const card = latest.cards.find((c) => c.id === cardId);
      if (card) {
        card.frozen = false;
        saveState(latest);
      }

      const confirmHtml = [
        `✅ <b>Card Unfrozen On-Chain</b>`,
        ``,
        `<b>Card:</b> ${escapeHtml(foundCard.card.label)} (Card #${cardId})`,
        `<b>Workspace:</b> ${escapeHtml(latest.companyName)}`,
        `<b>Velocity Window:</b> Reset`,
        `<b>On-Chain Proof:</b> ${formatStellarExpertAnchor(txHash)}`,
      ].join("\n");

      if (callbackChatId && cq.message?.message_id) {
        await editTelegramMessageHtml(
          callbackChatId,
          cq.message.message_id,
          confirmHtml,
        );
      } else if (callbackChatId) {
        await sendTelegramMessage(callbackChatId, confirmHtml);
      }
    } catch (err) {
      if (callbackChatId) {
        await sendTelegramMessage(
          callbackChatId,
          `❌ <b>Unfreeze Failed</b>\n\n${escapeHtml(formatError(err))}`,
        );
      }
    } finally {
      unfreezingCards.delete(cardId);
    }
    return;
  }

  const escalationId = targetId;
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
      velocityLimitPerMin: DEFAULT_VELOCITY_LIMIT_PER_MIN,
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
    for (const cid of cardIdsToRemove) {
      clearCardVelocity(cid);
    }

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
      velocityLimitPerMin: DEFAULT_VELOCITY_LIMIT_PER_MIN,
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
    if (!frozen) {
      clearCardVelocity(cardId);
    }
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

app.post("/api/cards/:id/unfreeze", async (req: Request, res: Response) => {
  try {
    const workspaceId = getRequestWorkspaceId(req);
    const cardId = Number(req.params.id);
    if (!Number.isInteger(cardId) || cardId <= 0) {
      res.status(400).json({ error: "Invalid card ID." });
      return;
    }

    const existingState = loadState(CONTRACT_ID, workspaceId);
    if (!existingState.cards.some((c) => c.id === cardId)) {
      res.status(404).json({
        error: `Spend Card #${cardId} not found in this workspace.`,
      });
      return;
    }

    const { txHash } = await setCardFrozen(cardId, false, workspaceId);
    clearCardVelocity(cardId);

    const state = loadState(CONTRACT_ID, workspaceId);
    const card = state.cards.find((c) => c.id === cardId);
    if (card) {
      card.frozen = false;
      saveState(state);
    }

    const fullState = await buildFullState(workspaceId);
    res.json({
      ok: true,
      cardId,
      frozen: false,
      velocityReset: true,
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
    const agentIntent = sanitizeAgentIntent(req.body?.agentIntent);

    const existingState = loadState(CONTRACT_ID, workspaceId);
    const card = existingState.cards.find((c) => c.id === cardId);
    if (!card) {
      res.status(404).json({ error: `Spend Card #${cardId} not found in this workspace.` });
      return;
    }
    const cardLabel = card.label;
    const velocityLimit =
      card.velocityLimitPerMin || DEFAULT_VELOCITY_LIMIT_PER_MIN;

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

    // Step 1.5: Velocity Guard — Autonomous Runaway Loop Circuit Breaker
    let recordedAttemptTs: number | null = null;
    if (!card.frozen) {
      const velocityCheck = checkVelocityBeforeCharge(cardId, velocityLimit);
      if (velocityCheck.tripped) {
        const tripped = await triggerVelocityCircuitBreaker({
          workspaceId,
          card,
          vendorName: vendor.name,
          vendorId: vendor.id,
          payTo: x402Challenge.payTo,
          endpoint: `/api/vendors/${vendor.id}/service`,
          amountXlm: x402Challenge.amountXlm,
          memo,
          agentIntent,
          attemptCount: velocityCheck.attemptCount,
          elapsedSec: velocityCheck.elapsedSec,
          velocityLimit: velocityCheck.limit,
        });

        const fullState = await buildFullState(workspaceId);
        res.status(429).json({
          ok: false,
          blocked: true,
          velocityTripped: true,
          autoFrozen: true,
          reason: tripped.reason,
          errorCode: 7,
          errorName: "RUNAWAY_VELOCITY",
          riskTag: tripped.riskTag,
          riskBadge: tripped.riskBadge,
          agentIntent: agentIntent ?? null,
          freezeTxHash: tripped.freezeTxHash,
          txHash: tripped.freezeTxHash ?? undefined,
          escalationId: tripped.escalation.id,
          escalation: tripped.escalation,
          x402Challenge,
          verificationTrace: tripped.verificationTrace,
          ledgerEntry: tripped.ledgerEntry,
          state: fullState,
        });
        return;
      }

      recordedAttemptTs = recordChargeAttempt(cardId).timestamp;
    }

    // Step 2: Enforce card policy & settle directly through Soroban spend_vault
    let spendResult: Awaited<ReturnType<typeof executeCardSpend>>;
    try {
      spendResult = await executeCardSpend(
        cardId,
        x402Challenge.payTo,
        x402Challenge.amountXlm,
        memo,
      );
    } catch (spendErr) {
      if (recordedAttemptTs !== null) {
        removeChargeAttempt(cardId, recordedAttemptTs);
      }
      throw spendErr;
    }

    if (!spendResult.ok) {
      if (recordedAttemptTs !== null) {
        removeChargeAttempt(cardId, recordedAttemptTs);
      }

      const riskMeta = computeRiskMetadata({
        errorCode: spendResult.errorCode,
        amountXlm: x402Challenge.amountXlm,
        perTxLimitXlm: card.perTxLimitXlm,
      });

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
        riskTag: riskMeta.riskTag,
        riskBadge: riskMeta.riskBadge,
        agentIntent,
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
        perTxLimitXlm: card.perTxLimitXlm,
        memo,
        reason: spendResult.blockedReason,
        agentIntent,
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
        riskTag: riskMeta.riskTag,
        riskBadge: riskMeta.riskBadge,
        agentIntent: agentIntent ?? null,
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
      agentIntent,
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
      agentIntent: agentIntent ?? null,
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
// External AI Agent x402 Proxy Gateway & Live HTTP MCP Server
// -----------------------------------------------------------------------------

function extractCardApiKey(req: Request): string | null {
  const direct = req.header("x-clearcap-key") || req.header("x-agent-key");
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

async function executeExternalAgentX402(input: {
  req: Request;
  workspaceId: string;
  card: StoredCard;
  rawTargetUrl: string;
  rawMethod: "GET" | "POST";
  upstreamBodyObj?: unknown;
  memo?: string;
  agentIntent?: string;
}): Promise<{ statusCode: number; payload: Record<string, unknown> }> {
  const { req, workspaceId, card, rawTargetUrl, rawMethod, agentIntent } = input;

  let resolvedUrl: string;
  try {
    resolvedUrl = resolveProxyTargetUrl(rawTargetUrl, req);
  } catch (urlErr) {
    return {
      statusCode: 400,
      payload: { ok: false, error: formatError(urlErr) },
    };
  }

  const upstreamBody =
    rawMethod === "POST" && input.upstreamBodyObj !== undefined
      ? JSON.stringify(input.upstreamBodyObj)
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
    return {
      statusCode: 200,
      payload: {
        ok: initialRes.ok,
        passthrough: true,
        status: initialRes.status,
        vendorResponse: passthroughBody,
        verificationTrace: null,
      },
    };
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
  } else if (
    challengeBody &&
    typeof challengeBody === "object" &&
    challengeBody.paymentRequired
  ) {
    challengeObj = challengeBody.paymentRequired;
  }

  if (!challengeObj || typeof challengeObj.payTo !== "string") {
    return {
      statusCode: 502,
      payload: {
        ok: false,
        error:
          "Upstream 402 response did not include a valid PAYMENT-REQUIRED payTo address.",
      },
    };
  }

  const payTo = challengeObj.payTo.trim();
  const rawAmountXlm = Number(challengeObj.amountXlm ?? challengeObj.amount);
  if (!Number.isFinite(rawAmountXlm) || rawAmountXlm <= 0) {
    return {
      statusCode: 502,
      payload: {
        ok: false,
        error:
          "Upstream 402 PAYMENT-REQUIRED header is missing a valid positive amountXlm.",
      },
    };
  }
  const amountXlm = roundXlm(rawAmountXlm);

  const matchedVendor = getVendorByAddress(payTo);
  const vendorName =
    typeof challengeObj.vendorName === "string" &&
    challengeObj.vendorName.trim()
      ? challengeObj.vendorName.trim()
      : matchedVendor?.name ??
        `External x402 (${payTo.slice(0, 6)}...${payTo.slice(-4)})`;
  const memo =
    typeof input.memo === "string" && input.memo.trim()
      ? input.memo.trim()
      : `Agent proxy call → ${vendorName}`;

  // Step 2.5: Velocity Guard — Autonomous Runaway Loop Circuit Breaker
  const velocityLimit =
    card.velocityLimitPerMin || DEFAULT_VELOCITY_LIMIT_PER_MIN;
  let recordedAttemptTs: number | null = null;
  if (!card.frozen) {
    const velocityCheck = checkVelocityBeforeCharge(card.id, velocityLimit);
    if (velocityCheck.tripped) {
      const tripped = await triggerVelocityCircuitBreaker({
        workspaceId,
        card,
        vendorName,
        vendorId: matchedVendor?.id,
        payTo,
        endpoint: rawTargetUrl,
        amountXlm,
        memo,
        agentIntent,
        attemptCount: velocityCheck.attemptCount,
        elapsedSec: velocityCheck.elapsedSec,
        velocityLimit: velocityCheck.limit,
      });

      const fullState = await buildFullState(workspaceId);
      return {
        statusCode: 429,
        payload: {
          ok: false,
          blocked: true,
          velocityTripped: true,
          autoFrozen: true,
          errorCode: 7,
          errorName: "RUNAWAY_VELOCITY",
          riskTag: tripped.riskTag,
          riskBadge: tripped.riskBadge,
          agentIntent: agentIntent ?? null,
          reason: tripped.reason,
          freezeTxHash: tripped.freezeTxHash,
          txHash: tripped.freezeTxHash ?? undefined,
          escalationId: tripped.escalation.id,
          escalation: tripped.escalation,
          verificationTrace: tripped.verificationTrace,
          ledgerEntry: tripped.ledgerEntry,
          state: fullState,
        },
      };
    }

    recordedAttemptTs = recordChargeAttempt(card.id).timestamp;
  }

  // Step 3: Enforce card policy live on Soroban spend_vault
  let spendResult: Awaited<ReturnType<typeof executeCardSpend>>;
  try {
    spendResult = await executeCardSpend(card.id, payTo, amountXlm, memo);
  } catch (spendErr) {
    if (recordedAttemptTs !== null) {
      removeChargeAttempt(card.id, recordedAttemptTs);
    }
    throw spendErr;
  }

  if (!spendResult.ok) {
    if (recordedAttemptTs !== null) {
      removeChargeAttempt(card.id, recordedAttemptTs);
    }

    const riskMeta = computeRiskMetadata({
      errorCode: spendResult.errorCode,
      amountXlm,
      perTxLimitXlm: card.perTxLimitXlm,
    });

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
      riskTag: riskMeta.riskTag,
      riskBadge: riskMeta.riskBadge,
      agentIntent,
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
      perTxLimitXlm: card.perTxLimitXlm,
      memo,
      reason: spendResult.blockedReason,
      agentIntent,
      errorCode: spendResult.errorCode,
      errorName: spendResult.errorName,
    });

    const fullState = await buildFullState(workspaceId);
    return {
      statusCode: 403,
      payload: {
        ok: false,
        blocked: true,
        errorCode: spendResult.errorCode,
        errorName: spendResult.errorName,
        riskTag: riskMeta.riskTag,
        riskBadge: riskMeta.riskBadge,
        agentIntent: agentIntent ?? null,
        reason: spendResult.blockedReason,
        escalationId: escalation?.id ?? null,
        escalation,
        verificationTrace,
        ledgerEntry,
        state: fullState,
      },
    };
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
    agentIntent,
    txHash: spendResult.txHash,
    receiptId: spendResult.receiptId,
    verificationTrace,
  });

  const fullState = await buildFullState(workspaceId);
  return {
    statusCode: 200,
    payload: {
      ok: true,
      blocked: false,
      txHash: spendResult.txHash,
      receiptId: spendResult.receiptId,
      paidXlm: amountXlm,
      agentIntent: agentIntent ?? null,
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${spendResult.txHash}`,
      vendorResponse,
      verificationTrace,
      ledgerEntry,
      state: fullState,
    },
  };
}

app.post("/api/agent/fetch", async (req: Request, res: Response) => {
  try {
    const apiKey = extractCardApiKey(req);
    if (!apiKey) {
      res.status(401).json({
        ok: false,
        error:
          "Missing API key. Provide x-clearcap-key, x-agent-key, or Authorization: Bearer <key>.",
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

    const rawMethod = String(
      req.body?.method ?? (req.body?.body !== undefined ? "POST" : "GET"),
    )
      .trim()
      .toUpperCase();
    if (rawMethod !== "GET" && rawMethod !== "POST") {
      res
        .status(400)
        .json({ ok: false, error: 'method must be "GET" or "POST".' });
      return;
    }

    const agentIntent = sanitizeAgentIntent(req.body?.agentIntent);
    const result = await executeExternalAgentX402({
      req,
      workspaceId,
      card,
      rawTargetUrl,
      rawMethod,
      upstreamBodyObj: req.body?.body,
      memo: typeof req.body?.memo === "string" ? req.body.memo : undefined,
      agentIntent,
    });

    res.status(result.statusCode).json(result.payload);
  } catch (err) {
    res.status(500).json({ ok: false, error: formatError(err) });
  }
});

// -----------------------------------------------------------------------------
// Zero-Dependency HTTP MCP Server (JSON-RPC 2.0) — POST /api/mcp
// -----------------------------------------------------------------------------

const MCP_TOOLS_MANIFEST = [
  {
    name: "clearcap_check_budget",
    description:
      "Inspect the live Stellar Testnet treasury balance, Spend Card per-tx cap, remaining rolling 24h cap, approved merchants, velocity guard limit, and frozen status.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "clearcap_pay_x402",
    description:
      "Execute a policy-enforced HTTP 402 (x402) payment on Stellar Testnet through ClearCap's spend_vault contract, Velocity Guard circuit breaker, and Telegram escalation rail.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Target HTTP 402 (x402) vendor URL (e.g. https://clearcap-api.onrender.com/api/vendors/cloudcompute/service)",
        },
        amount: {
          type: "number",
          description: "Optional requested charge amount in XLM",
        },
        merchant: {
          type: "string",
          description:
            "Optional merchant ID (cloudcompute, marketdata, roguevendor) or display label",
        },
        agentIntent: {
          type: "string",
          description:
            "Short human-readable business intent for audit logs & Telegram alerts (max 160 chars)",
        },
      },
      required: ["url"],
    },
  },
];

app.post("/api/mcp", async (req: Request, res: Response) => {
  const rpcBody = (req.body ?? {}) as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  };
  const rpcId = rpcBody.id ?? null;

  const apiKey = extractCardApiKey(req);
  if (!apiKey) {
    res.status(401).json({
      jsonrpc: "2.0",
      id: rpcId,
      error: {
        code: -32001,
        message:
          "Missing agent key. Send Authorization: Bearer <agentKey> or x-agent-key: <agentKey>.",
      },
    });
    return;
  }

  const match = findCardByApiKey(CONTRACT_ID, apiKey);
  if (!match) {
    res.status(401).json({
      jsonrpc: "2.0",
      id: rpcId,
      error: {
        code: -32001,
        message: "Invalid ClearCap agent key.",
      },
    });
    return;
  }

  const method = String(rpcBody.method ?? "").trim();

  if (method === "notifications/initialized") {
    res.status(204).end();
    return;
  }

  if (method === "ping") {
    res.json({ jsonrpc: "2.0", id: rpcId, result: {} });
    return;
  }

  if (method === "initialize") {
    res.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        protocolVersion: "2025-03-26",
        serverInfo: {
          name: "clearcap-stellar-mcp",
          version: "1.0.0",
        },
        capabilities: {
          tools: {},
        },
      },
    });
    return;
  }

  if (method === "tools/list") {
    res.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        tools: MCP_TOOLS_MANIFEST,
      },
    });
    return;
  }

  if (method === "tools/call") {
    const params = rpcBody.params ?? {};
    const toolName = String(params.name ?? "").trim();
    const args =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};

    try {
      if (toolName === "clearcap_check_budget") {
        const [vaultBalanceXlm, liveCard] = await Promise.all([
          getTreasuryBalance(match.workspaceId).catch(() => 0),
          getOnChainCard(match.card.id),
        ]);

        const perTxCap = liveCard?.perTxLimitXlm ?? match.card.perTxLimitXlm;
        const dailyCap = liveCard?.dailyLimitXlm ?? match.card.dailyLimitXlm;
        const spentToday = liveCard?.spentTodayXlm ?? match.card.spentTodayXlm;
        const frozen = liveCard?.frozen ?? match.card.frozen;
        const velocityLimit =
          match.card.velocityLimitPerMin || DEFAULT_VELOCITY_LIMIT_PER_MIN;
        const recentVelocity = getRecentChargeCount(match.card.id);
        const vendors = getVendorsPublic();
        const allowedMerchants =
          match.card.allowedVendorIds.length === 0
            ? ["any"]
            : match.card.allowedVendorIds.map((vid) => {
                const v = vendors.find((item) => item.id === vid);
                return v ? { id: v.id, name: v.name } : { id: vid, name: vid };
              });

        const budgetResult = {
          workspaceId: match.workspaceId,
          companyName: match.state.companyName,
          cardId: match.card.id,
          cardLabel: match.card.label,
          network: "stellar:testnet",
          contractId: CONTRACT_ID,
          treasuryBalanceXlm: roundXlm(vaultBalanceXlm),
          perTxLimitXlm: roundXlm(perTxCap),
          dailyLimitXlm: roundXlm(dailyCap),
          spentTodayXlm: roundXlm(spentToday),
          remainingDailyCapXlm: roundXlm(Math.max(0, dailyCap - spentToday)),
          allowedMerchants,
          velocityLimitPerMin: velocityLimit,
          recentChargesLast60s: recentVelocity,
          frozen,
        };

        res.json({
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(budgetResult, null, 2),
              },
            ],
          },
        });
        return;
      }

      if (toolName === "clearcap_pay_x402") {
        const rawUrlArg =
          typeof args.url === "string" ? args.url.trim() : "";
        const merchantArg =
          typeof args.merchant === "string" ? args.merchant.trim() : "";
        const rawAmount = Number(args.amount);
        const agentIntent = sanitizeAgentIntent(args.agentIntent);

        let targetUrl = rawUrlArg;
        if (!targetUrl && merchantArg) {
          const catalogVendor = getVendorById(merchantArg.toLowerCase());
          if (catalogVendor) {
            targetUrl = `http://127.0.0.1:${PORT}/api/vendors/${catalogVendor.id}/service`;
          }
        }

        if (!targetUrl) {
          res.json({
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: -32602,
              message:
                "clearcap_pay_x402 requires a valid url (or known merchant ID).",
            },
          });
          return;
        }

        const upstreamBodyObj: Record<string, unknown> = {};
        if (Number.isFinite(rawAmount) && rawAmount > 0) {
          upstreamBodyObj.amountXlm = roundXlm(rawAmount);
        }
        const memo = agentIntent
          ? agentIntent
          : merchantArg
            ? `MCP x402 payment → ${merchantArg}`
            : `MCP x402 payment`;
        upstreamBodyObj.memo = memo;

        const execRes = await executeExternalAgentX402({
          req,
          workspaceId: match.workspaceId,
          card: match.card,
          rawTargetUrl: targetUrl,
          rawMethod: "POST",
          upstreamBodyObj,
          memo,
          agentIntent,
        });

        // Strip bulky full workspace state from MCP text output so tool response stays crisp
        const { state: _omittedState, ...mcpSummary } = execRes.payload;
        void _omittedState;

        res.json({
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    httpStatus: execRes.statusCode,
                    ...mcpSummary,
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        });
        return;
      }

      res.json({
        jsonrpc: "2.0",
        id: rpcId,
        error: {
          code: -32601,
          message: `Unknown MCP tool: ${toolName}`,
        },
      });
      return;
    } catch (err) {
      res.json({
        jsonrpc: "2.0",
        id: rpcId,
        error: {
          code: -32000,
          message: formatError(err),
        },
      });
      return;
    }
  }

  res.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: {
      code: -32601,
      message: `Unsupported JSON-RPC method: ${method || "(empty)"}`,
    },
  });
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
      cardsSummary: escalationsPayload.cardsSummary,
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
