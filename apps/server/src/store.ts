import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function generateCardApiKey(): string {
  return `cc_live_${crypto.randomBytes(12).toString("hex")}`;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
export const DATA_DIR = path.join(REPO_ROOT, "data");
export const WORKSPACES_DIR = path.join(DATA_DIR, "workspaces");
export const LEGACY_STATE_FILE_PATH = path.join(DATA_DIR, "clearcap-state.json");

export const DEFAULT_WORKSPACE_ID = "default";
export const DEFAULT_COMPANY_NAME = "Northstar AI Ops";
export const DEFAULT_VELOCITY_LIMIT_PER_MIN = 3;
export const VELOCITY_WINDOW_MS = 60_000;

export type WorkspaceIdentityType = "workspace" | "wallet";

export function ensureDataDir(): void {
  if (!fs.existsSync(WORKSPACES_DIR)) {
    fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
  }
}

export function sanitizeWorkspaceId(raw?: string | null): string {
  if (!raw || typeof raw !== "string") {
    return DEFAULT_WORKSPACE_ID;
  }
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  return cleaned || DEFAULT_WORKSPACE_ID;
}

export function sanitizeCompanyName(
  raw?: string | null,
  fallback = DEFAULT_COMPANY_NAME,
): string {
  if (!raw || typeof raw !== "string") {
    return fallback;
  }
  const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, 64);
  return cleaned || fallback;
}

export function inferWorkspaceIdentity(
  workspaceId: string,
  explicitWalletAddress?: string | null,
): { identityType: WorkspaceIdentityType; walletAddress?: string } {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const trimmedWallet =
    typeof explicitWalletAddress === "string"
      ? explicitWalletAddress.trim()
      : "";

  if (safeId.startsWith("wallet_")) {
    const suffix = safeId.slice("wallet_".length);
    return {
      identityType: "wallet",
      walletAddress: trimmedWallet || suffix || undefined,
    };
  }

  if (trimmedWallet) {
    return {
      identityType: "wallet",
      walletAddress: trimmedWallet,
    };
  }

  return {
    identityType: "workspace",
    walletAddress: undefined,
  };
}

export function getWorkspaceFilePath(workspaceId: string): string {
  const safeId = sanitizeWorkspaceId(workspaceId);
  return path.join(WORKSPACES_DIR, `${safeId}.json`);
}

export type EscrowStatusName =
  | "Funded"
  | "Submitted"
  | "Released"
  | "Disputed"
  | "Refunded";

export interface StoredCard {
  id: number;
  label: string;
  apiKey: string;
  spenderPublicKey: string;
  perTxLimitXlm: number;
  dailyLimitXlm: number;
  spentTodayXlm: number;
  totalSpentXlm: number;
  windowStart: number;
  allowedVendorIds: string[];
  expiresAt: number;
  frozen: boolean;
  velocityLimitPerMin: number;
  issuedTxHash: string;
  createdAt: string;
}

export interface VerificationTrace {
  challengeStatus: number;
  payTo: string;
  amountXlm: number;
  contractId: string;
  policyResult: "APPROVED" | "BLOCKED";
  errorCode?: number;
  errorName?: string;
  reason?: string;
  txHash?: string;
  receiptId?: number;
  explorerUrl?: string;
}

export interface StoredEscrow {
  id: number;
  cardId: number;
  cardLabel: string;
  workerName: string;
  workerPublicKey: string;
  amountXlm: number;
  taskDesc: string;
  deliverable: string;
  status: EscrowStatusName;
  createdAt: string;
  fundedTxHash: string;
  deliverTxHash?: string;
  settledTxHash?: string;
  receiptId?: number;
}

export type LedgerEntryType =
  | "settled_spend"
  | "blocked_fraud"
  | "escrow_funded"
  | "escrow_released"
  | "escrow_clawback"
  | "treasury_deposit"
  | "treasury_withdraw";

export type LedgerStatus = "settled" | "blocked" | "locked" | "refunded";

export type EscalationStatus =
  | "pending"
  | "approved_override"
  | "denied"
  | "frozen_vault"
  | "expired";

export type EscalationResolutionSource =
  | "telegram"
  | "dashboard"
  | "velocity_guard";

export const ESCALATION_TTL_MS = 5 * 60 * 1000;

export interface SpendEscalation {
  id: string;
  workspaceId: string;
  cardId: number;
  agentName: string;
  vendor: string;
  vendorId?: string;
  payTo: string;
  endpoint: string;
  amountUsdc: number;
  amountXlm: number;
  memo: string;
  reason: string;
  agentIntent?: string;
  riskBadge?: string;
  riskTag?: string;
  velocityCount?: number;
  velocityWindowSec?: number;
  errorCode?: number;
  errorName?: string;
  status: EscalationStatus;
  createdAt: string;
  expiresAt: string;
  resolvedAt?: string;
  resolvedBy?: EscalationResolutionSource;
  txHash?: string;
  vaultWithdrawTxHash?: string;
  telegramMessageId?: number;
}

export interface LedgerEntry {
  id: string;
  type: LedgerEntryType;
  status: LedgerStatus;
  timestamp: string;
  cardId?: number;
  cardLabel: string;
  vendorId?: string;
  vendorName: string;
  amountXlm: number;
  memo: string;
  txHash?: string;
  receiptId?: number;
  escrowId?: number;
  errorCode?: number;
  errorName?: string;
  blockedReason?: string;
  riskTag?: string;
  riskBadge?: string;
  agentIntent?: string;
  verificationTrace?: VerificationTrace;
}

export interface WorkspaceState {
  workspaceId: string;
  companyName: string;
  identityType: WorkspaceIdentityType;
  walletAddress?: string;
  telegramChatId?: string;
  telegramUsername?: string;
  telegramLinkedAt?: string;
  initialized: boolean;
  contractId: string;
  bootstrappedAt?: string;
  createdAt: string;
  cards: StoredCard[];
  escrows: StoredEscrow[];
  ledger: LedgerEntry[];
  escalations: SpendEscalation[];
}

export function createDefaultState(
  contractId: string,
  workspaceId = DEFAULT_WORKSPACE_ID,
  opts?: { companyName?: string; walletAddress?: string },
): WorkspaceState {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const { identityType, walletAddress } = inferWorkspaceIdentity(
    safeId,
    opts?.walletAddress,
  );
  return {
    workspaceId: safeId,
    companyName: sanitizeCompanyName(opts?.companyName, DEFAULT_COMPANY_NAME),
    identityType,
    ...(walletAddress ? { walletAddress } : {}),
    initialized: false,
    contractId,
    createdAt: new Date().toISOString(),
    cards: [],
    escrows: [],
    ledger: [],
    escalations: [],
  };
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, payload, "utf8");

  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Windows fallback when destination is briefly locked
    fs.writeFileSync(filePath, payload, "utf8");
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

function hydrateWorkspaceState(
  raw: string,
  contractId: string,
  safeId: string,
): { state: WorkspaceState; dirty: boolean } {
  const parsed = JSON.parse(raw) as Partial<WorkspaceState>;

  // If contract ID changed, reset workspace cache so IDs stay in sync with chain
  if (parsed.contractId && parsed.contractId !== contractId) {
    return {
      state: createDefaultState(contractId, safeId, {
        companyName: parsed.companyName,
        walletAddress: parsed.walletAddress,
      }),
      dirty: false,
    };
  }

  let dirty = false;
  const cards: StoredCard[] = Array.isArray(parsed.cards)
    ? parsed.cards.map((rawCard) => {
        const card = rawCard as Partial<StoredCard>;
        let nextCard = card as StoredCard;
        if (!card.apiKey || typeof card.apiKey !== "string") {
          dirty = true;
          nextCard = {
            ...nextCard,
            apiKey: generateCardApiKey(),
          };
        }
        if (
          typeof card.velocityLimitPerMin !== "number" ||
          !Number.isFinite(card.velocityLimitPerMin) ||
          card.velocityLimitPerMin <= 0
        ) {
          dirty = true;
          nextCard = {
            ...nextCard,
            velocityLimitPerMin: DEFAULT_VELOCITY_LIMIT_PER_MIN,
          };
        }
        return nextCard;
      })
    : [];

  const inferred = inferWorkspaceIdentity(safeId, parsed.walletAddress);
  const identityType: WorkspaceIdentityType =
    parsed.identityType === "wallet" || inferred.identityType === "wallet"
      ? "wallet"
      : "workspace";
  const walletAddress = parsed.walletAddress || inferred.walletAddress;

  const loaded: WorkspaceState = {
    workspaceId: safeId,
    companyName: sanitizeCompanyName(parsed.companyName, DEFAULT_COMPANY_NAME),
    identityType,
    ...(walletAddress ? { walletAddress } : {}),
    ...(typeof parsed.telegramChatId === "string" && parsed.telegramChatId.trim()
      ? { telegramChatId: parsed.telegramChatId.trim() }
      : {}),
    ...(typeof parsed.telegramUsername === "string" &&
    parsed.telegramUsername.trim()
      ? { telegramUsername: parsed.telegramUsername.trim() }
      : {}),
    ...(typeof parsed.telegramLinkedAt === "string" &&
    parsed.telegramLinkedAt.trim()
      ? { telegramLinkedAt: parsed.telegramLinkedAt.trim() }
      : {}),
    initialized: Boolean(parsed.initialized),
    contractId,
    bootstrappedAt: parsed.bootstrappedAt,
    createdAt:
      typeof parsed.createdAt === "string" && parsed.createdAt
        ? parsed.createdAt
        : parsed.bootstrappedAt ?? new Date().toISOString(),
    cards,
    escrows: Array.isArray(parsed.escrows) ? parsed.escrows : [],
    ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
    escalations: Array.isArray(parsed.escalations) ? parsed.escalations : [],
  };

  return { state: loaded, dirty };
}

export function loadState(
  contractId: string,
  workspaceId = DEFAULT_WORKSPACE_ID,
): WorkspaceState {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const filePath = getWorkspaceFilePath(safeId);

  let sourcePath: string | null = null;
  let migratedLegacy = false;

  if (fs.existsSync(filePath)) {
    sourcePath = filePath;
  } else if (
    safeId === DEFAULT_WORKSPACE_ID &&
    fs.existsSync(LEGACY_STATE_FILE_PATH)
  ) {
    sourcePath = LEGACY_STATE_FILE_PATH;
    migratedLegacy = true;
  }

  if (!sourcePath) {
    return createDefaultState(contractId, safeId);
  }

  try {
    const raw = fs.readFileSync(sourcePath, "utf8");
    const { state, dirty } = hydrateWorkspaceState(raw, contractId, safeId);
    if (dirty || migratedLegacy) {
      saveState(state);
    }
    return state;
  } catch {
    return createDefaultState(contractId, safeId);
  }
}

export function saveState(state: WorkspaceState): void {
  const safeId = sanitizeWorkspaceId(state.workspaceId);
  state.workspaceId = safeId;
  atomicWriteJson(getWorkspaceFilePath(safeId), state);
}

export function resetState(
  contractId: string,
  workspaceId = DEFAULT_WORKSPACE_ID,
): WorkspaceState {
  ensureDataDir();
  const safeId = sanitizeWorkspaceId(workspaceId);
  const filePath = getWorkspaceFilePath(safeId);

  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    if (
      safeId === DEFAULT_WORKSPACE_ID &&
      fs.existsSync(LEGACY_STATE_FILE_PATH)
    ) {
      fs.unlinkSync(LEGACY_STATE_FILE_PATH);
    }
  } catch {
    // Fallback to overwriting with fresh state
  }

  const fresh = createDefaultState(contractId, safeId);
  saveState(fresh);
  return fresh;
}

export function findCardByApiKey(
  contractId: string,
  apiKey: string,
): { workspaceId: string; state: WorkspaceState; card: StoredCard } | null {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return null;
  }

  ensureDataDir();
  const checkedIds = new Set<string>();

  try {
    const entries = fs.readdirSync(WORKSPACES_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const wsId = sanitizeWorkspaceId(entry.name.slice(0, -".json".length));
      if (checkedIds.has(wsId)) {
        continue;
      }
      checkedIds.add(wsId);

      const state = loadState(contractId, wsId);
      const card = state.cards.find((c) => c.apiKey === trimmedKey);
      if (card) {
        return { workspaceId: state.workspaceId, state, card };
      }
    }
  } catch {
    // Ignore scan errors and check legacy fallback below
  }

  if (
    !checkedIds.has(DEFAULT_WORKSPACE_ID) &&
    fs.existsSync(LEGACY_STATE_FILE_PATH)
  ) {
    const defaultState = loadState(contractId, DEFAULT_WORKSPACE_ID);
    const card = defaultState.cards.find((c) => c.apiKey === trimmedKey);
    if (card) {
      return {
        workspaceId: defaultState.workspaceId,
        state: defaultState,
        card,
      };
    }
  }

  return null;
}

export function appendLedgerEntry(
  state: WorkspaceState,
  entry: Omit<LedgerEntry, "id" | "timestamp"> & { timestamp?: string },
): LedgerEntry {
  const created: LedgerEntry = {
    id: `led_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: entry.timestamp ?? new Date().toISOString(),
    ...entry,
  };
  state.ledger.unshift(created);
  saveState(state);
  return created;
}

export function generateEscalationId(): string {
  return `esc_${crypto.randomBytes(6).toString("hex")}`;
}

export function expireStaleEscalations(state: WorkspaceState): boolean {
  const now = Date.now();
  let changed = false;

  for (const escalation of state.escalations) {
    if (escalation.status !== "pending") {
      continue;
    }
    const expiresMs = Date.parse(escalation.expiresAt);
    if (Number.isFinite(expiresMs) && now >= expiresMs) {
      escalation.status = "expired";
      changed = true;
    }
  }

  if (changed) {
    saveState(state);
  }
  return changed;
}

export function createSpendEscalation(
  state: WorkspaceState,
  input: {
    cardId: number;
    agentName: string;
    vendor: string;
    vendorId?: string;
    payTo: string;
    endpoint: string;
    amountXlm: number;
    memo: string;
    reason: string;
    agentIntent?: string;
    riskBadge?: string;
    riskTag?: string;
    velocityCount?: number;
    velocityWindowSec?: number;
    errorCode?: number;
    errorName?: string;
    status?: EscalationStatus;
    resolvedAt?: string;
    resolvedBy?: EscalationResolutionSource;
    txHash?: string;
  },
): SpendEscalation {
  const nowMs = Date.now();
  const created: SpendEscalation = {
    id: generateEscalationId(),
    workspaceId: state.workspaceId,
    cardId: input.cardId,
    agentName: input.agentName,
    vendor: input.vendor,
    ...(input.vendorId ? { vendorId: input.vendorId } : {}),
    payTo: input.payTo,
    endpoint: input.endpoint,
    amountUsdc: input.amountXlm,
    amountXlm: input.amountXlm,
    memo: input.memo,
    reason: input.reason,
    ...(input.agentIntent ? { agentIntent: input.agentIntent } : {}),
    ...(input.riskBadge ? { riskBadge: input.riskBadge } : {}),
    ...(input.riskTag ? { riskTag: input.riskTag } : {}),
    ...(input.velocityCount !== undefined
      ? { velocityCount: input.velocityCount }
      : {}),
    ...(input.velocityWindowSec !== undefined
      ? { velocityWindowSec: input.velocityWindowSec }
      : {}),
    ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
    ...(input.errorName ? { errorName: input.errorName } : {}),
    status: input.status ?? "pending",
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ESCALATION_TTL_MS).toISOString(),
    ...(input.resolvedAt ? { resolvedAt: input.resolvedAt } : {}),
    ...(input.resolvedBy ? { resolvedBy: input.resolvedBy } : {}),
    ...(input.txHash ? { txHash: input.txHash } : {}),
  };

  state.escalations.unshift(created);
  // Keep recent history bounded to 50 escalations per workspace
  if (state.escalations.length > 50) {
    state.escalations = state.escalations.slice(0, 50);
  }
  saveState(state);
  return created;
}

export function listAllWorkspaceStates(contractId: string): WorkspaceState[] {
  ensureDataDir();
  const checkedIds = new Set<string>();
  const results: WorkspaceState[] = [];

  try {
    const entries = fs.readdirSync(WORKSPACES_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const wsId = sanitizeWorkspaceId(entry.name.slice(0, -".json".length));
      if (checkedIds.has(wsId)) {
        continue;
      }
      checkedIds.add(wsId);
      results.push(loadState(contractId, wsId));
    }
  } catch {
    // Ignore scan errors and check legacy fallback below
  }

  if (
    !checkedIds.has(DEFAULT_WORKSPACE_ID) &&
    fs.existsSync(LEGACY_STATE_FILE_PATH)
  ) {
    results.push(loadState(contractId, DEFAULT_WORKSPACE_ID));
  }

  return results;
}

export function findWorkspaceByTelegramChatId(
  contractId: string,
  chatId: string,
): { workspaceId: string; state: WorkspaceState } | null {
  const trimmed = chatId.trim();
  if (!trimmed) {
    return null;
  }

  const matches = listAllWorkspaceStates(contractId).filter(
    (s) => s.telegramChatId === trimmed,
  );
  if (matches.length === 0) {
    return null;
  }

  // Prefer the most recently linked (or created) workspace for this Telegram chat
  matches.sort((a, b) => {
    const aTime = Date.parse(a.telegramLinkedAt ?? a.bootstrappedAt ?? a.createdAt) || 0;
    const bTime = Date.parse(b.telegramLinkedAt ?? b.bootstrappedAt ?? b.createdAt) || 0;
    return bTime - aTime;
  });

  const latest = matches[0];
  return { workspaceId: latest.workspaceId, state: latest };
}

export function findCardById(
  contractId: string,
  cardId: number,
  preferredChatId?: string,
): { workspaceId: string; state: WorkspaceState; card: StoredCard } | null {
  if (!Number.isInteger(cardId) || cardId <= 0) {
    return null;
  }

  const all = listAllWorkspaceStates(contractId);
  if (preferredChatId) {
    const preferred = all.filter((s) => s.telegramChatId === preferredChatId);
    for (const state of preferred) {
      const card = state.cards.find((c) => c.id === cardId);
      if (card) {
        return { workspaceId: state.workspaceId, state, card };
      }
    }
  }

  for (const state of all) {
    const card = state.cards.find((c) => c.id === cardId);
    if (card) {
      return { workspaceId: state.workspaceId, state, card };
    }
  }

  return null;
}

export function findEscalationById(
  contractId: string,
  escalationId: string,
): {
  workspaceId: string;
  state: WorkspaceState;
  escalation: SpendEscalation;
} | null {
  const trimmedId = escalationId.trim();
  if (!trimmedId) {
    return null;
  }

  ensureDataDir();
  const checkedIds = new Set<string>();

  try {
    const entries = fs.readdirSync(WORKSPACES_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const wsId = sanitizeWorkspaceId(entry.name.slice(0, -".json".length));
      if (checkedIds.has(wsId)) {
        continue;
      }
      checkedIds.add(wsId);

      const state = loadState(contractId, wsId);
      const escalation = state.escalations.find((e) => e.id === trimmedId);
      if (escalation) {
        return { workspaceId: state.workspaceId, state, escalation };
      }
    }
  } catch {
    // Ignore scan errors and check legacy fallback below
  }

  if (
    !checkedIds.has(DEFAULT_WORKSPACE_ID) &&
    fs.existsSync(LEGACY_STATE_FILE_PATH)
  ) {
    const defaultState = loadState(contractId, DEFAULT_WORKSPACE_ID);
    const escalation = defaultState.escalations.find((e) => e.id === trimmedId);
    if (escalation) {
      return {
        workspaceId: defaultState.workspaceId,
        state: defaultState,
        escalation,
      };
    }
  }

  return null;
}
