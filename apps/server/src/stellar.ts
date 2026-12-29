import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_WORKSPACE_ID,
  REPO_ROOT,
  atomicWriteJson,
  sanitizeWorkspaceId,
} from "./store.js";

// Load repo-root .env first (works regardless of cwd), then local fallback
dotenv.config({ path: path.join(REPO_ROOT, ".env") });
dotenv.config();

export const CONTRACT_ID =
  process.env.CONTRACT_ID ||
  process.env.CLEARCAP_CONTRACT_ID ||
  "CA3BAGXH7YPQPHDT4LO2WFV3TA4A55RCH4YQQ3TG45EWZVNCH2E2745A";

export const SOROBAN_RPC_URL =
  process.env.STELLAR_RPC_URL ||
  process.env.SOROBAN_RPC_URL ||
  "https://soroban-testnet.stellar.org";

export const HORIZON_URL =
  process.env.STELLAR_HORIZON_URL ||
  process.env.HORIZON_URL ||
  "https://horizon-testnet.stellar.org";

export const FRIENDBOT_URL =
  process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";

export const XLM_SAC_ADDRESS =
  process.env.XLM_SAC ||
  process.env.XLM_SAC_ADDRESS ||
  Asset.native().contractId(Networks.TESTNET);

export const STROOPS_PER_XLM = 10_000_000;
const KEYS_FILE_PATH = path.join(REPO_ROOT, ".clearcap-keys.json");

export type VendorId = "cloudcompute" | "marketdata" | "roguevendor";

export interface VendorCatalogItem {
  id: VendorId;
  name: string;
  category: string;
  defaultPriceXlm: number;
  verified: boolean;
  description: string;
}

export interface VendorPublic extends VendorCatalogItem {
  publicKey: string;
}

export const VENDOR_CATALOG: readonly VendorCatalogItem[] = [
  {
    id: "cloudcompute",
    name: "CloudCompute API",
    category: "AI Infrastructure",
    defaultPriceXlm: 0.5,
    verified: true,
    description: "On-demand GPU inference & batch embedding compute cluster",
  },
  {
    id: "marketdata",
    name: "MarketData Pro",
    category: "Financial Data",
    defaultPriceXlm: 0.8,
    verified: true,
    description: "Institutional FX, equity, and treasury liquidity data feed",
  },
  {
    id: "roguevendor",
    name: "Unverified Data Broker",
    category: "Unverified",
    defaultPriceXlm: 0.4,
    verified: false,
    description: "Unapproved third-party data broker (excluded from default allowlists)",
  },
] as const;

export const WORKER_PROFILE = {
  id: "research-agent-4",
  name: "Research Agent #4",
  role: "Autonomous Financial Research Specialist",
};

interface KeyRecord {
  publicKey: string;
  secret: string;
}

interface PersistedKeys {
  treasuryOwner: KeyRecord;
  workspaceOwners: Record<string, KeyRecord>;
  vendors: Record<VendorId, KeyRecord>;
  subAgentWorker: KeyRecord;
  cardSpenders: Record<string, KeyRecord>;
}

interface VaultErrorInfo {
  name: string;
  reason: string;
}

// Mirrors VaultError discriminants in contracts/spend_vault/src/lib.rs exactly
export const VAULT_ERROR_MAP: Record<number, VaultErrorInfo> = {
  1: { name: "InvalidAmount", reason: "Amount must be greater than zero" },
  2: {
    name: "InvalidLimits",
    reason: "Per-transaction and daily limits must be positive, and per-tx cannot exceed daily limit",
  },
  3: { name: "CardNotFound", reason: "Spend card not found on-chain" },
  4: { name: "EscrowNotFound", reason: "Task escrow not found on-chain" },
  5: { name: "ReceiptNotFound", reason: "Receipt not found on-chain" },
  6: { name: "Unauthorized", reason: "Account is not authorized for this action" },
  7: { name: "CardFrozen", reason: "Card is frozen by Kill Switch" },
  8: { name: "CardExpired", reason: "Card has expired" },
  9: {
    name: "MerchantNotAllowed",
    reason: "Vendor is not on this card's approved allowlist",
  },
  10: { name: "ExceedsPerTxLimit", reason: "Exceeds per-transaction limit" },
  11: { name: "ExceedsDailyLimit", reason: "Exceeds 24h daily spending limit" },
  12: { name: "InsufficientTreasury", reason: "Insufficient treasury balance" },
  13: {
    name: "InvalidEscrowStatus",
    reason: "Task escrow is not in a valid state for this action",
  },
  14: { name: "Overflow", reason: "Arithmetic overflow in vault ledger" },
};

export class ContractCallError extends Error {
  public readonly errorCode?: number;
  public readonly errorName?: string;
  public readonly blockedReason?: string;
  public readonly rawError: string;

  constructor(
    message: string,
    rawError: string,
    opts?: { errorCode?: number; errorName?: string; blockedReason?: string },
  ) {
    super(message);
    this.name = "ContractCallError";
    this.rawError = rawError;
    this.errorCode = opts?.errorCode;
    this.errorName = opts?.errorName;
    this.blockedReason = opts?.blockedReason;
  }
}

const sorobanServer = new rpc.Server(SOROBAN_RPC_URL);

// Serialize on-chain writes to prevent Stellar sequence-number collisions
let txQueue: Promise<void> = Promise.resolve();

function withTxLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = txQueue.then(fn, fn);
  txQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function xlmToStroops(xlm: number): bigint {
  if (!Number.isFinite(xlm) || xlm <= 0) {
    throw new Error("Amount in XLM must be a positive number");
  }
  return BigInt(Math.round(xlm * STROOPS_PER_XLM));
}

export function stroopsToXlm(stroops: bigint | number | string): number {
  const num = Number(BigInt(stroops)) / STROOPS_PER_XLM;
  return Math.round(num * 10_000_000) / 10_000_000;
}

function createKeyRecord(): KeyRecord {
  const kp = Keypair.random();
  return {
    publicKey: kp.publicKey(),
    secret: kp.secret(),
  };
}

let cachedKeys: PersistedKeys | null = null;

function loadOrCreateKeys(): PersistedKeys {
  if (cachedKeys) {
    return cachedKeys;
  }

  if (fs.existsSync(KEYS_FILE_PATH)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(KEYS_FILE_PATH, "utf8"),
      ) as Partial<PersistedKeys>;

      if (
        parsed.treasuryOwner?.secret &&
        parsed.subAgentWorker?.secret &&
        parsed.vendors?.cloudcompute?.secret &&
        parsed.vendors?.marketdata?.secret &&
        parsed.vendors?.roguevendor?.secret
      ) {
        const workspaceOwners: Record<string, KeyRecord> = {
          ...(parsed.workspaceOwners ?? {}),
        };
        if (!workspaceOwners[DEFAULT_WORKSPACE_ID]) {
          workspaceOwners[DEFAULT_WORKSPACE_ID] = parsed.treasuryOwner;
        }
        cachedKeys = {
          treasuryOwner: parsed.treasuryOwner,
          workspaceOwners,
          vendors: {
            cloudcompute: parsed.vendors.cloudcompute,
            marketdata: parsed.vendors.marketdata,
            roguevendor: parsed.vendors.roguevendor,
          },
          subAgentWorker: parsed.subAgentWorker,
          cardSpenders: parsed.cardSpenders ?? {},
        };
        return cachedKeys;
      }
    } catch {
      // Fall through and regenerate cleanly if corrupted
    }
  }

  const defaultOwner = createKeyRecord();
  cachedKeys = {
    treasuryOwner: defaultOwner,
    workspaceOwners: {
      [DEFAULT_WORKSPACE_ID]: defaultOwner,
    },
    vendors: {
      cloudcompute: createKeyRecord(),
      marketdata: createKeyRecord(),
      roguevendor: createKeyRecord(),
    },
    subAgentWorker: createKeyRecord(),
    cardSpenders: {},
  };
  atomicWriteJson(KEYS_FILE_PATH, cachedKeys);
  return cachedKeys;
}

function saveKeys(keys: PersistedKeys): void {
  cachedKeys = keys;
  atomicWriteJson(KEYS_FILE_PATH, keys);
}

function getOrCreateWorkspaceOwnerRecord(
  workspaceId = DEFAULT_WORKSPACE_ID,
): KeyRecord {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const keys = loadOrCreateKeys();

  const existing = keys.workspaceOwners[safeId];
  if (existing?.secret && existing?.publicKey) {
    return existing;
  }

  if (safeId === DEFAULT_WORKSPACE_ID) {
    keys.workspaceOwners[DEFAULT_WORKSPACE_ID] = keys.treasuryOwner;
    saveKeys(keys);
    return keys.treasuryOwner;
  }

  const fresh = createKeyRecord();
  keys.workspaceOwners[safeId] = fresh;
  saveKeys(keys);
  return fresh;
}

export function resetWorkspaceKeys(
  workspaceId = DEFAULT_WORKSPACE_ID,
  cardIdsToRemove: number[] = [],
): void {
  const safeId = sanitizeWorkspaceId(workspaceId);
  const keys = loadOrCreateKeys();
  const freshOwner = createKeyRecord();
  keys.workspaceOwners[safeId] = freshOwner;
  if (safeId === DEFAULT_WORKSPACE_ID) {
    keys.treasuryOwner = freshOwner;
  }
  for (const cardId of cardIdsToRemove) {
    delete keys.cardSpenders[String(cardId)];
  }
  saveKeys(keys);
}

export function resetKeys(): void {
  cachedKeys = null;
  try {
    if (fs.existsSync(KEYS_FILE_PATH)) {
      fs.unlinkSync(KEYS_FILE_PATH);
    }
  } catch {
    // Ignore cleanup errors on ephemeral filesystems
  }
}

export function getOwnerPublicKey(
  workspaceId = DEFAULT_WORKSPACE_ID,
): string {
  return getOrCreateWorkspaceOwnerRecord(workspaceId).publicKey;
}

export function getVendorsPublic(): VendorPublic[] {
  const keys = loadOrCreateKeys();
  return VENDOR_CATALOG.map((vendor) => ({
    ...vendor,
    publicKey: keys.vendors[vendor.id].publicKey,
  }));
}

export function getVendorById(vendorId: string): VendorPublic | undefined {
  return getVendorsPublic().find((v) => v.id === vendorId);
}

export function getVendorByAddress(publicKey: string): VendorPublic | undefined {
  return getVendorsPublic().find((v) => v.publicKey === publicKey);
}

export function getWorkerPublic(): {
  id: string;
  name: string;
  role: string;
  publicKey: string;
} {
  const keys = loadOrCreateKeys();
  return {
    ...WORKER_PROFILE,
    publicKey: keys.subAgentWorker.publicKey,
  };
}

export function parseContractError(rawError: string): {
  errorCode: number;
  errorName: string;
  blockedReason: string;
} | null {
  const match =
    rawError.match(/Error\(Contract,\s*#(\d+)\)/i) ||
    rawError.match(/Contract,\s*#(\d+)/i) ||
    rawError.match(/contract error\s*#?(\d+)/i);

  if (!match) {
    return null;
  }

  const code = Number(match[1]);
  const info = VAULT_ERROR_MAP[code];
  if (info) {
    return {
      errorCode: code,
      errorName: info.name,
      blockedReason: info.reason,
    };
  }

  return {
    errorCode: code,
    errorName: `ContractError${code}`,
    blockedReason: `On-chain policy rejected transaction (Contract Error #${code})`,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getNativeXlmBalance(publicKey: string): Promise<number> {
  try {
    const response = await fetch(
      `${HORIZON_URL}/accounts/${encodeURIComponent(publicKey)}`,
    );
    if (response.status === 404) {
      return 0;
    }
    if (!response.ok) {
      return 0;
    }
    const data = (await response.json()) as {
      balances?: Array<{ asset_type: string; balance: string }>;
    };
    const native = data.balances?.find((b) => b.asset_type === "native");
    if (!native) {
      return 0;
    }
    const parsed = Number.parseFloat(native.balance);
    return Number.isFinite(parsed) ? Math.round(parsed * 10_000) / 10_000 : 0;
  } catch {
    return 0;
  }
}

export async function fundAccount(publicKey: string): Promise<boolean> {
  const existingBalance = await getNativeXlmBalance(publicKey);
  if (existingBalance > 0) {
    return false;
  }

  let lastErr: Error | null = null;
  for (let tryNum = 0; tryNum < 3; tryNum++) {
    try {
      const res = await fetch(
        `${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`,
      );

      if (res.ok) {
        lastErr = null;
        break;
      }

      const body = await res.text();
      if (
        body.includes("createAccountAlreadyExist") ||
        body.includes("op_already_exists")
      ) {
        return false;
      }

      lastErr = new Error(
        `Friendbot funding failed for ${publicKey} (${res.status}): ${body}`,
      );
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw lastErr;
      }
    } catch (err) {
      if (err === lastErr) {
        throw err;
      }
      lastErr =
        err instanceof Error
          ? err
          : new Error(`Friendbot network error for ${publicKey}`);
    }

    if (tryNum < 2) {
      await sleep(1500 * (tryNum + 1));
    }
  }

  if (lastErr) {
    throw lastErr;
  }

  // Wait briefly until Soroban RPC sees the newly created account
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await sorobanServer.getAccount(publicKey);
      return true;
    } catch {
      await sleep(500);
    }
  }

  return true;
}

export async function fundCoreAccounts(
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<void> {
  const keys = loadOrCreateKeys();
  const ownerPub = getOwnerPublicKey(workspaceId);
  const addresses = [
    ownerPub,
    keys.vendors.cloudcompute.publicKey,
    keys.vendors.marketdata.publicKey,
    keys.vendors.roguevendor.publicKey,
    keys.subAgentWorker.publicKey,
  ];
  await Promise.all(addresses.map((addr) => fundAccount(addr)));
}

async function invokeContractRead<T>(
  method: string,
  args: xdr.ScVal[],
): Promise<T> {
  const ownerPub = getOwnerPublicKey();
  const dummyAccount = new Account(ownerPub, "0");
  const contract = new Contract(CONTRACT_ID);

  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await sorobanServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    const parsed = parseContractError(sim.error);
    throw new ContractCallError(
      parsed?.blockedReason ?? sim.error,
      sim.error,
      parsed ?? undefined,
    );
  }

  if (!sim.result?.retval) {
    return undefined as T;
  }

  return scValToNative(sim.result.retval) as T;
}

async function invokeContractWriteForTarget<T>(
  targetContractId: string,
  signer: Keypair,
  method: string,
  args: xdr.ScVal[],
): Promise<{ txHash: string; value: T }> {
  return withTxLock(async () => {
    const account = await sorobanServer.getAccount(signer.publicKey());
    const contract = new Contract(targetContractId);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await sorobanServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const parsed = parseContractError(sim.error);
      throw new ContractCallError(
        parsed?.blockedReason ?? `Soroban simulation failed: ${sim.error}`,
        sim.error,
        parsed ?? undefined,
      );
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    assembled.sign(signer);

    const sendRes = await sorobanServer.sendTransaction(assembled);
    if (sendRes.status === "ERROR") {
      const raw = sendRes.errorResult
        ? sendRes.errorResult.toXDR("base64")
        : "Transaction rejected by Soroban RPC";
      const parsed = parseContractError(raw);
      throw new ContractCallError(
        parsed?.blockedReason ?? `Transaction submission error: ${raw}`,
        raw,
        parsed ?? undefined,
      );
    }

    if (sendRes.status === "TRY_AGAIN_LATER") {
      throw new Error("Stellar Testnet RPC busy (TRY_AGAIN_LATER). Please retry.");
    }

    const txHash = sendRes.hash;

    for (let attempt = 0; attempt < 35; attempt++) {
      const txRes = await sorobanServer.getTransaction(txHash);

      if (txRes.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
        await sleep(1000);
        continue;
      }

      if (txRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const retval = txRes.returnValue ?? sim.result?.retval;
        const value = retval ? (scValToNative(retval) as T) : (undefined as T);
        return { txHash, value };
      }

      if (txRes.status === rpc.Api.GetTransactionStatus.FAILED) {
        const raw = `Transaction ${txHash} failed on Stellar Testnet`;
        const parsed = parseContractError(raw);
        throw new ContractCallError(
          parsed?.blockedReason ?? raw,
          raw,
          parsed ?? undefined,
        );
      }
    }

    throw new Error(`Timed out waiting for transaction ${txHash} to confirm`);
  });
}

async function invokeContractWrite<T>(
  signer: Keypair,
  method: string,
  args: xdr.ScVal[],
): Promise<{ txHash: string; value: T }> {
  return invokeContractWriteForTarget<T>(CONTRACT_ID, signer, method, args);
}

export async function verifySettledTransaction(
  txHash: string,
): Promise<{ verified: boolean; ledger?: number }> {
  try {
    const txRes = await sorobanServer.getTransaction(txHash);
    if (txRes.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { verified: true, ledger: txRes.ledger };
    }
    return { verified: false };
  } catch {
    return { verified: false };
  }
}

// -----------------------------------------------------------------------------
// Treasury Operations
// -----------------------------------------------------------------------------

export async function depositTreasury(
  amountXlm: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string; amountXlm: number }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);
  const amountStroops = xlmToStroops(amountXlm);

  const { txHash } = await invokeContractWrite<void>(
    ownerKp,
    "deposit_treasury",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(XLM_SAC_ADDRESS).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ],
  );

  return { txHash, amountXlm };
}

export async function withdrawTreasury(
  amountXlm: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string; amountXlm: number }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);
  const amountStroops = xlmToStroops(amountXlm);

  const { txHash } = await invokeContractWrite<void>(
    ownerKp,
    "withdraw_treasury",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(XLM_SAC_ADDRESS).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ],
  );

  return { txHash, amountXlm };
}

export async function getTreasuryBalance(
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<number> {
  const ownerPub = getOwnerPublicKey(workspaceId);
  const stroops = await invokeContractRead<bigint | number>(
    "get_treasury_balance",
    [
      new Address(ownerPub).toScVal(),
      new Address(XLM_SAC_ADDRESS).toScVal(),
    ],
  );
  return stroopsToXlm(stroops ?? 0n);
}

// -----------------------------------------------------------------------------
// Scoped Spend Card Operations
// -----------------------------------------------------------------------------

export interface IssueCardInput {
  label: string;
  perTxLimitXlm: number;
  dailyLimitXlm: number;
  allowedVendorIds: string[];
  expiresInDays: number;
}

export interface IssueCardResult {
  cardId: number;
  txHash: string;
  spenderPublicKey: string;
  expiresAt: number;
}

export async function issueCard(
  input: IssueCardInput,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<IssueCardResult> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);

  // Create and fund a dedicated independent Stellar account for this spend card
  const spenderRecord = createKeyRecord();
  await fundAccount(spenderRecord.publicKey);

  const perTxStroops = xlmToStroops(input.perTxLimitXlm);
  const dailyStroops = xlmToStroops(input.dailyLimitXlm);
  const days = Math.max(1, Math.min(3650, Math.round(input.expiresInDays || 30)));
  const expiresAt = Math.floor(Date.now() / 1000) + days * 86_400;

  const allowedAddresses: xdr.ScVal[] = [];
  for (const vid of input.allowedVendorIds) {
    const vendor = getVendorById(vid);
    if (vendor) {
      allowedAddresses.push(new Address(vendor.publicKey).toScVal());
    }
  }

  const { txHash, value } = await invokeContractWrite<bigint | number>(
    ownerKp,
    "issue_card",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(spenderRecord.publicKey).toScVal(),
      nativeToScVal(input.label.trim(), { type: "string" }),
      new Address(XLM_SAC_ADDRESS).toScVal(),
      nativeToScVal(perTxStroops, { type: "i128" }),
      nativeToScVal(dailyStroops, { type: "i128" }),
      xdr.ScVal.scvVec(allowedAddresses),
      nativeToScVal(BigInt(expiresAt), { type: "u64" }),
    ],
  );

  const cardId = Number(value);
  const keys = loadOrCreateKeys();
  keys.cardSpenders[String(cardId)] = spenderRecord;
  saveKeys(keys);

  return {
    cardId,
    txHash,
    spenderPublicKey: spenderRecord.publicKey,
    expiresAt,
  };
}

export async function setCardFrozen(
  cardId: number,
  frozen: boolean,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);

  const { txHash } = await invokeContractWrite<void>(
    ownerKp,
    "set_card_frozen",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      nativeToScVal(BigInt(cardId), { type: "u64" }),
      nativeToScVal(frozen, { type: "bool" }),
    ],
  );

  return { txHash };
}

export interface UpdateCardPolicyInput {
  cardId: number;
  perTxLimitXlm: number;
  dailyLimitXlm: number;
  allowedVendorIds: string[];
  expiresAt: number;
}

export async function updateCardPolicy(
  input: UpdateCardPolicyInput,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string; expiresAt: number }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);

  const perTxStroops = xlmToStroops(input.perTxLimitXlm);
  const dailyStroops = xlmToStroops(input.dailyLimitXlm);
  const expiresAt = Math.max(
    Math.floor(Date.now() / 1000) + 3600,
    Math.round(input.expiresAt),
  );

  const allowedAddresses: xdr.ScVal[] = [];
  for (const vid of input.allowedVendorIds) {
    const vendor = getVendorById(vid);
    if (vendor) {
      allowedAddresses.push(new Address(vendor.publicKey).toScVal());
    }
  }

  const { txHash } = await invokeContractWrite<void>(
    ownerKp,
    "update_card_policy",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      nativeToScVal(BigInt(input.cardId), { type: "u64" }),
      nativeToScVal(perTxStroops, { type: "i128" }),
      nativeToScVal(dailyStroops, { type: "i128" }),
      xdr.ScVal.scvVec(allowedAddresses),
      nativeToScVal(BigInt(expiresAt), { type: "u64" }),
    ],
  );

  return { txHash, expiresAt };
}

export interface OnChainCardState {
  id: number;
  perTxLimitXlm: number;
  dailyLimitXlm: number;
  spentTodayXlm: number;
  totalSpentXlm: number;
  windowStart: number;
  expiresAt: number;
  frozen: boolean;
}

export async function getOnChainCard(
  cardId: number,
): Promise<OnChainCardState | null> {
  try {
    const raw = await invokeContractRead<{
      id: bigint | number;
      per_tx_limit: bigint | number;
      daily_limit: bigint | number;
      spent_today: bigint | number;
      total_spent: bigint | number;
      window_start: bigint | number;
      expires_at: bigint | number;
      frozen: boolean;
    }>("get_card", [nativeToScVal(BigInt(cardId), { type: "u64" })]);

    if (!raw) {
      return null;
    }

    // Mirror rolling 24h window reset visually if > 24h elapsed since window_start
    const nowSec = Math.floor(Date.now() / 1000);
    const windowStart = Number(raw.window_start);
    const spentTodayStroops =
      nowSec >= windowStart + 86_400 ? 0n : BigInt(raw.spent_today);

    return {
      id: Number(raw.id),
      perTxLimitXlm: stroopsToXlm(raw.per_tx_limit),
      dailyLimitXlm: stroopsToXlm(raw.daily_limit),
      spentTodayXlm: stroopsToXlm(spentTodayStroops),
      totalSpentXlm: stroopsToXlm(raw.total_spent),
      windowStart,
      expiresAt: Number(raw.expires_at),
      frozen: Boolean(raw.frozen),
    };
  } catch {
    return null;
  }
}

export type CardSpendResult =
  | {
      ok: true;
      txHash: string;
      receiptId: number;
    }
  | {
      ok: false;
      blockedReason: string;
      errorCode: number;
      errorName: string;
    };

export async function executeCardSpend(
  cardId: number,
  vendorIdOrAddress: string,
  amountXlm: number,
  memo: string,
): Promise<CardSpendResult> {
  const keys = loadOrCreateKeys();
  const spenderRecord = keys.cardSpenders[String(cardId)];
  if (!spenderRecord) {
    throw new Error(`No local spender keypair found for card #${cardId}`);
  }

  const vendor = getVendorById(vendorIdOrAddress);
  const merchantAddress = vendor ? vendor.publicKey : vendorIdOrAddress.trim();
  let merchantScVal: xdr.ScVal;
  try {
    merchantScVal = new Address(merchantAddress).toScVal();
  } catch {
    throw new Error(
      `Invalid merchant Stellar address received in payment challenge: ${merchantAddress}`,
    );
  }
  const spenderKp = Keypair.fromSecret(spenderRecord.secret);
  const amountStroops = xlmToStroops(amountXlm);

  try {
    const { txHash, value } = await invokeContractWrite<bigint | number>(
      spenderKp,
      "spend",
      [
        nativeToScVal(BigInt(cardId), { type: "u64" }),
        merchantScVal,
        nativeToScVal(amountStroops, { type: "i128" }),
        nativeToScVal(memo.slice(0, 120), { type: "string" }),
      ],
    );

    return {
      ok: true,
      txHash,
      receiptId: Number(value),
    };
  } catch (err) {
    if (err instanceof ContractCallError && err.errorCode !== undefined) {
      return {
        ok: false,
        blockedReason:
          err.blockedReason ??
          `Blocked by on-chain spend policy (#${err.errorCode})`,
        errorCode: err.errorCode,
        errorName: err.errorName ?? `ContractError${err.errorCode}`,
      };
    }
    throw err;
  }
}

// -----------------------------------------------------------------------------
// Agent-to-Agent Task Escrow Operations
// -----------------------------------------------------------------------------

export type CreateEscrowResult =
  | {
      ok: true;
      escrowId: number;
      txHash: string;
    }
  | {
      ok: false;
      blockedReason: string;
      errorCode: number;
      errorName: string;
    };

export async function createTaskEscrow(
  cardId: number,
  amountXlm: number,
  taskDesc: string,
): Promise<CreateEscrowResult> {
  const keys = loadOrCreateKeys();
  const spenderRecord = keys.cardSpenders[String(cardId)];
  if (!spenderRecord) {
    throw new Error(`No local spender keypair found for card #${cardId}`);
  }

  const spenderKp = Keypair.fromSecret(spenderRecord.secret);
  const workerPub = keys.subAgentWorker.publicKey;
  const amountStroops = xlmToStroops(amountXlm);

  try {
    const { txHash, value } = await invokeContractWrite<bigint | number>(
      spenderKp,
      "create_escrow",
      [
        nativeToScVal(BigInt(cardId), { type: "u64" }),
        new Address(workerPub).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" }),
        nativeToScVal(taskDesc.trim().slice(0, 180), { type: "string" }),
      ],
    );

    return {
      ok: true,
      escrowId: Number(value),
      txHash,
    };
  } catch (err) {
    if (err instanceof ContractCallError && err.errorCode !== undefined) {
      return {
        ok: false,
        blockedReason:
          err.blockedReason ??
          `Blocked by on-chain spend policy (#${err.errorCode})`,
        errorCode: err.errorCode,
        errorName: err.errorName ?? `ContractError${err.errorCode}`,
      };
    }
    throw err;
  }
}

export async function submitTaskDeliverable(
  escrowId: number,
  deliverable: string,
): Promise<{ txHash: string }> {
  const keys = loadOrCreateKeys();
  const workerKp = Keypair.fromSecret(keys.subAgentWorker.secret);

  const { txHash } = await invokeContractWrite<void>(
    workerKp,
    "submit_deliverable",
    [
      nativeToScVal(BigInt(escrowId), { type: "u64" }),
      nativeToScVal(deliverable.trim().slice(0, 240), { type: "string" }),
    ],
  );

  return { txHash };
}

export async function approveTaskEscrow(
  escrowId: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string; receiptId: number }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);

  const { txHash, value } = await invokeContractWrite<bigint | number>(
    ownerKp,
    "approve_escrow",
    [
      nativeToScVal(BigInt(escrowId), { type: "u64" }),
      new Address(ownerKp.publicKey()).toScVal(),
    ],
  );

  return { txHash, receiptId: Number(value) };
}

export async function disputeTaskEscrow(
  escrowId: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<{ txHash: string }> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);

  const { txHash } = await invokeContractWrite<void>(
    ownerKp,
    "dispute_and_refund",
    [
      nativeToScVal(BigInt(escrowId), { type: "u64" }),
      new Address(ownerKp.publicKey()).toScVal(),
    ],
  );

  return { txHash };
}

// -----------------------------------------------------------------------------
// Human-in-the-Loop 1-Time Override Settlement (Vault Withdraw + SAC Transfer)
// -----------------------------------------------------------------------------

export async function executeOverrideSettlement(input: {
  workspaceId: string;
  payTo: string;
  amountXlm: number;
}): Promise<{
  txHash: string;
  vaultWithdrawTxHash: string;
  amountXlm: number;
}> {
  const ownerRecord = getOrCreateWorkspaceOwnerRecord(input.workspaceId);
  const ownerKp = Keypair.fromSecret(ownerRecord.secret);
  const amountStroops = xlmToStroops(input.amountXlm);

  let recipientScVal: xdr.ScVal;
  try {
    recipientScVal = new Address(input.payTo.trim()).toScVal();
  } catch {
    throw new Error(`Invalid override recipient Stellar address: ${input.payTo}`);
  }

  // Step 1: Debit the workspace owner's on-chain TreasuryBalance inside spend_vault
  // without ever weakening the Spend Card's on-chain policy limits.
  const { txHash: vaultWithdrawTxHash } = await invokeContractWrite<void>(
    ownerKp,
    "withdraw_treasury",
    [
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(XLM_SAC_ADDRESS).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ],
  );

  // Step 2: Settle directly to the vendor via the SEP-41 XLM Stellar Asset Contract.
  try {
    const { txHash } = await invokeContractWriteForTarget<void>(
      XLM_SAC_ADDRESS,
      ownerKp,
      "transfer",
      [
        new Address(ownerKp.publicKey()).toScVal(),
        recipientScVal,
        nativeToScVal(amountStroops, { type: "i128" }),
      ],
    );

    return {
      txHash,
      vaultWithdrawTxHash,
      amountXlm: input.amountXlm,
    };
  } catch (transferErr) {
    // Best-effort return of withdrawn funds back into spend_vault if transfer fails
    await invokeContractWrite<void>(ownerKp, "deposit_treasury", [
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(XLM_SAC_ADDRESS).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ]).catch(() => undefined);

    throw transferErr;
  }
}
