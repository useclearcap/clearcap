import { useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { stellarExpertContractUrl } from "../api";

interface WelcomeScreenProps {
  contractId: string;
  bootstrapping: boolean;
  onBootstrap: () => Promise<void>;
}

const BOOTSTRAP_STEPS = [
  "Provisioning & funding company treasury, vendor, and sub-agent accounts on Stellar Testnet",
  "Depositing 25.00 XLM into your live Clearcap Treasury Vault",
  'Issuing starter spend card "Operations AI Agent" with daily caps & approved vendor rules',
];

export function WelcomeScreen({
  contractId,
  bootstrapping,
  onBootstrap,
}: WelcomeScreenProps) {
  const [activeStep, setActiveStep] = useState(0);

  useEffect(() => {
    if (!bootstrapping) {
      setActiveStep(0);
      return;
    }
    const t1 = window.setTimeout(() => setActiveStep(1), 5000);
    const t2 = window.setTimeout(() => setActiveStep(2), 11000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [bootstrapping]);

  return (
    <div className="welcome-wrap">
      <div className="welcome-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="brand-mark">C</div>
            <div>
              <div className="brand-name">Clearcap</div>
              <div className="brand-sub">Corporate Spend Control for AI Teams</div>
            </div>
          </div>

          <a
            href={stellarExpertContractUrl(contractId)}
            target="_blank"
            rel="noreferrer"
            className="contract-pill"
          >
            <span className="contract-pill-dot" />
            <span>Contract Verified</span>
            <ExternalLink size={12} />
          </a>
        </div>

        <h1 className="welcome-headline">
          Clearcap — Spend controls &amp; escrow protection for AI agents and
          delegated work
        </h1>
        <p className="welcome-sub">
          Issue policy-bound Spend Cards backed by a single company Treasury
          Balance. Enforce per-transaction caps, rolling 24-hour limits,
          approved vendor lists, 1-click freeze kill switches, and dispute
          clawbacks on Stellar.
        </p>

        <div className="welcome-pillars">
          <div className="pillar">
            <CreditCard size={18} color="#C85228" />
            <div className="pillar-title">Scoped Spend Cards</div>
            <p className="pillar-desc">
              Hard per-tx and daily XLM budgets with approved vendor lists.
            </p>
          </div>
          <div className="pillar">
            <ShieldCheck size={18} color="#2E6F40" />
            <div className="pillar-title">Live Fraud Blocking</div>
            <p className="pillar-desc">
              Unauthorized charges are blocked on-chain before a stroop leaves
              treasury.
            </p>
          </div>
          <div className="pillar">
            <Scale size={18} color="#1A1918" />
            <div className="pillar-title">Hired Agent Escrow</div>
            <p className="pillar-desc">
              Lock funds for sub-agent work with milestone approval or full
              clawback.
            </p>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-primary btn-lg"
          onClick={onBootstrap}
          disabled={bootstrapping}
          style={{ width: "100%" }}
        >
          {bootstrapping ? (
            <>
              <Loader2 size={18} className="spin" />
              <span>Setting Up Live Funded Workspace...</span>
            </>
          ) : (
            <>
              <span>Launch Funded Testnet Workspace (25 XLM)</span>
              <ArrowRight size={17} />
            </>
          )}
        </button>

        {bootstrapping && (
          <div className="bootstrap-steps">
            {BOOTSTRAP_STEPS.map((text, idx) => {
              const isDone = idx < activeStep;
              const isCurrent = idx === activeStep;
              return (
                <div
                  key={text}
                  className={`bootstrap-step ${
                    isDone ? "done" : isCurrent ? "active" : ""
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 size={15} />
                  ) : isCurrent ? (
                    <Loader2 size={15} className="spin" />
                  ) : (
                    <span
                      style={{
                        width: 15,
                        height: 15,
                        borderRadius: "999px",
                        border: "1.5px solid #D5CFC4",
                        display: "inline-block",
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span>{text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
