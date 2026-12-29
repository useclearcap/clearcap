export type VendorId = "cloudcompute" | "marketdata" | "roguevendor";

export interface VendorPublic {
  id: VendorId;
  name: string;
  category: string;
  defaultPriceXlm: number;
  verified: boolean;
  description: string;
  publicKey: string;
}

export interface WorkerPublic {
  id: string;
  name: string;
  role: string;
  publicKey: string;
}

export interface SpendCard {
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
  velocityLimitPerMin?: number;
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
  escalationId?: string | null;
  escalation?: SpendEscalation | null;
  txHash?: string;
  receiptId?: number;
  explorerUrl?: string;
}

export type EscrowStatus =
  | "Funded"
  | "Submitted"
  | "Released"
  | "Disputed"
  | "Refunded";

export interface TaskEscrow {
  id: number;
  cardId: number;
  cardLabel: string;
  workerName: string;
  workerPublicKey: string;
  amountXlm: number;
  taskDesc: string;
  deliverable: string;
  status: EscrowStatus;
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
  riskTag?: string;
  riskBadge?: string;
  agentIntent?: string;
  verificationTrace?: VerificationTrace;
}

export interface KpiSummary {
  treasuryBalanceXlm: number;
  activeCardsCount: number;
  totalCardsCount: number;
  totalSettledXlm: number;
  fraudBlockedCount: number;
  fraudSavedXlm: number;
  lockedEscrowXlm: number;
}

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

export interface CardSummaryItem {
  id: number;
  label: string;
  frozen: boolean;
  velocityLimitPerMin: number;
}

export interface TelegramGuardStatus {
  configured: boolean;
  connected: boolean;
  username: string | null;
  botUsername: string | null;
  deepLinkUrl: string | null;
}

export interface EscalationsResponse {
  workspaceId: string;
  companyName: string;
  escalations: SpendEscalation[];
  pendingCount: number;
  cardsSummary?: CardSummaryItem[];
  telegram: TelegramGuardStatus;
}

export interface ResolveEscalationResponse {
  ok: boolean;
  alreadyResolved: boolean;
  escalation: SpendEscalation;
  txHash: string | null;
  escalations: SpendEscalation[];
  pendingCount: number;
  cardsSummary?: CardSummaryItem[];
  telegram: TelegramGuardStatus;
  state: WorkspaceStateResponse;
}

export type WorkspaceIdentityType = "workspace" | "wallet";

export interface WorkspaceStateResponse {
  workspaceId: string;
  companyName: string;
  identityType: WorkspaceIdentityType;
  walletAddress: string | null;
  createdAt: string;
  initialized: boolean;
  bootstrappedAt: string | null;
  contractId: string;
  xlmSacAddress: string;
  ownerAddress: string;
  ownerWalletXlm: number;
  treasuryBalanceXlm: number;
  vendors: VendorPublic[];
  worker: WorkerPublic;
  cards: SpendCard[];
  escrows: TaskEscrow[];
  ledger: LedgerEntry[];
  pendingEscalationsCount?: number;
  telegramConnected?: boolean;
  kpis: KpiSummary;
}

export interface X402Challenge {
  x402Version: number;
  scheme: string;
  network: string;
  asset: string;
  amountXlm: number;
  payTo: string;
  vendorId: string;
  vendorName: string;
}

export interface ChargeResponse {
  ok: boolean;
  blocked: boolean;
  velocityTripped?: boolean;
  autoFrozen?: boolean;
  reason?: string;
  errorCode?: number;
  errorName?: string;
  riskTag?: string;
  riskBadge?: string;
  agentIntent?: string | null;
  freezeTxHash?: string | null;
  escalationId?: string | null;
  escalation?: SpendEscalation | null;
  txHash?: string;
  receiptId?: number;
  x402Challenge?: X402Challenge;
  paymentResponse?: Record<string, unknown> | null;
  vendorPayload?: Record<string, unknown> | null;
  verificationTrace?: VerificationTrace;
  ledgerEntry?: LedgerEntry;
  state: WorkspaceStateResponse;
}

export interface AgentProxyResponse {
  ok: boolean;
  blocked?: boolean;
  velocityTripped?: boolean;
  autoFrozen?: boolean;
  passthrough?: boolean;
  status?: number;
  error?: string;
  errorCode?: number;
  errorName?: string;
  riskTag?: string;
  riskBadge?: string;
  agentIntent?: string | null;
  freezeTxHash?: string | null;
  reason?: string;
  escalationId?: string | null;
  escalation?: SpendEscalation | null;
  txHash?: string;
  receiptId?: number;
  paidXlm?: number;
  vendorResponse?: unknown;
  verificationTrace?: VerificationTrace | null;
  ledgerEntry?: LedgerEntry;
  state?: WorkspaceStateResponse;
}

export interface EscrowCreateResponse {
  ok: boolean;
  blocked: boolean;
  reason?: string;
  errorCode?: number;
  errorName?: string;
  escrow?: TaskEscrow;
  txHash?: string;
  state: WorkspaceStateResponse;
}
