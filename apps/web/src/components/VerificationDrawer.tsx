import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  formatXlm,
  shortAddress,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "../api";
import type { VerificationTrace } from "../types";

interface VerificationDrawerProps {
  trace: VerificationTrace;
  defaultOpen?: boolean;
  hideToggle?: boolean;
  label?: string;
}

export function VerificationDrawer({
  trace,
  defaultOpen = false,
  hideToggle = false,
  label = "View On-Chain Verification",
}: VerificationDrawerProps) {
  const [open, setOpen] = useState(defaultOpen || hideToggle);
  const isApproved = trace.policyResult === "APPROVED";
  const txUrl =
    trace.explorerUrl ||
    (trace.txHash ? stellarExpertTxUrl(trace.txHash) : undefined);

  return (
    <div className="verification-wrap" style={hideToggle ? { marginTop: 0 } : undefined}>
      {!hideToggle && (
        <button
          type="button"
          className="verification-toggle"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {isApproved ? (
              <ShieldCheck size={14} color="#2E6F40" />
            ) : (
              <ShieldAlert size={14} color="#B42318" />
            )}
            <span>{open ? "Hide On-Chain Verification" : label}</span>
          </span>
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      )}

      {open && (
        <div
          className="verification-drawer"
          style={hideToggle ? { marginTop: 0 } : undefined}
        >
          {/* Step 1: HTTP 402 Challenge */}
          <div className="trace-step">
            <span className="trace-step-num">1</span>
            <div className="trace-step-body">
              <div className="trace-step-title">
                <span>HTTP {trace.challengeStatus} Challenge</span>
                <span className="badge badge-neutral tabular">
                  {formatXlm(trace.amountXlm)}
                </span>
              </div>
              <div className="trace-step-meta">
                Vendor PayTo:{" "}
                <span className="mono">{shortAddress(trace.payTo)}</span>
              </div>
            </div>
          </div>

          {/* Step 2: Soroban Policy Check */}
          <div className="trace-step">
            <span className="trace-step-num">2</span>
            <div className="trace-step-body">
              <div className="trace-step-title">
                <span>Soroban Policy Check</span>
                <span
                  className={`badge ${
                    isApproved ? "badge-forest" : "badge-crimson"
                  }`}
                >
                  {trace.policyResult}
                </span>
              </div>
              <div className="trace-step-meta">
                Contract:{" "}
                <a
                  href={stellarExpertContractUrl(trace.contractId)}
                  target="_blank"
                  rel="noreferrer"
                  className="expert-link mono"
                  style={{ fontSize: 12 }}
                >
                  <span>{shortAddress(trace.contractId)}</span>
                  <ExternalLink size={11} />
                </a>
                {!isApproved && trace.errorCode !== undefined && (
                  <div style={{ marginTop: 4, color: "#B42318", fontWeight: 500 }}>
                    {trace.errorName ?? `VaultError`} (#{trace.errorCode})
                    {trace.reason ? ` — ${trace.reason}` : ""}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Step 3: Stellar Expert TX / Block Result */}
          <div className="trace-step">
            <span className="trace-step-num">3</span>
            <div className="trace-step-body">
              <div className="trace-step-title">
                <span>
                  {isApproved
                    ? "Stellar Testnet Settlement Proof"
                    : "Treasury Protected"}
                </span>
                {trace.receiptId !== undefined && (
                  <span className="mono" style={{ fontSize: 11.5, color: "#6E6A63" }}>
                    Receipt #{trace.receiptId}
                  </span>
                )}
              </div>
              <div className="trace-step-meta">
                {isApproved && txUrl ? (
                  <a
                    href={txUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="expert-link"
                  >
                    <span className="mono">
                      {trace.txHash ? shortAddress(trace.txHash) : "View TX"}
                    </span>
                    <span>on Stellar Expert</span>
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  <span>
                    Rejected pre-settlement on-chain · 0.00 XLM moved from
                    treasury
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
