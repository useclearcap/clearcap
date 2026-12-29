import crypto from "node:crypto";
import type { SpendEscalation } from "./store.js";

const TELEGRAM_API_BASE = "https://api.telegram.org";

let cachedBotUsername: string | null = null;

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

function getBotToken(): string | null {
  const raw = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return raw ? raw : null;
}

function getWebhookSecret(): string | null {
  const raw = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  return raw ? raw : null;
}

function getPublicApiUrl(): string | null {
  const raw = (
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  return raw ? raw : null;
}

export function isTelegramConfigured(): boolean {
  return Boolean(getBotToken());
}

export function getTelegramBotUsername(): string | null {
  const envUser = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
  if (envUser) {
    return envUser;
  }
  return cachedBotUsername;
}

export function getTelegramDeepLinkUrl(workspaceId: string): string | null {
  const username = getTelegramBotUsername();
  if (!username) {
    return null;
  }
  return `https://t.me/${username}?start=${encodeURIComponent(workspaceId)}`;
}

export function verifyTelegramWebhookSecret(
  receivedToken: string | undefined,
): boolean {
  const expected = getWebhookSecret();
  if (!expected) {
    return true;
  }
  if (!receivedToken) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(receivedToken, "utf8");
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stellarExpertTxLink(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(txHash)}`;
}

async function callTelegramApi<T>(
  method: string,
  payload: Record<string, unknown>,
): Promise<T | null> {
  const token = getBotToken();
  if (!token) {
    return null;
  }

  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
    } | null;

    if (!res.ok || !data?.ok) {
      console.warn(
        `[clearcap/telegram] ${method} failed (${res.status}): ${data?.description ?? "Unknown error"}`,
      );
      return null;
    }

    return (data.result ?? null) as T | null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[clearcap/telegram] ${method} request error: ${msg}`);
    return null;
  }
}

export async function initTelegramBot(): Promise<void> {
  const token = getBotToken();
  if (!token) {
    return;
  }

  // Auto-discover bot username if TELEGRAM_BOT_USERNAME was omitted
  if (!getTelegramBotUsername()) {
    const me = await callTelegramApi<{ username?: string }>("getMe", {});
    if (me?.username) {
      cachedBotUsername = me.username.replace(/^@/, "");
    }
  }

  // Register Pocket CFO slash commands cleanly on startup
  await callTelegramApi<boolean>("setMyCommands", {
    commands: [
      {
        command: "status",
        description: "Live treasury balance, cards & today's spend",
      },
      {
        command: "panic",
        description: "Emergency kill-switch: freeze all active cards on-chain",
      },
      {
        command: "unfreeze",
        description: "Restore a frozen agent card on-chain",
      },
      {
        command: "help",
        description: "Show ClearCap Guard commands",
      },
    ],
  });

  const publicApiUrl = getPublicApiUrl();
  if (!publicApiUrl) {
    return;
  }

  if (!/^https:\/\//i.test(publicApiUrl)) {
    console.warn(
      `[clearcap/telegram] Skipping setWebhook: PUBLIC_API_URL must be https:// (got ${publicApiUrl})`,
    );
    return;
  }

  const webhookUrl = `${publicApiUrl}/api/telegram/webhook`;
  const payload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  };
  const secret = getWebhookSecret();
  if (secret) {
    payload.secret_token = secret;
  }

  const ok = await callTelegramApi<boolean>("setWebhook", payload);
  if (ok) {
    const handle = getTelegramBotUsername();
    console.log(
      `[clearcap/telegram] Webhook registered${handle ? ` (@${handle})` : ""} -> ${webhookUrl}`,
    );
  }
}

export async function sendTelegramMessage(
  chatId: string,
  htmlText: string,
  extra?: Record<string, unknown>,
): Promise<TelegramMessage | null> {
  return callTelegramApi<TelegramMessage>("sendMessage", {
    chat_id: chatId,
    text: htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(extra ?? {}),
  });
}

export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  text: string,
  showAlert = false,
): Promise<void> {
  await callTelegramApi<boolean>("answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    text: text.slice(0, 190),
    show_alert: showAlert,
  });
}

function formatEscalationDetailsHtml(
  companyName: string,
  escalation: SpendEscalation,
): string {
  const amount = Number.isFinite(escalation.amountXlm)
    ? escalation.amountXlm.toFixed(2)
    : escalation.amountUsdc.toFixed(2);
  const violation = escalation.errorName
    ? `${escalation.reason} (${escalation.errorName})`
    : escalation.reason;

  const lines = [
    `<b>Agent:</b> ${escapeHtml(escalation.agentName)} (Card #${escalation.cardId})`,
    `<b>Vendor:</b> ${escapeHtml(escalation.vendor)}`,
    `<b>Amount:</b> ${amount} XLM`,
    `<b>Violation:</b> ${escapeHtml(violation)}`,
  ];

  if (escalation.riskBadge) {
    lines.push(`<b>Risk Badge:</b> <code>${escapeHtml(escalation.riskBadge)}</code>`);
  }

  if (escalation.agentIntent) {
    lines.push(`💬 <b>Intent:</b> "${escapeHtml(escalation.agentIntent)}"`);
  }

  lines.push(`<b>Workspace:</b> ${escapeHtml(companyName)}`);
  return lines.join("\n");
}

export async function sendEscalationAlert(
  chatId: string,
  companyName: string,
  escalation: SpendEscalation,
): Promise<number | null> {
  const text = [
    `⚠️ <b>ClearCap Guard — Spend Escalation</b>`,
    ``,
    formatEscalationDetailsHtml(companyName, escalation),
    ``,
    `<i>Blocked pre-settlement on Stellar (0.00 XLM moved). Expires in 5 minutes.</i>`,
  ].join("\n");

  const msg = await sendTelegramMessage(chatId, text, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✅ Approve 1-Time Override",
            callback_data: `approve:${escalation.id}`,
          },
          {
            text: "✖ Deny",
            callback_data: `deny:${escalation.id}`,
          },
        ],
        [
          {
            text: "🛑 Freeze Vault On-Chain",
            callback_data: `freeze:${escalation.id}`,
          },
        ],
      ],
    },
  });

  return msg?.message_id ?? null;
}

export async function editEscalationResolutionMessage(
  chatId: string,
  messageId: number,
  companyName: string,
  escalation: SpendEscalation,
): Promise<void> {
  const sourceLabel =
    escalation.resolvedBy === "telegram"
      ? "Telegram"
      : escalation.resolvedBy === "dashboard"
        ? "Dashboard"
        : escalation.resolvedBy === "velocity_guard"
          ? "Velocity Guard"
          : "System";

  let header = "ℹ️ <b>ClearCap Guard — Resolved</b>";
  let outcomeLine = `<b>Status:</b> ${escapeHtml(escalation.status)}`;

  if (escalation.status === "approved_override") {
    header = "✅ <b>ClearCap Guard — 1-Time Override Settled</b>";
    outcomeLine = `<b>Verdict:</b> Approved via ${sourceLabel}`;
  } else if (escalation.status === "denied") {
    header = "✖ <b>ClearCap Guard — Request Denied</b>";
    outcomeLine = `<b>Verdict:</b> Denied via ${sourceLabel} (0.00 XLM moved)`;
  } else if (escalation.status === "frozen_vault") {
    header = "🛑 <b>ClearCap Guard — Card Frozen On-Chain</b>";
    outcomeLine = `<b>Verdict:</b> Kill-switch executed via ${sourceLabel}`;
  } else if (escalation.status === "expired") {
    header = "⏱ <b>ClearCap Guard — Escalation Expired</b>";
    outcomeLine = `<b>Verdict:</b> 5-minute approval window elapsed (0.00 XLM moved)`;
  }

  const lines = [
    header,
    ``,
    formatEscalationDetailsHtml(companyName, escalation),
    ``,
    outcomeLine,
  ];

  if (escalation.txHash) {
    const shortHash = `${escalation.txHash.slice(0, 8)}...${escalation.txHash.slice(-6)}`;
    lines.push(
      `<b>On-Chain Proof:</b> <a href="${stellarExpertTxLink(escalation.txHash)}">Stellar Expert (${escapeHtml(shortHash)}) ↗</a>`,
    );
  }

  await callTelegramApi<TelegramMessage>("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [] },
  });
}

export async function sendRunawayAutoFreezeAlert(input: {
  chatId: string;
  companyName: string;
  cardId: number;
  cardLabel: string;
  attemptCount: number;
  elapsedSec: number;
  velocityLimit: number;
  riskBadge: string;
  agentIntent?: string;
  freezeTxHash: string;
}): Promise<number | null> {
  const shortHash = `${input.freezeTxHash.slice(0, 8)}...${input.freezeTxHash.slice(-6)}`;
  const lines = [
    `🛑 <b>Runaway Loop Auto-Frozen On-Chain</b>`,
    ``,
    `<b>Card:</b> ${escapeHtml(input.cardLabel)} (Card #${input.cardId})`,
    `<b>Velocity:</b> ${input.attemptCount} charges in ${input.elapsedSec}s (limit ${input.velocityLimit}/60s)`,
    `<b>Risk Badge:</b> <code>${escapeHtml(input.riskBadge)}</code>`,
  ];

  if (input.agentIntent) {
    lines.push(`💬 <b>Intent:</b> "${escapeHtml(input.agentIntent)}"`);
  }

  lines.push(
    `<b>Workspace:</b> ${escapeHtml(input.companyName)}`,
    `<b>Freeze Proof:</b> <a href="${stellarExpertTxLink(input.freezeTxHash)}">Stellar Expert (${escapeHtml(shortHash)}) ↗</a>`,
    ``,
    `<i>Circuit breaker locked this Spend Card on Soroban Testnet automatically.</i>`,
  );

  const msg = await sendTelegramMessage(input.chatId, lines.join("\n"), {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "🔓 Unfreeze Card On-Chain",
            callback_data: `unfreeze:${input.cardId}`,
          },
        ],
      ],
    },
  });

  return msg?.message_id ?? null;
}

export async function editTelegramMessageHtml(
  chatId: string,
  messageId: number,
  htmlText: string,
): Promise<void> {
  await callTelegramApi<TelegramMessage>("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [] },
  });
}

export function formatStellarExpertAnchor(txHash: string, label?: string): string {
  const shortHash = `${txHash.slice(0, 8)}...${txHash.slice(-6)}`;
  const text = label ?? `Stellar Expert (${shortHash})`;
  return `<a href="${stellarExpertTxLink(txHash)}">${escapeHtml(text)} ↗</a>`;
}
