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
export const STATE_FILE_PATH = path.join(DATA_DIR, "clearcap-state.json");

export function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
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
  verificationTrace?: VerificationTrace;
}

export interface WorkspaceState {
  initialized: boolean;
  contractId: string;
  bootstrappedAt?: string;
  cards: StoredCard[];
  escrows: StoredEscrow[];
  ledger: LedgerEntry[];
}

export function createDefaultState(contractId: string): WorkspaceState {
  return {
    initialized: false,
    contractId,
    cards: [],
    escrows: [],
    ledger: [],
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

export function loadState(contractId: string): WorkspaceState {
  if (!fs.existsSync(STATE_FILE_PATH)) {
    return createDefaultState(contractId);
  }

  try {
    const raw = fs.readFileSync(STATE_FILE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>;

    // If contract ID changed, reset workspace cache so IDs stay in sync with chain
    if (parsed.contractId && parsed.contractId !== contractId) {
      return createDefaultState(contractId);
    }

    let backfilled = false;
    const cards: StoredCard[] = Array.isArray(parsed.cards)
      ? parsed.cards.map((rawCard) => {
          const card = rawCard as Partial<StoredCard>;
          if (!card.apiKey || typeof card.apiKey !== "string") {
            backfilled = true;
            return {
              ...(card as StoredCard),
              apiKey: generateCardApiKey(),
            };
          }
          return card as StoredCard;
        })
      : [];

    const loaded: WorkspaceState = {
      initialized: Boolean(parsed.initialized),
      contractId,
      bootstrappedAt: parsed.bootstrappedAt,
      cards,
      escrows: Array.isArray(parsed.escrows) ? parsed.escrows : [],
      ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
    };

    if (backfilled) {
      saveState(loaded);
    }

    return loaded;
  } catch {
    return createDefaultState(contractId);
  }
}

export function saveState(state: WorkspaceState): void {
  atomicWriteJson(STATE_FILE_PATH, state);
}

export function resetState(contractId: string): WorkspaceState {
  ensureDataDir();
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      fs.unlinkSync(STATE_FILE_PATH);
    }
  } catch {
    // Fallback to overwriting with fresh state
  }
  const fresh = createDefaultState(contractId);
  saveState(fresh);
  return fresh;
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
