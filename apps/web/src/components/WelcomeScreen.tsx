import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  Scale,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { shortAddress, stellarExpertContractUrl } from "../api";
import { ClearcapLogo } from "./ClearcapLogo";

interface WelcomeScreenProps {
  contractId: string;
  defaultCompanyName: string;
  linkedWalletAddress: string | null;
  bootstrapping: boolean;
  connectingWallet: boolean;
  onBootstrap: (companyName: string) => Promise<void>;
  onConnectWallet: (companyName: string) => Promise<void>;
  onSwitchToBrowserWorkspace: () => Promise<void>;
}

const BOOTSTRAP_STEPS = [
  "Provisioning & funding an isolated company treasury account on Stellar Testnet",
  "Depositing 25.00 XLM into your live Clearcap Treasury Vault",
  'Issuing starter spend card "Operations AI Agent" with daily caps & approved vendor rules',
];

export function WelcomeScreen({
  contractId,
  defaultCompanyName,
  linkedWalletAddress,
  bootstrapping,
  connectingWallet,
  onBootstrap,
  onConnectWallet,
  onSwitchToBrowserWorkspace,
}: WelcomeScreenProps) {
  const [companyName, setCompanyName] = useState(
    defaultCompanyName || "Northstar AI Ops",
  );
  const [activeStep, setActiveStep] = useState(0);

  useEffect(() => {
    setCompanyName(defaultCompanyName || "Northstar AI Ops");
  }, [defaultCompanyName, linkedWalletAddress]);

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

  const busy = bootstrapping || connectingWallet;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cleaned = companyName.trim() || "Northstar AI Ops";
    void onBootstrap(cleaned);
  }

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
          <ClearcapLogo
            size={36}
            subtitle="Corporate Spend Control for AI Teams"
          />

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
          Spend controls &amp; escrow protection for autonomous AI teams
        </h1>
        <p className="welcome-sub">
          Launch an isolated company treasury backed by Stellar smart contracts.
          Enforce per-transaction caps, rolling 24-hour budgets, approved vendor
          lists, instant kill switches, and dispute clawbacks.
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

        <form className="onboarding-panel" onSubmit={handleSubmit}>
          {linkedWalletAddress && (
            <div className="wallet-linked-banner">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Wallet size={14} color="#2E6F40" />
                <span>
                  <strong>Wallet Linked</strong> ·{" "}
                  <span className="mono">
                    {shortAddress(linkedWalletAddress)}
                  </span>
                </span>
              </div>
              <button
                type="button"
                className="wallet-switch-link"
                disabled={busy}
                onClick={() => void onSwitchToBrowserWorkspace()}
              >
                Use browser workspace
              </button>
            </div>
          )}

          <div className="field-group" style={{ marginBottom: 16 }}>
            <label
              className="field-label"
              htmlFor="welcome-company-name"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Building2 size={14} color="#6E6A63" />
                <span>Company / Team Name</span>
              </span>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: "#989289",
                }}
              >
                Isolated multi-tenant workspace
              </span>
            </label>
            <input
              id="welcome-company-name"
              type="text"
              className="input onboarding-input"
              maxLength={64}
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="Northstar AI Ops"
              disabled={busy}
              required
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={busy}
            style={{ width: "100%" }}
          >
            {bootstrapping ? (
              <>
                <Loader2 size={18} className="spin" />
                <span>Provisioning Company Treasury...</span>
              </>
            ) : (
              <>
                <span>Launch Company Treasury (25 XLM Testnet)</span>
                <ArrowRight size={17} />
              </>
            )}
          </button>

          {!linkedWalletAddress && (
            <>
              <div className="onboarding-divider">
                <span>or use Stellar wallet identity</span>
              </div>

              <button
                type="button"
                className="btn btn-secondary onboarding-wallet-btn"
                disabled={busy}
                onClick={() =>
                  void onConnectWallet(companyName.trim() || "Northstar AI Ops")
                }
              >
                {connectingWallet ? (
                  <>
                    <Loader2 size={15} className="spin" />
                    <span>Connecting Varial / Freighter...</span>
                  </>
                ) : (
                  <>
                    <Wallet size={15} />
                    <span>Connect Varial / Freighter Wallet</span>
                  </>
                )}
              </button>
            </>
          )}
        </form>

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
