import { useEffect, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  Loader2,
  MessageSquareQuote,
  Monitor,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Snowflake,
  Unlock,
  X,
} from "lucide-react";
import {
  formatDateTime,
  formatXlm,
  shortAddress,
  stellarExpertTxUrl,
} from "../api";
import type {
  EscalationsResponse,
  EscalationStatus,
  SpendCard,
  SpendEscalation,
} from "../types";

export type EscalationAction = "approve" | "deny" | "freeze";

interface ApprovalsDrawerProps {
  open: boolean;
  companyName: string;
  cards: SpendCard[];
  data: EscalationsResponse | null;
  resolving: { id: string; action: EscalationAction } | null;
  unfreezingCardId: number | null;
  onClose: () => void;
  onResolve: (escalationId: string, action: EscalationAction) => Promise<void>;
  onUnfreezeCard: (cardId: number) => Promise<void>;
}

function statusMeta(status: EscalationStatus): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case "pending":
      return { label: "Pending Review", badgeClass: "badge-terracotta" };
    case "approved_override":
      return { label: "1-Time Override Approved", badgeClass: "badge-forest" };
    case "frozen_vault":
      return { label: "Vault Frozen On-Chain", badgeClass: "badge-crimson" };
    case "denied":
      return { label: "Denied", badgeClass: "badge-neutral" };
    case "expired":
      return { label: "Expired", badgeClass: "badge-neutral" };
  }
}

function riskBadgeClass(riskTag?: string): string {
  if (riskTag === "RUNAWAY_VELOCITY") return "badge-crimson";
  if (riskTag === "UNLISTED_MERCHANT") return "badge-amber";
  return "badge-terracotta";
}

function formatRemaining(expiresAtIso: string, nowMs: number): string {
  const diffSec = Math.max(
    0,
    Math.floor((Date.parse(expiresAtIso) - nowMs) / 1000),
  );
  if (diffSec <= 0) return "Expiring...";
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s left`;
}

export function ApprovalsDrawer({
  open,
  companyName,
  cards,
  data,
  resolving,
  unfreezingCardId,
  onClose,
  onResolve,
  onUnfreezeCard,
}: ApprovalsDrawerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  const escalations: SpendEscalation[] = data?.escalations ?? [];
  const pendingCount = escalations.filter((e) => e.status === "pending").length;
  const telegram = data?.telegram ?? null;
  const frozenCardMap = new Map<number, boolean>(
    cards.map((c) => [c.id, c.frozen]),
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || pendingCount === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pendingCount]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guard-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside className="drawer-panel">
        <div className="drawer-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <h2 id="guard-drawer-title" className="drawer-title">
                Guard &amp; Approvals
              </h2>
              {pendingCount > 0 && (
                <span className="badge badge-terracotta tabular">
                  {pendingCount} Pending
                </span>
              )}
            </div>
            <p className="drawer-subtitle">
              Real-time human-in-the-loop overrides, velocity circuit breaker
              &amp; on-chain kill switch for{" "}
              <strong style={{ color: "#1A1918" }}>{companyName}</strong>
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClose}
            aria-label="Close Guard & Approvals drawer"
          >
            <X size={15} />
          </button>
        </div>

        <div className="drawer-body">
          {/* 1. Telegram Guard Pairing Card */}
          <section
            className="guard-telegram-card"
            aria-label="Telegram Guard Pairing"
          >
            <div className="guard-telegram-top">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <div
                  className={`guard-icon-box ${
                    telegram?.connected ? "connected" : ""
                  }`}
                >
                  <Send size={15} />
                </div>
                <div>
                  <div
                    style={{
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: "#1A1918",
                    }}
                  >
                    Telegram Guard &amp; Pocket CFO
                  </div>
                  <div style={{ fontSize: 12, color: "#6E6A63" }}>
                    Live alerts + <code className="mono">/status</code>,{" "}
                    <code className="mono">/panic</code>,{" "}
                    <code className="mono">/unfreeze</code>
                  </div>
                </div>
              </div>

              {telegram?.connected ? (
                <span className="badge badge-forest">
                  <ShieldCheck size={12} />
                  <span>
                    Connected
                    {telegram.username ? ` @${telegram.username}` : ""}
                  </span>
                </span>
              ) : (
                <span className="badge badge-neutral">
                  {telegram?.deepLinkUrl ? "Not Paired" : "Dashboard Mode"}
                </span>
              )}
            </div>

            {telegram?.connected ? (
              <p className="guard-telegram-desc">
                Linked to this workspace. Policy breaches &amp; runaway velocity
                loops push instant alerts to Telegram, and you can run{" "}
                <code className="mono">/status</code>,{" "}
                <code className="mono">/panic</code>, or{" "}
                <code className="mono">/unfreeze</code> anytime from your phone.
              </p>
            ) : telegram?.deepLinkUrl ? (
              <div style={{ marginTop: 12 }}>
                <a
                  href={telegram.deepLinkUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary btn-sm"
                  style={{ width: "100%" }}
                >
                  <Send size={13} />
                  <span>Open in Telegram</span>
                  <ExternalLink size={12} />
                </a>
                <p className="guard-telegram-hint">
                  Tap <strong>Start</strong> in Telegram to pair{" "}
                  <strong>{companyName}</strong> in 5 seconds — no BotFather
                  setup required.
                </p>
              </div>
            ) : (
              <p className="guard-telegram-hint" style={{ marginTop: 10 }}>
                Telegram Bot token is not configured on this server. Set{" "}
                <code className="mono">TELEGRAM_BOT_TOKEN</code> &amp;{" "}
                <code className="mono">PUBLIC_API_URL</code> to enable mobile
                alerts.
              </p>
            )}

            <div className="guard-telegram-footnote">
              Every alert also appears live below—no Telegram account required.
            </div>
          </section>

          {/* 2. Live Escalation Queue */}
          <div className="drawer-section-label">
            <span>Live Escalation Queue</span>
            <span
              className="tabular"
              style={{ color: "#989289", fontWeight: 500 }}
            >
              {escalations.length} total
            </span>
          </div>

          {escalations.length === 0 ? (
            <div className="guard-empty-state">
              <ShieldCheck size={22} color="#2E6F40" />
              <div style={{ fontWeight: 600, color: "#1A1918", marginTop: 8 }}>
                No Spend Escalations Yet
              </div>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "#6E6A63" }}>
                Trigger an over-limit charge, unapproved vendor request, or
                runaway loop in <strong>Live Charge &amp; Fraud Test</strong>{" "}
                (or via <code className="mono">/api/agent/fetch</code> /{" "}
                <code className="mono">/api/mcp</code>) to see live governance
                alerts appear here.
              </p>
            </div>
          ) : (
            <div className="escalation-list">
              {escalations.map((esc) => {
                const meta = statusMeta(esc.status);
                const isPending = esc.status === "pending";
                const isBusy = resolving?.id === esc.id;
                const isCardFrozen = frozenCardMap.get(esc.cardId) === true;
                const isUnfreezingThisCard = unfreezingCardId === esc.cardId;
                const displayAmount = formatXlm(
                  Number.isFinite(esc.amountXlm)
                    ? esc.amountXlm
                    : esc.amountUsdc,
                );

                return (
                  <article
                    key={esc.id}
                    className={`escalation-card ${
                      isPending ? "is-pending" : ""
                    }`}
                  >
                    <div className="escalation-card-head">
                      <div>
                        <div className="escalation-agent-name">
                          {esc.agentName}
                        </div>
                        <div className="escalation-sub-meta">
                          Card #{esc.cardId} · {formatDateTime(esc.createdAt)}
                        </div>
                      </div>
                      <span className={`badge ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                    </div>

                    {esc.riskBadge && (
                      <div className="escalation-risk-row">
                        <span
                          className={`badge ${riskBadgeClass(esc.riskTag)}`}
                        >
                          <Flame size={11} />
                          <span>{esc.riskBadge}</span>
                        </span>
                      </div>
                    )}

                    {esc.agentIntent && (
                      <div className="escalation-intent-quote">
                        <MessageSquareQuote
                          size={13}
                          color="#C85228"
                          style={{ flexShrink: 0, marginTop: 2 }}
                        />
                        <span>&ldquo;{esc.agentIntent}&rdquo;</span>
                      </div>
                    )}

                    <div className="escalation-details">
                      <div className="escalation-kv">
                        <span>Vendor</span>
                        <strong>{esc.vendor}</strong>
                      </div>
                      <div className="escalation-kv">
                        <span>Amount</span>
                        <strong className="tabular">{displayAmount}</strong>
                      </div>
                      <div className="escalation-kv">
                        <span>Violation</span>
                        <strong
                          style={{
                            color:
                              isPending || esc.riskTag === "RUNAWAY_VELOCITY"
                                ? "#B42318"
                                : "#1A1918",
                            textAlign: "right",
                          }}
                        >
                          {esc.reason}
                          {esc.errorName ? ` (${esc.errorName})` : ""}
                        </strong>
                      </div>
                      <div className="escalation-kv">
                        <span>Endpoint</span>
                        <span
                          className="mono"
                          style={{
                            fontSize: 11.5,
                            color: "#6E6A63",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            maxWidth: 230,
                            whiteSpace: "nowrap",
                          }}
                          title={esc.endpoint}
                        >
                          {esc.endpoint}
                        </span>
                      </div>
                    </div>

                    {isPending ? (
                      <>
                        <div className="escalation-ttl-row tabular">
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                            }}
                          >
                            <Clock size={12} />
                            <span>{formatRemaining(esc.expiresAt, nowMs)}</span>
                          </span>
                          <span>0.00 XLM moved</span>
                        </div>

                        <div className="escalation-actions">
                          <div className="escalation-actions-row">
                            <button
                              type="button"
                              className="btn btn-forest btn-sm"
                              style={{ flex: 1 }}
                              disabled={Boolean(resolving)}
                              onClick={() => void onResolve(esc.id, "approve")}
                            >
                              {isBusy && resolving?.action === "approve" ? (
                                <>
                                  <Loader2 size={13} className="spin" />
                                  <span>Settling Override...</span>
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 size={13} />
                                  <span>Approve 1-Time Override</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={Boolean(resolving)}
                              onClick={() => void onResolve(esc.id, "deny")}
                            >
                              {isBusy && resolving?.action === "deny" ? (
                                <Loader2 size={13} className="spin" />
                              ) : (
                                <Ban size={13} />
                              )}
                              <span>Deny</span>
                            </button>
                          </div>

                          <button
                            type="button"
                            className="btn btn-crimson-outline btn-sm"
                            style={{ width: "100%" }}
                            disabled={Boolean(resolving)}
                            onClick={() => void onResolve(esc.id, "freeze")}
                          >
                            {isBusy && resolving?.action === "freeze" ? (
                              <>
                                <Loader2 size={13} className="spin" />
                                <span>Freezing Vault On-Chain...</span>
                              </>
                            ) : (
                              <>
                                <Snowflake size={13} />
                                <span>Freeze Vault On-Chain</span>
                              </>
                            )}
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="escalation-resolution-footer">
                        <div className="escalation-source-pill">
                          {esc.resolvedBy === "telegram" ? (
                            <>
                              <Smartphone size={12} color="#C85228" />
                              <span>Resolved via Telegram</span>
                            </>
                          ) : esc.resolvedBy === "dashboard" ? (
                            <>
                              <Monitor size={12} color="#6E6A63" />
                              <span>Resolved via Dashboard</span>
                            </>
                          ) : esc.resolvedBy === "velocity_guard" ? (
                            <>
                              <ShieldAlert size={12} color="#B42318" />
                              <span>Auto-Frozen by Velocity Guard</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert size={12} color="#989289" />
                              <span>Window Elapsed</span>
                            </>
                          )}
                          {esc.resolvedAt && (
                            <span style={{ color: "#989289" }}>
                              · {formatDateTime(esc.resolvedAt)}
                            </span>
                          )}
                        </div>

                        {esc.txHash && (
                          <a
                            href={stellarExpertTxUrl(esc.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="expert-link"
                          >
                            <span className="mono">
                              {shortAddress(esc.txHash)}
                            </span>
                            <span>Stellar Expert</span>
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                    )}

                    {isCardFrozen && (
                      <div style={{ marginTop: 10 }}>
                        <button
                          type="button"
                          className="btn btn-forest btn-sm"
                          style={{ width: "100%" }}
                          disabled={
                            isUnfreezingThisCard || Boolean(resolving)
                          }
                          onClick={() => void onUnfreezeCard(esc.cardId)}
                        >
                          {isUnfreezingThisCard ? (
                            <>
                              <Loader2 size={13} className="spin" />
                              <span>Unfreezing Card On-Chain...</span>
                            </>
                          ) : (
                            <>
                              <Unlock size={13} />
                              <span>Unfreeze Card #{esc.cardId} On-Chain</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
