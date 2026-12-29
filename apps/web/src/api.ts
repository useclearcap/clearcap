import type {
  AgentProxyResponse,
  ChargeResponse,
  EscalationsResponse,
  EscrowCreateResponse,
  ResolveEscalationResponse,
  WorkspaceStateResponse,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

export const WORKSPACE_STORAGE_KEY = "clearcap_workspace_id";
const BROWSER_WORKSPACE_STORAGE_KEY = "clearcap_browser_workspace_id";

function safeStorageGet(key: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore private-mode / quota storage exceptions
  }
}

function sanitizeClientWorkspaceId(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
}

export function generateWorkspaceId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      suffix += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    suffix = Math.random().toString(36).slice(2, 12);
  }
  return `ws_${suffix}`;
}

export function getActiveWorkspaceId(): string {
  const stored = sanitizeClientWorkspaceId(safeStorageGet(WORKSPACE_STORAGE_KEY));
  if (stored) {
    if (
      stored.startsWith("ws_") &&
      !sanitizeClientWorkspaceId(safeStorageGet(BROWSER_WORKSPACE_STORAGE_KEY))
    ) {
      safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, stored);
    }
    return stored;
  }

  const generated = generateWorkspaceId();
  safeStorageSet(WORKSPACE_STORAGE_KEY, generated);
  safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, generated);
  return generated;
}

export function setActiveWorkspaceId(workspaceId: string): string {
  const cleaned = sanitizeClientWorkspaceId(workspaceId) || generateWorkspaceId();
  safeStorageSet(WORKSPACE_STORAGE_KEY, cleaned);
  if (cleaned.startsWith("ws_")) {
    safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, cleaned);
  }
  return cleaned;
}

export function switchToWalletWorkspace(publicKey: string): string {
  const current = sanitizeClientWorkspaceId(safeStorageGet(WORKSPACE_STORAGE_KEY));
  if (current && current.startsWith("ws_")) {
    safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, current);
  } else if (
    !sanitizeClientWorkspaceId(safeStorageGet(BROWSER_WORKSPACE_STORAGE_KEY))
  ) {
    safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, generateWorkspaceId());
  }

  const walletWsId = sanitizeClientWorkspaceId(`wallet_${publicKey.trim()}`);
  safeStorageSet(WORKSPACE_STORAGE_KEY, walletWsId);
  return walletWsId;
}

export function returnToBrowserWorkspace(): string {
  const savedBrowser = sanitizeClientWorkspaceId(
    safeStorageGet(BROWSER_WORKSPACE_STORAGE_KEY),
  );
  const nextId =
    savedBrowser && savedBrowser.startsWith("ws_")
      ? savedBrowser
      : generateWorkspaceId();
  safeStorageSet(WORKSPACE_STORAGE_KEY, nextId);
  safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, nextId);
  return nextId;
}

export function createFreshBrowserWorkspace(): string {
  const nextId = generateWorkspaceId();
  safeStorageSet(WORKSPACE_STORAGE_KEY, nextId);
  safeStorageSet(BROWSER_WORKSPACE_STORAGE_KEY, nextId);
  return nextId;
}

export function getConnectedWalletFromWorkspaceId(
  workspaceId?: string,
): string | null {
  const id = workspaceId ?? getActiveWorkspaceId();
  if (id.startsWith("wallet_") && id.length > "wallet_".length) {
    return id.slice("wallet_".length);
  }
  return null;
}

export function getApiOriginForSnippets(): string {
  if (API_BASE) return API_BASE;
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:4000";
    }
    return "https://clearcap-api.onrender.com";
  }
  return "https://clearcap-api.onrender.com";
}

async function requestJson<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const workspaceId = getActiveWorkspaceId();
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Clearcap-Workspace": workspaceId,
      ...(options?.headers ?? {}),
    },
  });

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
  } & T;

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

export interface WakeStatus {
  waking: boolean;
  attempt: number;
  elapsedMs: number;
  progress: number;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = window.setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, Math.max(0, ms));

    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function computeWakeProgress(elapsedMs: number): number {
  const ratio = 1 - Math.exp(-elapsedMs / 24_000);
  return Math.min(94, Math.max(8, Math.round(10 + 84 * ratio)));
}

/**
 * Fetches `/api/state` with Render free-tier cold-start armor.
 * - If the first response takes >3s or fails with a network/gateway error,
 *   automatically retries with backoff up to ~60s while reporting calm wake status.
 * - Returns `null` cleanly if aborted via `signal` (e.g. StrictMode remount).
 */
export async function fetchStateWithWakeRetry(options?: {
  signal?: AbortSignal;
  maxWaitMs?: number;
  slowThresholdMs?: number;
  onWakeStatus?: (status: WakeStatus) => void;
}): Promise<WorkspaceStateResponse | null> {
  const signal = options?.signal;
  const maxWaitMs = options?.maxWaitMs ?? 60_000;
  const slowThresholdMs = options?.slowThresholdMs ?? 3_000;
  const onWakeStatus = options?.onWakeStatus;

  const startTime = Date.now();
  let attempt = 0;
  let waking = false;
  let progressInterval: number | null = null;

  const enterWakingMode = () => {
    if (signal?.aborted) return;
    waking = true;
    const emit = () => {
      if (signal?.aborted) return;
      const elapsedMs = Date.now() - startTime;
      onWakeStatus?.({
        waking: true,
        attempt: Math.max(1, attempt),
        elapsedMs,
        progress: computeWakeProgress(elapsedMs),
      });
    };
    emit();
    if (progressInterval === null) {
      progressInterval = window.setInterval(emit, 350);
    }
  };

  const slowTimer = window.setTimeout(() => {
    enterWakingMode();
  }, slowThresholdMs);

  const backoffScheduleMs = [2000, 3000, 4000, 5000];

  try {
    while (!signal?.aborted) {
      attempt += 1;
      const elapsedBefore = Date.now() - startTime;
      const remainingMs = Math.max(2500, maxWaitMs - elapsedBefore);
      const attemptTimeoutMs = Math.min(
        attempt === 1 ? 18_000 : 12_000,
        remainingMs + 1500,
      );

      const attemptController = new AbortController();
      const onParentAbort = () => attemptController.abort();
      signal?.addEventListener("abort", onParentAbort, { once: true });
      const timeoutHandle = window.setTimeout(
        () => attemptController.abort(),
        attemptTimeoutMs,
      );

      try {
        const response = await fetch(`${API_BASE}/api/state`, {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "X-Clearcap-Workspace": getActiveWorkspaceId(),
          },
          signal: attemptController.signal,
        });

        if (response.ok) {
          const parsed = (await response.json().catch(() => null)) as
            | WorkspaceStateResponse
            | null;
          if (parsed && typeof parsed.contractId === "string") {
            if (waking) {
              onWakeStatus?.({
                waking: true,
                attempt,
                elapsedMs: Date.now() - startTime,
                progress: 100,
              });
            }
            return parsed;
          }
        }
      } catch {
        // Network error, CORS on 502 wake page, or per-attempt timeout — handled below
      } finally {
        window.clearTimeout(timeoutHandle);
        signal?.removeEventListener("abort", onParentAbort);
      }

      if (signal?.aborted) {
        return null;
      }

      const elapsedAfter = Date.now() - startTime;
      if (elapsedAfter >= maxWaitMs) {
        throw new Error(
          "Clearcap Treasury Engine is still starting up. Please retry in a moment.",
        );
      }

      enterWakingMode();

      const delayMs = Math.min(
        backoffScheduleMs[Math.min(attempt - 1, backoffScheduleMs.length - 1)],
        Math.max(500, maxWaitMs - elapsedAfter),
      );
      await abortableSleep(delayMs, signal);
    }

    return null;
  } finally {
    window.clearTimeout(slowTimer);
    if (progressInterval !== null) {
      window.clearInterval(progressInterval);
    }
  }
}

export function fetchState(): Promise<WorkspaceStateResponse> {
  return requestJson<WorkspaceStateResponse>("/api/state", { method: "GET" });
}

export function bootstrapWorkspace(input?: {
  companyName?: string;
  walletAddress?: string;
  force?: boolean;
}): Promise<{
  ok: boolean;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/workspace/bootstrap", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function renameWorkspace(companyName: string): Promise<{
  ok: boolean;
  workspaceId: string;
  companyName: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/workspace", {
    method: "PATCH",
    body: JSON.stringify({ companyName }),
  });
}

export function resetWorkspace(): Promise<{
  ok: boolean;
  reset: boolean;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/workspace/reset", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function depositTreasury(amountXlm: number): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/treasury/deposit", {
    method: "POST",
    body: JSON.stringify({ amountXlm }),
  });
}

export function withdrawTreasury(amountXlm: number): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/treasury/withdraw", {
    method: "POST",
    body: JSON.stringify({ amountXlm }),
  });
}

export function issueCard(input: {
  label: string;
  perTxLimitXlm: number;
  dailyLimitXlm: number;
  allowedVendorIds: string[];
  expiresInDays: number;
}): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/cards", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function toggleCardFreeze(
  cardId: number,
  frozen: boolean,
): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson(`/api/cards/${cardId}/freeze`, {
    method: "POST",
    body: JSON.stringify({ frozen }),
  });
}

export function unfreezeCard(cardId: number): Promise<{
  ok: boolean;
  cardId: number;
  frozen: boolean;
  velocityReset: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson(`/api/cards/${cardId}/unfreeze`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function updateCardPolicy(
  cardId: number,
  input: {
    perTxLimitXlm: number;
    dailyLimitXlm: number;
    allowedVendorIds: string[];
    expiresInDays?: number;
  },
): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson(`/api/cards/${cardId}/policy`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export async function chargeCard(
  cardId: number,
  input: {
    vendorId: string;
    amountXlm: number;
    memo: string;
    agentIntent?: string;
  },
): Promise<ChargeResponse> {
  const workspaceId = getActiveWorkspaceId();
  const response = await fetch(`${API_BASE}/api/cards/${cardId}/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Clearcap-Workspace": workspaceId,
    },
    body: JSON.stringify(input),
  });

  const data = (await response.json().catch(() => ({}))) as ChargeResponse & {
    error?: string;
  };

  // HTTP 429 with blocked: true is a valid Velocity Guard circuit-breaker response
  if (response.status === 429 && data.blocked) {
    return data;
  }

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

export async function callAgentProxy(
  apiKey: string,
  input: {
    targetUrl: string;
    method?: "GET" | "POST";
    body?: unknown;
    memo?: string;
    agentIntent?: string;
  },
): Promise<AgentProxyResponse> {
  const response = await fetch(`${API_BASE}/api/agent/fetch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-clearcap-key": apiKey,
    },
    body: JSON.stringify(input),
  });

  const data = (await response.json().catch(() => ({}))) as AgentProxyResponse;

  // HTTP 403 (policy block) and 429 (velocity circuit breaker) are valid enforcement responses
  if ((response.status === 403 || response.status === 429) && data.blocked) {
    return data;
  }

  if (!response.ok) {
    throw new Error(data.error || `Agent gateway error (${response.status})`);
  }

  return data;
}

export async function fetchHorizonTestnetBalance(
  publicKey: string,
): Promise<number> {
  try {
    const res = await fetch(
      `https://horizon-testnet.stellar.org/accounts/${encodeURIComponent(publicKey)}`,
    );
    if (!res.ok) return 0;
    const data = (await res.json()) as {
      balances?: Array<{ asset_type: string; balance: string }>;
    };
    const native = data.balances?.find((b) => b.asset_type === "native");
    if (!native) return 0;
    const val = Number.parseFloat(native.balance);
    return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
  } catch {
    return 0;
  }
}

export function createEscrow(input: {
  cardId: number;
  amountXlm: number;
  taskDesc: string;
}): Promise<EscrowCreateResponse> {
  return requestJson<EscrowCreateResponse>("/api/escrows", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function deliverEscrow(
  escrowId: number,
  deliverable?: string,
): Promise<{ ok: boolean; txHash: string; state: WorkspaceStateResponse }> {
  return requestJson(`/api/escrows/${escrowId}/deliver`, {
    method: "POST",
    body: JSON.stringify({ deliverable }),
  });
}

export function approveEscrow(escrowId: number): Promise<{
  ok: boolean;
  txHash: string;
  receiptId: number;
  state: WorkspaceStateResponse;
}> {
  return requestJson(`/api/escrows/${escrowId}/approve`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function disputeEscrow(escrowId: number): Promise<{
  ok: boolean;
  txHash: string;
  state: WorkspaceStateResponse;
}> {
  return requestJson(`/api/escrows/${escrowId}/dispute`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function fetchEscalations(): Promise<EscalationsResponse> {
  return requestJson<EscalationsResponse>("/api/escalations", {
    method: "GET",
  });
}

export function resolveEscalation(
  escalationId: string,
  action: "approve" | "deny" | "freeze",
): Promise<ResolveEscalationResponse> {
  return requestJson<ResolveEscalationResponse>(
    `/api/escalations/${encodeURIComponent(escalationId)}/resolve`,
    {
      method: "POST",
      body: JSON.stringify({ action, source: "dashboard" }),
    },
  );
}

export function getCsvExportUrl(workspaceId?: string): string {
  const ws = workspaceId || getActiveWorkspaceId();
  return `${API_BASE}/api/ledger/export.csv?workspace=${encodeURIComponent(ws)}`;
}

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function formatXlm(amount: number): string {
  return `${amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} XLM`;
}

export function shortAddress(address: string): string {
  if (!address || address.length < 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatExpiryDate(unixSeconds: number): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(unixSeconds * 1000));
  } catch {
    return "—";
  }
}
