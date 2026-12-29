import { useEffect, useState, type FormEvent } from "react";
import {
  AlertOctagon,
  ArrowRight,
  Bell,
  CheckCircle2,
  ExternalLink,
  Flame,
  Loader2,
  MessageSquareQuote,
  Play,
  ShieldAlert,
  Snowflake,
  Unlock,
  Zap,
} from "lucide-react";
import {
  chargeCard,
  formatXlm,
  shortAddress,
  stellarExpertTxUrl,
  toggleCardFreeze,
  unfreezeCard,
} from "../api";
import type {
  ChargeResponse,
  VerificationTrace,
  WorkspaceStateResponse,
} from "../types";
import type { ToastAction } from "./WalletBar";
import { VerificationDrawer } from "./VerificationDrawer";

interface LiveChargeTabProps {
  state: WorkspaceStateResponse;
  onStateChange: (next: WorkspaceStateResponse) => void;
  onNotify: (
    kind: "success" | "error",
    message: string,
    action?: ToastAction,
  ) => void;
  onOpenApprovals?: () => void;
  onEscalationCreated?: () => void;
}

const INTENT_PRESETS = [
  "Pull Q4 SEC filings",
  "Buy high-res satellite tile",
  "Retry failed inference batch",
] as const;

type LoopStepStatus = "queued" | "running" | "settled" | "tripped" | "blocked";

interface LoopStepState {
  step: number;
  amountXlm: number;
  status: LoopStepStatus;
  txHash?: string;
  label: string;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function LiveChargeTab({
  state,
  onStateChange,
  onNotify,
  onOpenApprovals,
  onEscalationCreated,
}: LiveChargeTabProps) {
  const [selectedCardId, setSelectedCardId] = useState<number>(
    state.cards[0]?.id ?? 0,
  );
  const [runningScenario, setRunningScenario] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ChargeResponse | null>(null);
  const [agentIntent, setAgentIntent] = useState<string>("");
  const [loopSteps, setLoopSteps] = useState<LoopStepState[]>([]);

  // Custom charge form
  const [customVendorId, setCustomVendorId] = useState<string>("cloudcompute");
  const [customAmount, setCustomAmount] = useState<string>("0.50");
  const [customMemo, setCustomMemo] = useState<string>(
    "GPU batch inference request",
  );

  useEffect(() => {
    if (
      state.cards.length > 0 &&
      !state.cards.some((c) => c.id === selectedCardId)
    ) {
      setSelectedCardId(state.cards[0].id);
    }
  }, [state.cards, selectedCardId]);

  const selectedCard = state.cards.find((c) => c.id === selectedCardId) ?? null;

  async function runCharge(
    scenarioKey: string,
    vendorId: string,
    amountXlm: number,
    memo: string,
    intentOverride?: string,
  ) {
    if (!selectedCard) {
      onNotify("error", "Issue a Spend Card first before testing a charge.");
      return;
    }

    setRunningScenario(scenarioKey);
    const trimmedIntent = (intentOverride ?? agentIntent).trim();
    try {
      const res = await chargeCard(selectedCard.id, {
        vendorId,
        amountXlm,
        memo,
        ...(trimmedIntent ? { agentIntent: trimmedIntent } : {}),
      });
      setLastResult(res);
      onStateChange(res.state);

      if (res.blocked) {
        if (res.escalationId || res.velocityTripped) {
          onEscalationCreated?.();
        }
        const freezeAction = res.freezeTxHash
          ? {
              label: "View Freeze TX on Stellar Expert",
              url: stellarExpertTxUrl(res.freezeTxHash),
            }
          : undefined;
        onNotify(
          "error",
          res.velocityTripped
            ? `Velocity Guard Auto-Froze Card: ${res.reason ?? "Runaway loop detected"}`
            : `Blocked Fraud Alert: ${res.reason ?? "Rejected by Spend Card policy"}`,
          freezeAction,
        );
      } else {
        onNotify(
          "success",
          `Approved & Settled ${formatXlm(amountXlm)} — vendor output unlocked.`,
        );
      }
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Charge request failed.",
      );
    } finally {
      setRunningScenario(null);
    }
  }

  async function runRunawayLoopSimulation() {
    if (!selectedCard) {
      onNotify("error", "Issue a Spend Card first.");
      return;
    }
    if (selectedCard.frozen) {
      onNotify(
        "error",
        "Selected card is frozen. Unfreeze it first to simulate a runaway agent loop.",
      );
      return;
    }

    const totalCharges = (selectedCard.velocityLimitPerMin ?? 3) + 1;
    const safeMicro = Math.max(
      0.05,
      Math.min(
        0.2,
        Math.floor(
          Math.min(selectedCard.perTxLimitXlm * 0.4, remainingDaily / totalCharges) *
            20,
        ) / 20,
      ),
    );
    const amountPerCall = Number.isFinite(safeMicro) && safeMicro >= 0.05 ? safeMicro : 0.1;
    const loopIntent = agentIntent.trim() || "Retry failed inference batch";

    const initialSteps: LoopStepState[] = Array.from(
      { length: totalCharges },
      (_, i) => ({
        step: i + 1,
        amountXlm: amountPerCall,
        status: "queued",
        label: `Charge #${i + 1}`,
      }),
    );

    setLoopSteps(initialSteps);
    setRunningScenario("runaway");

    try {
      for (let idx = 0; idx < totalCharges; idx++) {
        setLoopSteps((prev) =>
          prev.map((s, i) =>
            i === idx ? { ...s, status: "running", label: `Firing #${i + 1}...` } : s,
          ),
        );

        const res = await chargeCard(selectedCard.id, {
          vendorId: "cloudcompute",
          amountXlm: amountPerCall,
          memo: `Runaway agent retry #${idx + 1}`,
          agentIntent: loopIntent,
        });

        setLastResult(res);
        onStateChange(res.state);

        if (res.velocityTripped || res.autoFrozen) {
          setLoopSteps((prev) =>
            prev.map((s, i) =>
              i === idx
                ? {
                    ...s,
                    status: "tripped",
                    txHash: res.freezeTxHash ?? res.txHash,
                    label: "Auto-Frozen On-Chain",
                  }
                : s,
            ),
          );
          onEscalationCreated?.();
          const freezeHash = res.freezeTxHash ?? res.txHash;
          onNotify(
            "error",
            `Runaway Loop Auto-Frozen On-Chain: ${res.reason ?? "Velocity breaker tripped"}`,
            freezeHash
              ? {
                  label: "View Freeze TX on Stellar Expert",
                  url: stellarExpertTxUrl(freezeHash),
                }
              : undefined,
          );
          return;
        }

        if (res.blocked) {
          setLoopSteps((prev) =>
            prev.map((s, i) =>
              i === idx
                ? { ...s, status: "blocked", label: res.errorName ?? "Blocked" }
                : s,
            ),
          );
          if (res.escalationId) {
            onEscalationCreated?.();
          }
          onNotify(
            "error",
            `Loop stopped on Charge #${idx + 1}: ${res.reason ?? "Blocked by policy"}`,
          );
          return;
        }

        setLoopSteps((prev) =>
          prev.map((s, i) =>
            i === idx
              ? {
                  ...s,
                  status: "settled",
                  txHash: res.txHash,
                  label: `Settled ${formatXlm(amountPerCall)}`,
                }
              : s,
          ),
        );

        if (idx < totalCharges - 1) {
          await waitMs(350);
        }
      }
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Runaway loop simulation failed.",
      );
    } finally {
      setRunningScenario(null);
    }
  }

  async function runKillSwitchTest() {
    if (!selectedCard) return;
    setRunningScenario("killswitch");
    try {
      if (!selectedCard.frozen) {
        const freezeRes = await toggleCardFreeze(selectedCard.id, true);
        onStateChange(freezeRes.state);
      }
      const res = await chargeCard(selectedCard.id, {
        vendorId: "cloudcompute",
        amountXlm: 0.25,
        memo: "Kill-switch compliance test charge",
      });
      setLastResult(res);
      onStateChange(res.state);
      if (res.blocked) {
        onNotify("error", `Blocked On-Chain: ${res.reason}`);
      }
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Kill switch test failed.",
      );
    } finally {
      setRunningScenario(null);
    }
  }

  async function handleQuickUnfreeze() {
    if (!selectedCard) return;
    setRunningScenario("unfreeze");
    try {
      const res = await unfreezeCard(selectedCard.id);
      onStateChange(res.state);
      setLoopSteps([]);
      onEscalationCreated?.();
      onNotify(
        "success",
        `"${selectedCard.label}" unfrozen on-chain and velocity window reset.`,
        res.txHash
          ? {
              label: "View Unfreeze TX on Stellar Expert",
              url: stellarExpertTxUrl(res.txHash),
            }
          : undefined,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Failed to unfreeze card.",
      );
    } finally {
      setRunningScenario(null);
    }
  }

  function handleCustomSubmit(e: FormEvent) {
    e.preventDefault();
    const amt = Number.parseFloat(customAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      onNotify("error", "Enter a positive XLM charge amount.");
      return;
    }
    void runCharge("custom", customVendorId, amt, customMemo || "Vendor charge");
  }

  const remainingDaily = selectedCard
    ? Math.max(0, selectedCard.dailyLimitXlm - selectedCard.spentTodayXlm)
    : 0;

  const activeTrace: VerificationTrace | null = lastResult
    ? lastResult.verificationTrace ?? {
        challengeStatus: 402,
        payTo: lastResult.x402Challenge?.payTo ?? "",
        amountXlm: lastResult.x402Challenge?.amountXlm ?? 0,
        contractId: state.contractId,
        policyResult: lastResult.blocked ? "BLOCKED" : "APPROVED",
        errorCode: lastResult.errorCode,
        errorName: lastResult.errorName,
        reason: lastResult.reason,
        txHash: lastResult.txHash,
        receiptId: lastResult.receiptId,
        explorerUrl: lastResult.txHash
          ? stellarExpertTxUrl(lastResult.txHash)
          : undefined,
      }
    : null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Live Charge &amp; Fraud Test</h1>
          <p className="page-subtitle">
            Execute real vendor paywall requests settled on Stellar. Policy
            violations are blocked on-chain before funds leave treasury.
          </p>
        </div>
      </div>

      {/* Active Spend Card Selector */}
      <div
        className="card card-padded"
        style={{
          marginBottom: 20,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <label
            htmlFor="charge-card-select"
            style={{ fontSize: 13.5, fontWeight: 600 }}
          >
            Active Spend Card
          </label>
          <select
            id="charge-card-select"
            className="select"
            value={selectedCardId}
            onChange={(e) => setSelectedCardId(Number(e.target.value))}
          >
            {state.cards.map((card) => (
              <option key={card.id} value={card.id}>
                #{card.id} — {card.label} ({card.frozen ? "Frozen" : "Active"})
              </option>
            ))}
          </select>
        </div>

        {selectedCard && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              flexWrap: "wrap",
              fontSize: 13,
            }}
          >
            <span className="tabular">
              <strong style={{ color: "#6E6A63" }}>Per-Tx Cap:</strong>{" "}
              {formatXlm(selectedCard.perTxLimitXlm)}
            </span>
            <span className="tabular">
              <strong style={{ color: "#6E6A63" }}>Remaining Today:</strong>{" "}
              {formatXlm(remainingDaily)}
            </span>
            <span
              className={`badge ${
                selectedCard.frozen ? "badge-crimson" : "badge-forest"
              }`}
            >
              {selectedCard.frozen ? "Frozen" : "Active"}
            </span>
            {selectedCard.frozen && (
              <button
                type="button"
                className="btn btn-forest btn-sm"
                disabled={runningScenario !== null}
                onClick={handleQuickUnfreeze}
              >
                {runningScenario === "unfreeze" ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <Unlock size={13} />
                )}
                <span>Unfreeze</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Agent Intent Input + Quick-Fill Presets (Upgrade 4) */}
      <div className="card intent-bar">
        <div className="intent-bar-top">
          <label
            htmlFor="agent-intent-input"
            className="field-label"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <MessageSquareQuote size={14} color="#C85228" />
            <span>Agent Intent (Optional)</span>
          </label>
          <span style={{ fontSize: 12, color: "#989289" }}>
            Attached to Telegram alerts, Guard escalations &amp; audit receipts
          </span>
        </div>

        <input
          id="agent-intent-input"
          type="text"
          className="input"
          style={{ width: "100%" }}
          maxLength={160}
          value={agentIntent}
          onChange={(e) => setAgentIntent(e.target.value)}
          placeholder='e.g., "Pulling Q4 SEC filings for board report"'
          disabled={runningScenario !== null}
        />

        <div className="intent-chips">
          {INTENT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`intent-chip ${agentIntent === preset ? "active" : ""}`}
              disabled={runningScenario !== null}
              onClick={() => setAgentIntent(preset)}
            >
              {preset}
            </button>
          ))}
          {agentIntent && (
            <button
              type="button"
              className="intent-chip"
              disabled={runningScenario !== null}
              onClick={() => setAgentIntent("")}
              style={{ color: "#989289" }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="two-col">
        <div>
          <div className="section-heading">
            <span>1-Click Live Verification Scenarios</span>
          </div>

          <div className="scenario-grid">
            {/* Scenario 1: Valid Vendor Charge */}
            <div className="card scenario-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span className="badge badge-forest">Valid Charge</span>
                <span className="tabular" style={{ fontSize: 13, fontWeight: 700 }}>
                  0.50 XLM
                </span>
              </div>
              <div className="scenario-title">Valid Vendor Charge</div>
              <div className="scenario-desc">
                Pays approved vendor <strong>CloudCompute API</strong> via live
                HTTP 402 paywall and unlocks GPU inference output.
              </div>
              <button
                type="button"
                className="btn btn-forest btn-sm"
                disabled={!selectedCard || runningScenario !== null}
                onClick={() =>
                  runCharge(
                    "valid",
                    "cloudcompute",
                    0.5,
                    "CloudCompute GPU inference batch",
                  )
                }
              >
                {runningScenario === "valid" ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Settling on Stellar...</span>
                  </>
                ) : (
                  <>
                    <Play size={13} />
                    <span>Run Valid Charge</span>
                  </>
                )}
              </button>
            </div>

            {/* Scenario 2: Over-Limit Fraud */}
            <div className="card scenario-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span className="badge badge-crimson">Policy Test</span>
                <span className="tabular" style={{ fontSize: 13, fontWeight: 700 }}>
                  2.50 XLM
                </span>
              </div>
              <div className="scenario-title">Trigger Over-Limit Fraud</div>
              <div className="scenario-desc">
                Attempts a <strong>2.50 XLM</strong> charge to CloudCompute API,
                exceeding the card&apos;s per-transaction limit.
              </div>
              <button
                type="button"
                className="btn btn-crimson-outline btn-sm"
                disabled={!selectedCard || runningScenario !== null}
                onClick={() =>
                  runCharge(
                    "overlimit",
                    "cloudcompute",
                    2.5,
                    "Oversized unauthorized compute spike",
                  )
                }
              >
                {runningScenario === "overlimit" ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Testing On-Chain Rule...</span>
                  </>
                ) : (
                  <>
                    <ShieldAlert size={14} />
                    <span>Attempt 2.50 XLM Charge</span>
                  </>
                )}
              </button>
            </div>

            {/* Scenario 3: Unapproved Vendor */}
            <div className="card scenario-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span className="badge badge-crimson">Allowlist Test</span>
                <span className="tabular" style={{ fontSize: 13, fontWeight: 700 }}>
                  0.40 XLM
                </span>
              </div>
              <div className="scenario-title">Trigger Unapproved Vendor</div>
              <div className="scenario-desc">
                Attempts to pay <strong>Unverified Data Broker</strong>, which
                is excluded from the card&apos;s Approved Vendors list.
              </div>
              <button
                type="button"
                className="btn btn-crimson-outline btn-sm"
                disabled={!selectedCard || runningScenario !== null}
                onClick={() =>
                  runCharge(
                    "unapproved",
                    "roguevendor",
                    0.4,
                    "Unverified data broker scrape request",
                  )
                }
              >
                {runningScenario === "unapproved" ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Testing Allowlist...</span>
                  </>
                ) : (
                  <>
                    <AlertOctagon size={14} />
                    <span>Attempt Unapproved Vendor</span>
                  </>
                )}
              </button>
            </div>

            {/* Scenario 4: Kill Switch */}
            <div className="card scenario-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span className="badge badge-crimson">Kill Switch</span>
                <span className="tabular" style={{ fontSize: 13, fontWeight: 700 }}>
                  0.25 XLM
                </span>
              </div>
              <div className="scenario-title">Test Kill Switch</div>
              <div className="scenario-desc">
                Freezes the selected card on-chain and immediately attempts a
                small <strong>0.25 XLM</strong> charge to prove instant
                enforcement.
              </div>
              <button
                type="button"
                className="btn btn-crimson-outline btn-sm"
                disabled={!selectedCard || runningScenario !== null}
                onClick={runKillSwitchTest}
              >
                {runningScenario === "killswitch" ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Freezing &amp; Testing...</span>
                  </>
                ) : (
                  <>
                    <Snowflake size={14} />
                    <span>
                      {selectedCard?.frozen
                        ? "Attempt 0.25 XLM While Frozen"
                        : "Freeze Card & Attempt Charge"}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Autonomous Velocity Circuit Breaker Simulator (Upgrade 1) */}
          <div className="card velocity-sim-card">
            <div className="velocity-sim-head">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="badge badge-terracotta">
                    <Zap size={11} />
                    <span>Autonomous Circuit Breaker</span>
                  </span>
                  <span className="badge badge-neutral tabular">
                    Max {selectedCard?.velocityLimitPerMin ?? 3} tx / 60s
                  </span>
                </div>
                <div className="scenario-title" style={{ marginTop: 8 }}>
                  Simulate Runaway Agent Loop
                </div>
                <div className="scenario-desc" style={{ marginTop: 3 }}>
                  Fires 4 rapid under-cap micro-charges spaced 350ms apart.
                  Charges 1–3 settle normally; Charge 4 trips the Velocity Guard
                  and auto-freezes the Spend Card on Soroban Testnet with zero
                  human delay.
                </div>
              </div>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={
                  !selectedCard ||
                  selectedCard.frozen ||
                  runningScenario !== null
                }
                onClick={() => void runRunawayLoopSimulation()}
              >
                {runningScenario === "runaway" ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Running Loop...</span>
                  </>
                ) : (
                  <>
                    <Zap size={13} />
                    <span>Simulate Runaway Agent Loop</span>
                  </>
                )}
              </button>
            </div>

            {loopSteps.length > 0 && (
              <div className="loop-progress-strip">
                {loopSteps.map((s) => (
                  <div
                    key={s.step}
                    className={`loop-step status-${s.status}`}
                  >
                    <div className="loop-step-top">
                      <span className="tabular" style={{ fontWeight: 700 }}>
                        #{s.step}
                      </span>
                      {s.status === "running" && (
                        <Loader2 size={12} className="spin" />
                      )}
                      {s.status === "settled" && (
                        <CheckCircle2 size={12} color="#2E6F40" />
                      )}
                      {(s.status === "tripped" || s.status === "blocked") && (
                        <ShieldAlert size={12} color="#B42318" />
                      )}
                    </div>
                    <div className="loop-step-label">{s.label}</div>
                    {s.txHash && (
                      <a
                        href={stellarExpertTxUrl(s.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="expert-link"
                        style={{ fontSize: 11, marginTop: 2 }}
                      >
                        <span className="mono">{shortAddress(s.txHash)}</span>
                        <ExternalLink size={10} />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Custom Charge Form */}
          <div className="card card-padded">
            <div
              style={{
                fontSize: 14.5,
                fontWeight: 600,
                marginBottom: 14,
              }}
            >
              Custom Vendor Charge
            </div>
            <form onSubmit={handleCustomSubmit}>
              <div className="field-row">
                <div className="field-group">
                  <label className="field-label" htmlFor="custom-vendor">
                    Vendor
                  </label>
                  <select
                    id="custom-vendor"
                    className="select"
                    value={customVendorId}
                    onChange={(e) => {
                      setCustomVendorId(e.target.value);
                      const v = state.vendors.find(
                        (item) => item.id === e.target.value,
                      );
                      if (v) setCustomAmount(v.defaultPriceXlm.toFixed(2));
                    }}
                  >
                    {state.vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.category})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="custom-amount">
                    Amount (XLM)
                  </label>
                  <input
                    id="custom-amount"
                    type="number"
                    min="0.01"
                    step="0.05"
                    className="input tabular"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="custom-memo">
                  Audit Receipt Memo
                </label>
                <input
                  id="custom-memo"
                  type="text"
                  className="input"
                  value={customMemo}
                  onChange={(e) => setCustomMemo(e.target.value)}
                  placeholder="Describe business purpose for audit log"
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={!selectedCard || runningScenario !== null}
              >
                {runningScenario === "custom" ? (
                  <>
                    <Loader2 size={15} className="spin" />
                    <span>Processing Live Charge...</span>
                  </>
                ) : (
                  <span>Execute Live Vendor Charge</span>
                )}
              </button>
            </form>
          </div>
        </div>

        {/* Live Result Panel */}
        <div className="card result-panel">
          <div className="section-heading" style={{ marginBottom: 12 }}>
            <span>Live Settlement &amp; Policy Decision</span>
          </div>

          {!lastResult ? (
            <div className="empty-state" style={{ padding: "36px 12px" }}>
              Run any scenario on the left to observe live HTTP 402 vendor
              billing and real-time Stellar Spend Card policy enforcement.
            </div>
          ) : lastResult.blocked ? (
            <div className="result-banner blocked">
              <div className="result-banner-title">
                <ShieldAlert size={20} />
                <span>
                  {lastResult.velocityTripped || lastResult.autoFrozen
                    ? "Runaway Loop Auto-Frozen On-Chain"
                    : "Blocked Fraud Alert — Rejected On-Chain"}
                </span>
              </div>

              <p
                style={{
                  margin: "10px 0 12px",
                  fontSize: 14,
                  fontWeight: 600,
                  color: "#1A1918",
                }}
              >
                {lastResult.reason}
              </p>

              <div
                style={{
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                  marginBottom: 12,
                }}
              >
                {lastResult.riskBadge && (
                  <span
                    className={`badge ${
                      lastResult.riskTag === "RUNAWAY_VELOCITY"
                        ? "badge-crimson"
                        : "badge-terracotta"
                    }`}
                  >
                    <Flame size={11} />
                    <span>{lastResult.riskBadge}</span>
                  </span>
                )}
                {lastResult.errorName && (
                  <span className="badge badge-crimson mono">
                    {lastResult.errorName}
                    {lastResult.errorCode !== undefined
                      ? ` (#${lastResult.errorCode})`
                      : ""}
                  </span>
                )}
                <span className="badge badge-neutral">
                  0.00 XLM Left Treasury
                </span>
              </div>

              {lastResult.agentIntent && (
                <div className="escalation-intent-quote" style={{ marginBottom: 12 }}>
                  <MessageSquareQuote
                    size={13}
                    color="#C85228"
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                  <span>&ldquo;{lastResult.agentIntent}&rdquo;</span>
                </div>
              )}

              <div className="payload-box">
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Vendor Requested</span>
                  <strong className="tabular">
                    {lastResult.x402Challenge?.vendorName ?? "Vendor"} ·{" "}
                    {formatXlm(lastResult.x402Challenge?.amountXlm ?? 0)}
                  </strong>
                </div>
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Enforcement Layer</span>
                  <strong>
                    {lastResult.velocityTripped
                      ? "Velocity Guard + Soroban Kill Switch"
                      : "Clearcap Vault Smart Contract"}
                  </strong>
                </div>
                {(lastResult.freezeTxHash ||
                  (lastResult.autoFrozen && lastResult.txHash)) && (
                  <div className="payload-kv">
                    <span style={{ color: "#6E6A63" }}>On-Chain Freeze TX</span>
                    <a
                      href={stellarExpertTxUrl(
                        (lastResult.freezeTxHash ?? lastResult.txHash) as string,
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="expert-link"
                    >
                      <span className="mono">
                        {shortAddress(
                          (lastResult.freezeTxHash ?? lastResult.txHash) as string,
                        )}
                      </span>
                      <span>Stellar Expert</span>
                      <ExternalLink size={12} />
                    </a>
                  </div>
                )}
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Audit Log</span>
                  <strong>
                    {lastResult.velocityTripped
                      ? "Auto-Frozen (RUNAWAY_VELOCITY)"
                      : "Recorded as Blocked Fraud"}
                  </strong>
                </div>
              </div>

              {lastResult.escalationId && (
                <div className="escalation-callout">
                  <div className="escalation-callout-copy">
                    <Bell size={15} color="#C85228" style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>
                      <strong>Escalation sent to ClearCap Guard</strong> —
                      Approve 1-time override or freeze vault in Telegram or
                      Approvals Drawer
                    </span>
                  </div>
                  {onOpenApprovals && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={onOpenApprovals}
                    >
                      <span>Open Approvals Drawer</span>
                      <ArrowRight size={13} />
                    </button>
                  )}
                </div>
              )}

              {activeTrace && <VerificationDrawer trace={activeTrace} />}

              {selectedCard?.frozen && (
                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={runningScenario !== null}
                    onClick={handleQuickUnfreeze}
                  >
                    <Unlock size={13} />
                    <span>Unfreeze Card to Continue Testing</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="result-banner settled">
              <div className="result-banner-title">
                <CheckCircle2 size={20} />
                <span>Approved &amp; Settled On-Chain</span>
              </div>

              <div className="x402-flow-strip">
                <span className="badge badge-neutral">1. HTTP 402 Invoice</span>
                <ArrowRight size={12} />
                <span className="badge badge-forest">2. Policy Passed &amp; Paid</span>
                <ArrowRight size={12} />
                <span className="badge badge-forest">3. HTTP 200 Unlocked</span>
              </div>

              <div className="payload-box">
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Vendor</span>
                  <strong>
                    {lastResult.x402Challenge?.vendorName ?? "Approved Vendor"}
                  </strong>
                </div>
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Amount Settled</span>
                  <strong className="tabular">
                    {formatXlm(lastResult.x402Challenge?.amountXlm ?? 0)}
                  </strong>
                </div>
                {lastResult.receiptId !== undefined && (
                  <div className="payload-kv">
                    <span style={{ color: "#6E6A63" }}>On-Chain Receipt</span>
                    <strong className="mono">Receipt #{lastResult.receiptId}</strong>
                  </div>
                )}
                {lastResult.txHash && (
                  <div className="payload-kv">
                    <span style={{ color: "#6E6A63" }}>Settlement Proof</span>
                    <a
                      href={stellarExpertTxUrl(lastResult.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="expert-link"
                    >
                      <span>View on Stellar Expert</span>
                      <ExternalLink size={12} />
                    </a>
                  </div>
                )}
              </div>

              {lastResult.vendorPayload && (
                <div className="payload-box" style={{ marginTop: 12 }}>
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.04em",
                      color: "#2E6F40",
                      marginBottom: 8,
                    }}
                  >
                    Unlocked Vendor Output
                  </div>
                  {typeof lastResult.vendorPayload.service === "string" && (
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        marginBottom: 6,
                      }}
                    >
                      {lastResult.vendorPayload.service}
                    </div>
                  )}
                  {typeof lastResult.vendorPayload.summary === "string" && (
                    <p
                      style={{
                        margin: "0 0 8px",
                        fontSize: 13,
                        color: "#1A1918",
                      }}
                    >
                      {lastResult.vendorPayload.summary}
                    </p>
                  )}
                  {Array.isArray(lastResult.vendorPayload.quotes) && (
                    <div style={{ marginTop: 8 }}>
                      {(
                        lastResult.vendorPayload.quotes as Array<{
                          pair: string;
                          bid: string;
                          ask: string;
                          change24h: string;
                        }>
                      ).map((q) => (
                        <div key={q.pair} className="payload-kv tabular">
                          <strong>{q.pair}</strong>
                          <span>
                            Bid {q.bid} / Ask {q.ask} ({q.change24h})
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {typeof lastResult.vendorPayload.tokensProcessed ===
                    "number" && (
                    <div className="payload-kv tabular">
                      <span style={{ color: "#6E6A63" }}>Compute Metrics</span>
                      <span>
                        {lastResult.vendorPayload.tokensProcessed.toLocaleString()}{" "}
                        tokens · {String(lastResult.vendorPayload.latencyMs)} ms
                      </span>
                    </div>
                  )}
                </div>
              )}

              {lastResult.escalationId && (
                <div className="escalation-callout">
                  <div className="escalation-callout-copy">
                    <Bell size={15} color="#C85228" style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>
                      <strong>Escalation sent to ClearCap Guard</strong> —
                      Approve 1-time override or freeze vault in Telegram or
                      Approvals Drawer
                    </span>
                  </div>
                  {onOpenApprovals && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={onOpenApprovals}
                    >
                      <span>Open Approvals Drawer</span>
                      <ArrowRight size={13} />
                    </button>
                  )}
                </div>
              )}

              {activeTrace && <VerificationDrawer trace={activeTrace} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
