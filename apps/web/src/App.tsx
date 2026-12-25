import { useCallback, useEffect, useState } from "react";
import {
  CreditCard,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  bootstrapWorkspace,
  fetchState,
  resetWorkspace,
  stellarExpertContractUrl,
} from "./api";
import { CardsTreasuryTab } from "./components/CardsTreasuryTab";
import { EscrowTab } from "./components/EscrowTab";
import { LiveChargeTab } from "./components/LiveChargeTab";
import { ReceiptsLedgerTab } from "./components/ReceiptsLedgerTab";
import { WelcomeScreen } from "./components/WelcomeScreen";
import type { WorkspaceStateResponse } from "./types";

type TabId = "cards" | "charge" | "escrow" | "ledger";

interface ToastState {
  kind: "success" | "error";
  message: string;
}

export function App() {
  const [state, setState] = useState<WorkspaceStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("cards");
  const [toast, setToast] = useState<ToastState | null>(null);

  const notify = useCallback((kind: "success" | "error", message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadWorkspace = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      try {
        const data = await fetchState();
        setState(data);
      } catch (err) {
        notify(
          "error",
          err instanceof Error
            ? `Cannot reach Clearcap server: ${err.message}`
            : "Cannot reach Clearcap server.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    void loadWorkspace(false);
  }, [loadWorkspace]);

  async function handleBootstrap() {
    setBootstrapping(true);
    try {
      const res = await bootstrapWorkspace();
      setState(res.state);
      notify(
        "success",
        'Workspace funded with 25.00 XLM and starter card "Operations AI Agent" issued.',
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Workspace setup failed. Please retry.",
      );
    } finally {
      setBootstrapping(false);
    }
  }

  async function handleResetSandbox() {
    setResetting(true);
    try {
      const res = await resetWorkspace();
      setState(res.state);
      setShowResetModal(false);
      setActiveTab("cards");
      notify(
        "success",
        "Sandbox reset. Launch a fresh funded Testnet workspace whenever you are ready.",
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to reset workspace.",
      );
    } finally {
      setResetting(false);
    }
  }

  if (loading && !state) {
    return (
      <div className="welcome-wrap">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            color: "#6E6A63",
            fontSize: 14,
          }}
        >
          <Loader2 size={18} className="spin" />
          <span>Connecting to Clearcap workspace...</span>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="welcome-wrap">
        <div className="welcome-card" style={{ maxWidth: 480, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Clearcap Server Unavailable</h2>
          <p style={{ margin: "0 0 20px", color: "#6E6A63", fontSize: 14 }}>
            Start the Clearcap backend server on port 4000, then retry.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void loadWorkspace(false)}
          >
            <RefreshCw size={15} />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  if (!state.initialized) {
    return (
      <>
        <WelcomeScreen
          contractId={state.contractId}
          bootstrapping={bootstrapping}
          onBootstrap={handleBootstrap}
        />
        {showResetModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-sandbox-modal-title"
        >
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h2 id="reset-sandbox-modal-title" className="modal-title">
                Reset Testnet Sandbox?
              </h2>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => !resetting && setShowResetModal(false)}
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, fontSize: 14, color: "#6E6A63" }}>
                This clears local workspace history and generates a fresh set of
                Stellar Testnet accounts so you can run a clean demo from
                scratch. Previously settled transactions remain permanently
                verifiable on Stellar Expert.
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={resetting}
                onClick={() => setShowResetModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-crimson"
                disabled={resetting}
                onClick={() => void handleResetSandbox()}
              >
                {resetting ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Resetting...</span>
                  </>
                ) : (
                  <span>Confirm Reset</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
          <div className={`toast ${toast.kind}`} role="status">
            <span>{toast.message}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
            >
              <X size={15} />
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <div className="brand-mark">C</div>
          <div>
            <div className="brand-name">Clearcap</div>
            <div className="brand-sub">Spend Controls &amp; Escrow</div>
          </div>
        </div>

        <nav className="nav-list" aria-label="Workspace sections">
          <button
            type="button"
            className={`nav-item ${activeTab === "cards" ? "active" : ""}`}
            onClick={() => setActiveTab("cards")}
          >
            <span className="nav-item-left">
              <CreditCard size={16} />
              <span>Cards &amp; Treasury</span>
            </span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeTab === "charge" ? "active" : ""}`}
            onClick={() => setActiveTab("charge")}
          >
            <span className="nav-item-left">
              <ShieldCheck size={16} />
              <span>Live Charge &amp; Fraud Test</span>
            </span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeTab === "escrow" ? "active" : ""}`}
            onClick={() => setActiveTab("escrow")}
          >
            <span className="nav-item-left">
              <Scale size={16} />
              <span>Hired Agent Escrow</span>
            </span>
          </button>

          <button
            type="button"
            className={`nav-item ${activeTab === "ledger" ? "active" : ""}`}
            onClick={() => setActiveTab("ledger")}
          >
            <span className="nav-item-left">
              <FileSpreadsheet size={16} />
              <span>Receipts &amp; Audit Log</span>
            </span>
            {state.kpis.fraudBlockedCount > 0 && (
              <span className="nav-counter tabular">
                {state.kpis.fraudBlockedCount}
              </span>
            )}
          </button>
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={refreshing}
            onClick={() => void loadWorkspace(true)}
            style={{ width: "100%" }}
          >
            <RefreshCw size={13} className={refreshing ? "spin" : ""} />
            <span>{refreshing ? "Syncing Balances..." : "Sync On-Chain"}</span>
          </button>

          <a
            href={stellarExpertContractUrl(state.contractId)}
            target="_blank"
            rel="noreferrer"
            className="contract-pill"
          >
            <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <span className="contract-pill-dot" />
              <span>Contract Verified</span>
            </span>
            <ExternalLink size={12} />
          </a>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowResetModal(true)}
            style={{
              width: "100%",
              color: "#6E6A63",
              fontSize: 12,
            }}
          >
            <RotateCcw size={12} />
            <span>Reset Sandbox</span>
          </button>
        </div>
      </aside>

      <main className="main-area">
        {activeTab === "cards" && (
          <CardsTreasuryTab
            state={state}
            onStateChange={setState}
            onNotify={notify}
          />
        )}
        {activeTab === "charge" && (
          <LiveChargeTab
            state={state}
            onStateChange={setState}
            onNotify={notify}
          />
        )}
        {activeTab === "escrow" && (
          <EscrowTab
            state={state}
            onStateChange={setState}
            onNotify={notify}
          />
        )}
        {activeTab === "ledger" && <ReceiptsLedgerTab state={state} />}
      </main>

      {showResetModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-sandbox-modal-title"
        >
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h2 id="reset-sandbox-modal-title" className="modal-title">
                Reset Testnet Sandbox?
              </h2>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => !resetting && setShowResetModal(false)}
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, fontSize: 14, color: "#6E6A63" }}>
                This clears local workspace history and generates a fresh set of
                Stellar Testnet accounts so you can run a clean demo from
                scratch. Previously settled transactions remain permanently
                verifiable on Stellar Expert.
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={resetting}
                onClick={() => setShowResetModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-crimson"
                disabled={resetting}
                onClick={() => void handleResetSandbox()}
              >
                {resetting ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>Resetting...</span>
                  </>
                ) : (
                  <span>Confirm Reset</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          <span>{toast.message}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
