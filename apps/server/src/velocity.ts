import { DEFAULT_VELOCITY_LIMIT_PER_MIN, VELOCITY_WINDOW_MS } from "./store.js";

export type RiskTag =
  | "RUNAWAY_VELOCITY"
  | "OVER_CAP"
  | "DAILY_CAP"
  | "UNLISTED_MERCHANT"
  | "POLICY_BLOCK";

export interface VelocityCheckResult {
  tripped: boolean;
  recentCount: number;
  attemptCount: number;
  elapsedSec: number;
  limit: number;
}

const cardChargeTimestamps = new Map<number, number[]>();

function pruneWindow(cardId: number, nowMs: number): number[] {
  const existing = cardChargeTimestamps.get(cardId);
  if (!existing || existing.length === 0) {
    return [];
  }
  const cutoff = nowMs - VELOCITY_WINDOW_MS;
  const fresh = existing.filter((ts) => ts >= cutoff);
  if (fresh.length === 0) {
    cardChargeTimestamps.delete(cardId);
  } else if (fresh.length !== existing.length) {
    cardChargeTimestamps.set(cardId, fresh);
  }
  return fresh;
}

export function getRecentChargeCount(
  cardId: number,
  nowMs = Date.now(),
): number {
  return pruneWindow(cardId, nowMs).length;
}

export function checkVelocityBeforeCharge(
  cardId: number,
  maxChargesPerMinute = DEFAULT_VELOCITY_LIMIT_PER_MIN,
  nowMs = Date.now(),
): VelocityCheckResult {
  const limit =
    Number.isFinite(maxChargesPerMinute) && maxChargesPerMinute > 0
      ? Math.round(maxChargesPerMinute)
      : DEFAULT_VELOCITY_LIMIT_PER_MIN;
  const recent = pruneWindow(cardId, nowMs);
  const recentCount = recent.length;
  const attemptCount = recentCount + 1;

  if (recentCount >= limit) {
    const oldest = recent[0] ?? nowMs;
    const elapsedSec = Math.max(1, Math.round((nowMs - oldest) / 1000));
    return {
      tripped: true,
      recentCount,
      attemptCount,
      elapsedSec,
      limit,
    };
  }

  return {
    tripped: false,
    recentCount,
    attemptCount,
    elapsedSec: 0,
    limit,
  };
}

export function recordChargeAttempt(
  cardId: number,
  nowMs = Date.now(),
): { count: number; timestamp: number } {
  const recent = pruneWindow(cardId, nowMs);
  recent.push(nowMs);
  cardChargeTimestamps.set(cardId, recent);
  return { count: recent.length, timestamp: nowMs };
}

export function removeChargeAttempt(cardId: number, timestamp: number): void {
  const existing = cardChargeTimestamps.get(cardId);
  if (!existing || existing.length === 0) {
    return;
  }
  const idx = existing.lastIndexOf(timestamp);
  if (idx >= 0) {
    existing.splice(idx, 1);
    if (existing.length === 0) {
      cardChargeTimestamps.delete(cardId);
    } else {
      cardChargeTimestamps.set(cardId, existing);
    }
  }
}

export function clearCardVelocity(cardId: number): void {
  cardChargeTimestamps.delete(cardId);
}

export function sanitizeAgentIntent(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 160);
  return cleaned || undefined;
}

export function computeRiskMetadata(input: {
  errorCode?: number;
  amountXlm: number;
  perTxLimitXlm?: number;
  velocityTripped?: boolean;
  attemptCount?: number;
}): { riskTag: RiskTag; riskBadge: string } {
  if (input.velocityTripped) {
    const count = input.attemptCount ?? DEFAULT_VELOCITY_LIMIT_PER_MIN + 1;
    return {
      riskTag: "RUNAWAY_VELOCITY",
      riskBadge: `Runaway Loop (${count} tx / 60s)`,
    };
  }

  if (input.errorCode === 10) {
    if (
      input.perTxLimitXlm !== undefined &&
      Number.isFinite(input.perTxLimitXlm) &&
      input.perTxLimitXlm > 0
    ) {
      const ratio = input.amountXlm / input.perTxLimitXlm;
      const formatted =
        ratio >= 10 ? ratio.toFixed(0) : Math.max(1.1, ratio).toFixed(1);
      return {
        riskTag: "OVER_CAP",
        riskBadge: `Exceeds Cap ${formatted}x`,
      };
    }
    return {
      riskTag: "OVER_CAP",
      riskBadge: "Exceeds Per-Tx Cap",
    };
  }

  if (input.errorCode === 11) {
    return {
      riskTag: "DAILY_CAP",
      riskBadge: "Daily Cap Breach",
    };
  }

  if (input.errorCode === 9) {
    return {
      riskTag: "UNLISTED_MERCHANT",
      riskBadge: "Unlisted Merchant",
    };
  }

  return {
    riskTag: "POLICY_BLOCK",
    riskBadge: "Policy Violation",
  };
}
