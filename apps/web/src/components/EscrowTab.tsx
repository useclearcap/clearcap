import { useEffect, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  Loader2,
  Lock,
  RotateCcw,
  UserCheck,
} from "lucide-react";
import {
  approveEscrow,
  createEscrow,
  deliverEscrow,
  disputeEscrow,
  formatDateTime,
  formatXlm,
  shortAddress,
  stellarExpertTxUrl,
} from "../api";
import type { EscrowStatus, WorkspaceStateResponse } from "../types";

interface EscrowTabProps {
  state: WorkspaceStateResponse;
  onStateChange: (next: WorkspaceStateResponse) => void;
  onNotify: (kind: "success" | "error", message: string) => void;
}

function escrowBadgeClass(status: EscrowStatus): string {
  if (status === "Released") return "badge-forest";
  if (status === "Refunded" || status === "Disputed") return "badge-crimson";
  return "badge-amber";
}

function escrowStatusLabel(status: EscrowStatus): string {
  if (status === "Refunded") return "Clawed Back";
  return status;
}

export function EscrowTab({
  state,
  onStateChange,
  onNotify,
}: EscrowTabProps) {
  const [cardId, setCardId] = useState<number>(state.cards[0]?.id ?? 0);
  const [taskDesc, setTaskDesc] = useState(
    "Compile Q4 SaaS vendor pricing benchmark & contract renewal risk memo",
  );
  const [amountXlm, setAmountXlm] = useState("0.75");
  const [creating, setCreating] = useState(false);
  const [busyEscrow, setBusyEscrow] = useState<string | null>(null);

  useEffect(() => {
    if (
      state.cards.length > 0 &&
      !state.cards.some((c) => c.id === cardId)
    ) {
      setCardId(state.cards[0].id);
    }
  }, [state.cards, cardId]);

  async function handleCreateEscrow(e: FormEvent) {
    e.preventDefault();
    const amt = Number.parseFloat(amountXlm);
    if (!cardId) {
      onNotify("error", "Please select a Spend Card.");
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      onNotify("error", "Enter a positive escrow amount in XLM.");
      return;
    }
    if (!taskDesc.trim()) {
      onNotify("error", "Enter a task description for the sub-agent.");
      return;
    }

    setCreating(true);
    try {
      const res = await createEscrow({
        cardId,
        amountXlm: amt,
        taskDesc: taskDesc.trim(),
      });
      onStateChange(res.state);

      if (res.blocked) {
        onNotify(
          "error",
          `Blocked Fraud Alert: ${res.reason ?? "Escrow rejected by card policy"}`,
        );
      } else {
        onNotify(
          "success",
          `Locked ${formatXlm(amt)} in escrow for ${state.worker.name}.`,
        );
      }
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Failed to create task escrow.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleDeliver(escrowId: number) {
    setBusyEscrow(`deliver:${escrowId}`);
    try {
      const res = await deliverEscrow(escrowId);
      onStateChange(res.state);
      onNotify(
        "success",
        `${state.worker.name} submitted deliverable for Escrow #${escrowId}.`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Deliverable submission failed.",
      );
    } finally {
      setBusyEscrow(null);
    }
  }

  async function handleApprove(escrowId: number) {
    setBusyEscrow(`approve:${escrowId}`);
    try {
      const res = await approveEscrow(escrowId);
      onStateChange(res.state);
      onNotify(
        "success",
        `Escrow #${escrowId} approved & paid! Audit Receipt #${res.receiptId} recorded on-chain.`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Escrow approval failed.",
      );
    } finally {
      setBusyEscrow(null);
    }
  }

  async function handleDispute(escrowId: number) {
    setBusyEscrow(`dispute:${escrowId}`);
    try {
      const res = await disputeEscrow(escrowId);
      onStateChange(res.state);
      onNotify(
        "success",
        `Escrow #${escrowId} disputed — funds clawed back directly into Treasury Balance.`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Dispute clawback failed.",
      );
    } finally {
      setBusyEscrow(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Hired Agent Escrow</h1>
          <p className="page-subtitle">
            Delegate paid tasks to external AI agents with milestone protection.
            Approve to pay upon delivery, or dispute to claw funds straight back
            to treasury.
          </p>
        </div>
      </div>

      <div className="two-col">
        {/* Hire Sub-Agent Form */}
        <div className="card card-padded">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 16,
            }}
          >
            <div style={{ fontSize: 15.5, fontWeight: 700 }}>
              Hire Sub-Agent with Escrow
            </div>
            <span className="badge badge-neutral">Dispute Protected</span>
          </div>

          <div
            style={{
              padding: "12px 14px",
              borderRadius: 10,
              background: "#FAF9F6",
              border: "1px solid #E7E3DC",
              marginBottom: 16,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <UserCheck size={18} color="#C85228" />
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {state.worker.name}
                </div>
                <div style={{ fontSize: 12, color: "#6E6A63" }}>
                  {state.worker.role}
                </div>
              </div>
            </div>
            <span className="mono" style={{ fontSize: 11.5, color: "#989289" }}>
              {shortAddress(state.worker.publicKey)}
            </span>
          </div>

          <form onSubmit={handleCreateEscrow}>
            <div className="field-group">
              <label className="field-label" htmlFor="escrow-card">
                Funding Spend Card
              </label>
              <select
                id="escrow-card"
                className="select"
                value={cardId}
                onChange={(e) => setCardId(Number(e.target.value))}
              >
                {state.cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.id} — {c.label} (Per-Tx Cap {formatXlm(c.perTxLimitXlm)})
                  </option>
                ))}
              </select>
              <div className="field-hint">
                Escrow funding enforces the selected card&apos;s per-tx limit,
                daily cap, and kill-switch status.
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="escrow-amount">
                Escrow Payout Amount (XLM)
              </label>
              <input
                id="escrow-amount"
                type="number"
                min="0.05"
                step="0.05"
                className="input tabular"
                value={amountXlm}
                onChange={(e) => setAmountXlm(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="escrow-task">
                Task Scope &amp; Deliverable Requirements
              </label>
              <textarea
                id="escrow-task"
                className="textarea"
                rows={3}
                value={taskDesc}
                onChange={(e) => setTaskDesc(e.target.value)}
                required
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={creating || state.cards.length === 0}
              style={{ width: "100%" }}
            >
              {creating ? (
                <>
                  <Loader2 size={15} className="spin" />
                  <span>Locking Funds On-Chain...</span>
                </>
              ) : (
                <>
                  <Lock size={15} />
                  <span>Lock Funds in Escrow</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Live Escrows List */}
        <div>
          <div className="section-heading">
            <span>Active &amp; Completed Escrows ({state.escrows.length})</span>
            <span
              className="tabular"
              style={{ fontSize: 13, color: "#6E6A63", fontWeight: 500 }}
            >
              Currently Locked: {formatXlm(state.kpis.lockedEscrowXlm)}
            </span>
          </div>

          {state.escrows.length === 0 ? (
            <div className="card empty-state">
              No sub-agent escrows yet. Lock funds on the left to hire{" "}
              <strong>{state.worker.name}</strong> with dispute protection.
            </div>
          ) : (
            <div className="escrow-list">
              {state.escrows.map((escrow) => {
                const isFunded = escrow.status === "Funded";
                const isSubmitted = escrow.status === "Submitted";
                const isReleased = escrow.status === "Released";
                const isRefunded = escrow.status === "Refunded";
                const isRowBusy =
                  busyEscrow !== null &&
                  busyEscrow.endsWith(`:${escrow.id}`);

                return (
                  <div key={escrow.id} className="card escrow-card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: 12,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 700 }}>
                          Escrow #{escrow.id} · {escrow.workerName}
                        </div>
                        <div
                          style={{
                            fontSize: 12.5,
                            color: "#6E6A63",
                            marginTop: 2,
                          }}
                        >
                          Funded by {escrow.cardLabel} ·{" "}
                          {formatDateTime(escrow.createdAt)}
                        </div>
                      </div>

                      <div style={{ textAlign: "right" }}>
                        <div
                          className="tabular"
                          style={{ fontSize: 16, fontWeight: 700 }}
                        >
                          {formatXlm(escrow.amountXlm)}
                        </div>
                        <span
                          className={`badge ${escrowBadgeClass(escrow.status)}`}
                          style={{ marginTop: 4 }}
                        >
                          {escrowStatusLabel(escrow.status)}
                        </span>
                      </div>
                    </div>

                    <p
                      style={{
                        margin: "12px 0 0",
                        fontSize: 13.5,
                        color: "#1A1918",
                      }}
                    >
                      {escrow.taskDesc}
                    </p>

                    <div className="escrow-steps">
                      <span
                        className={`escrow-step ${
                          isFunded ? "current" : "done"
                        }`}
                      >
                        1. Funded
                      </span>
                      <span
                        className={`escrow-step ${
                          isSubmitted
                            ? "current"
                            : isReleased
                              ? "done"
                              : ""
                        }`}
                      >
                        2. Submitted
                      </span>
                      <span
                        className={`escrow-step ${
                          isReleased
                            ? "done"
                            : isRefunded
                              ? "refunded"
                              : ""
                        }`}
                      >
                        {isRefunded ? "3. Clawed Back" : "3. Released"}
                      </span>
                    </div>

                    {escrow.deliverable && (
                      <div className="deliverable-box">
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            textTransform: "uppercase",
                            letterSpacing: "0.04em",
                            color: "#6E6A63",
                            marginBottom: 4,
                          }}
                        >
                          Submitted Deliverable
                        </div>
                        <div>{escrow.deliverable}</div>
                      </div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                        marginTop: 14,
                        paddingTop: 12,
                        borderTop: "1px solid #E7E3DC",
                      }}
                    >
                      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                        <a
                          href={stellarExpertTxUrl(escrow.fundedTxHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="expert-link"
                        >
                          <span>Funded Tx</span>
                          <ExternalLink size={12} />
                        </a>
                        {escrow.settledTxHash && (
                          <a
                            href={stellarExpertTxUrl(escrow.settledTxHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="expert-link"
                          >
                            <span>
                              {isRefunded ? "Clawback Tx" : "Payout Tx"}
                            </span>
                            <ExternalLink size={12} />
                          </a>
                        )}
                      </div>

                      {(isFunded || isSubmitted) && (
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          {isFunded && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={isRowBusy}
                              onClick={() => handleDeliver(escrow.id)}
                            >
                              {busyEscrow === `deliver:${escrow.id}` ? (
                                <Loader2 size={13} className="spin" />
                              ) : (
                                <FileCheck2 size={13} />
                              )}
                              <span>Deliver Work</span>
                            </button>
                          )}

                          {isSubmitted && (
                            <button
                              type="button"
                              className="btn btn-forest btn-sm"
                              disabled={isRowBusy}
                              onClick={() => handleApprove(escrow.id)}
                            >
                              {busyEscrow === `approve:${escrow.id}` ? (
                                <Loader2 size={13} className="spin" />
                              ) : (
                                <CheckCircle2 size={13} />
                              )}
                              <span>Approve &amp; Pay</span>
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn btn-crimson-outline btn-sm"
                            disabled={isRowBusy}
                            onClick={() => handleDispute(escrow.id)}
                          >
                            {busyEscrow === `dispute:${escrow.id}` ? (
                              <Loader2 size={13} className="spin" />
                            ) : (
                              <RotateCcw size={13} />
                            )}
                            <span>Dispute &amp; Clawback</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
