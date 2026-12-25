import type {
  AgentProxyResponse,
  ChargeResponse,
  EscrowCreateResponse,
  WorkspaceStateResponse,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

export function getApiOriginForSnippets(): string {
  if (API_BASE) return API_BASE;
  if (typeof window !== "undefined") return window.location.origin;
  return "http://localhost:4000";
}

async function requestJson<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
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

export function fetchState(): Promise<WorkspaceStateResponse> {
  return requestJson<WorkspaceStateResponse>("/api/state", { method: "GET" });
}

export function bootstrapWorkspace(): Promise<{
  ok: boolean;
  state: WorkspaceStateResponse;
}> {
  return requestJson("/api/workspace/bootstrap", {
    method: "POST",
    body: JSON.stringify({}),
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

export function chargeCard(
  cardId: number,
  input: { vendorId: string; amountXlm: number; memo: string },
): Promise<ChargeResponse> {
  return requestJson<ChargeResponse>(`/api/cards/${cardId}/charge`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function callAgentProxy(
  apiKey: string,
  input: {
    targetUrl: string;
    method?: "GET" | "POST";
    body?: unknown;
    memo?: string;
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

  // HTTP 403 with blocked: true is a valid on-chain policy enforcement response
  if (response.status === 403 && data.blocked) {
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

export function getCsvExportUrl(): string {
  return `${API_BASE}/api/ledger/export.csv`;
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
