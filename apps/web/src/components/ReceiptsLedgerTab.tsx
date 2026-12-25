import { useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import {
  formatDateTime,
  formatXlm,
  getCsvExportUrl,
  stellarExpertTxUrl,
} from "../api";
import type { LedgerEntry, WorkspaceStateResponse } from "../types";

interface ReceiptsLedgerTabProps {
  state: WorkspaceStateResponse;
}

type LedgerFilter = "all" | "settled" | "blocked" | "escrow";

function eventTypeLabel(entry: LedgerEntry): string {
  switch (entry.type) {
    case "settled_spend":
      return "Card Spend";
    case "blocked_fraud":
      return "Blocked Fraud";
    case "escrow_funded":
      return "Escrow Locked";
    case "escrow_released":
      return "Escrow Payout";
    case "escrow_clawback":
      return "Escrow Clawback";
    case "treasury_deposit":
      return "Treasury Deposit";
    case "treasury_withdraw":
      return "Treasury Withdraw";
  }
}

function statusBadge(entry: LedgerEntry): { label: string; className: string } {
  switch (entry.status) {
    case "settled":
      return { label: "Settled", className: "badge-forest" };
    case "blocked":
      return { label: "Blocked", className: "badge-crimson" };
    case "locked":
      return { label: "In Escrow", className: "badge-amber" };
    case "refunded":
      return { label: "Clawed Back", className: "badge-neutral" };
  }
}

export function ReceiptsLedgerTab({ state }: ReceiptsLedgerTabProps) {
  const [filter, setFilter] = useState<LedgerFilter>("all");

  const filtered = state.ledger.filter((entry) => {
    if (filter === "all") return true;
    if (filter === "settled") {
      return (
        entry.type === "settled_spend" ||
        entry.type === "treasury_deposit" ||
        entry.type === "treasury_withdraw"
      );
    }
    if (filter === "blocked") return entry.type === "blocked_fraud";
    if (filter === "escrow") {
      return (
        entry.type === "escrow_funded" ||
        entry.type === "escrow_released" ||
        entry.type === "escrow_clawback"
      );
    }
    return true;
  });

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Receipts &amp; Audit Log</h1>
          <p className="page-subtitle">
            Complete accounting ledger of settled receipts, escrow movements,
            and blocked fraud attempts with verifiable Stellar transaction
            proofs.
          </p>
        </div>

        <div className="header-actions">
          <a
            href={getCsvExportUrl()}
            download="clearcap-audit-ledger.csv"
            className="btn btn-secondary"
          >
            <Download size={15} />
            <span>Download CSV</span>
          </a>
        </div>
      </div>

      <div className="filter-bar">
        <div className="filter-pills">
          {(
            [
              ["all", `All (${state.ledger.length})`],
              ["settled", "Settled"],
              [
                "blocked",
                `Blocked Fraud (${state.kpis.fraudBlockedCount})`,
              ],
              ["escrow", "Escrow"],
            ] as Array<[LedgerFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`filter-pill ${filter === key ? "active" : ""}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card table-wrap">
        {filtered.length === 0 ? (
          <div className="empty-state">
            No audit entries match this filter yet.
          </div>
        ) : (
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Type</th>
                <th>Spend Card</th>
                <th>Vendor / Counterparty</th>
                <th>Memo / Policy Rule</th>
                <th style={{ textAlign: "right" }}>Amount</th>
                <th>Status</th>
                <th>Verification</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => {
                const badge = statusBadge(entry);
                return (
                  <tr key={entry.id}>
                    <td style={{ whiteSpace: "nowrap", color: "#6E6A63" }}>
                      {formatDateTime(entry.timestamp)}
                    </td>
                    <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                      {eventTypeLabel(entry)}
                    </td>
                    <td>{entry.cardLabel}</td>
                    <td>{entry.vendorName}</td>
                    <td style={{ maxWidth: 300 }}>
                      <div>{entry.memo}</div>
                      {entry.blockedReason && (
                        <div
                          style={{
                            fontSize: 12,
                            color: "#B42318",
                            fontWeight: 500,
                            marginTop: 2,
                          }}
                        >
                          {entry.blockedReason}
                          {entry.errorName ? ` (${entry.errorName})` : ""}
                        </div>
                      )}
                    </td>
                    <td
                      className="tabular"
                      style={{
                        textAlign: "right",
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {formatXlm(entry.amountXlm)}
                    </td>
                    <td>
                      <span className={`badge ${badge.className}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {entry.txHash ? (
                        <a
                          href={stellarExpertTxUrl(entry.txHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="expert-link"
                        >
                          <span>Stellar Expert</span>
                          <ExternalLink size={12} />
                        </a>
                      ) : (
                        <span style={{ fontSize: 12, color: "#989289" }}>
                          Blocked pre-settlement
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
