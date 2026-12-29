import { useEffect, useState, type FormEvent } from "react";
import {
  AlertOctagon,
  ArrowRight,
  Bell,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Play,
  ShieldAlert,
  Snowflake,
  Unlock,
} from "lucide-react";
import {
  chargeCard,
  formatXlm,
  stellarExpertTxUrl,
  toggleCardFreeze,
} from "../api";
import type {
  ChargeResponse,
  VerificationTrace,
  WorkspaceStateResponse,
} from "../types";
import { VerificationDrawer } from "./VerificationDrawer";

interface LiveChargeTabProps {
  state: WorkspaceStateResponse;
  onStateChange: (next: WorkspaceStateResponse) => void;
  onNotify: (kind: "success" | "error", message: string) => void;
  onOpenApprovals?: () => void;
  onEscalationCreated?: () => void;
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
  ) {
    if (!selectedCard) {
      onNotify("error", "Issue a Spend Card first before testing a charge.");
      return;
    }

    setRunningScenario(scenarioKey);
    try {
      const res = await chargeCard(selectedCard.id, {
        vendorId,
        amountXlm,
        memo,
      });
      setLastResult(res);
      onStateChange(res.state);

      if (res.blocked) {
        if (res.escalationId) {
          onEscalationCreated?.();
        }
        onNotify(
          "error",
          `Blocked Fraud Alert: ${res.reason ?? "Rejected by Spend Card policy"}`,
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
      const res = await toggleCardFreeze(selectedCard.id, false);
      onStateChange(res.state);
      onNotify("success", `"${selectedCard.label}" unfrozen and active again.`);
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
                <span>Blocked Fraud Alert — Rejected On-Chain</span>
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
                  <strong>Clearcap Vault Smart Contract</strong>
                </div>
                <div className="payload-kv">
                  <span style={{ color: "#6E6A63" }}>Audit Log</span>
                  <strong>Recorded as Blocked Fraud</strong>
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
