import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Check,
  CreditCard,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import {
  bootstrapWorkspace,
  createFreshBrowserWorkspace,
  fetchEscalations,
  fetchState,
  fetchStateWithWakeRetry,
  getActiveWorkspaceId,
  getConnectedWalletFromWorkspaceId,
  renameWorkspace,
  resetWorkspace,
  resolveEscalation,
  returnToBrowserWorkspace,
  shortAddress,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
  switchToWalletWorkspace,
  unfreezeCard,
  type WakeStatus,
} from "./api";
import {
  ApprovalsDrawer,
  type EscalationAction,
} from "./components/ApprovalsDrawer";
import { CardsTreasuryTab } from "./components/CardsTreasuryTab";
import { ClearcapLogo } from "./components/ClearcapLogo";
import { EscrowTab } from "./components/EscrowTab";
import { LiveChargeTab } from "./components/LiveChargeTab";
import { ReceiptsLedgerTab } from "./components/ReceiptsLedgerTab";
import { WalletBar, type ToastAction } from "./components/WalletBar";
import { WelcomeScreen } from "./components/WelcomeScreen";
import type {
  EscalationsResponse,
  EscalationStatus,
  WorkspaceStateResponse,
} from "./types";
import { connectVarialWallet } from "./wallet";

type TabId = "cards" | "charge" | "escrow" | "ledger";

interface ToastState {
  kind: "success" | "error";
  message: string;
  action?: ToastAction;
}

export function App() {
  const [workspaceId, setWorkspaceId] = useState<string>(() =>
    getActiveWorkspaceId(),
  );
  const [state, setState] = useState<WorkspaceStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [wakeStatus, setWakeStatus] = useState<WakeStatus | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [connectingWallet, setConnectingWallet] = useState(false);
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("cards");
  const [toast, setToast] = useState<ToastState | null>(null);

  // Inline company rename state in sidebar
  const [editingCompany, setEditingCompany] = useState(false);
  const [companyDraft, setCompanyDraft] = useState("");
  const [savingCompany, setSavingCompany] = useState(false);

  // Human-in-the-Loop Guard & Approvals Drawer + Telegram real-time sync
  const [escalationsData, setEscalationsData] =
    useState<EscalationsResponse | null>(null);
  const [showApprovalsDrawer, setShowApprovalsDrawer] = useState(false);
  const [resolvingEscalation, setResolvingEscalation] = useState<{
    id: string;
    action: EscalationAction;
  } | null>(null);
  const [unfreezingCardId, setUnfreezingCardId] = useState<number | null>(null);

  const prevEscalationSnapshotRef = useRef<{
    workspaceId: string;
    statuses: Map<string, EscalationStatus>;
    cardsFrozen: Map<number, boolean>;
    telegramConnected: boolean;
  } | null>(null);

  const connectedWalletAddress =
    getConnectedWalletFromWorkspaceId(workspaceId) ??
    (state?.identityType === "wallet" ? state.walletAddress : null);

  const notify = useCallback(
    (kind: "success" | "error", message: string, action?: ToastAction) => {
      setToast({ kind, message, action });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Resilient initial load with Render free-tier cold-start armor
  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;

    setLoading(true);
    setWakeStatus(null);

    void (async () => {
      try {
        const data = await fetchStateWithWakeRetry({
          signal: controller.signal,
          maxWaitMs: 60_000,
          slowThresholdMs: 3_000,
          onWakeStatus: (status) => {
            if (mounted && !controller.signal.aborted) {
              setWakeStatus(status);
            }
          },
        });
        if (!mounted || controller.signal.aborted || !data) {
          return;
        }
        setState(data);
        setWakeStatus(null);
      } catch {
        // Handled calmly by the unavailable fallback card — never flash a raw Failed to fetch toast
        if (mounted && !controller.signal.aborted) {
          setWakeStatus(null);
        }
      } finally {
        if (mounted && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => {
      mounted = false;
      controller.abort();
    };
  }, [retryNonce]);

  const syncEscalations = useCallback(async () => {
    try {
      const next = await fetchEscalations();
      if (next.workspaceId !== getActiveWorkspaceId()) {
        return;
      }
      const prev = prevEscalationSnapshotRef.current;

      if (prev && prev.workspaceId === next.workspaceId) {
        if (!prev.telegramConnected && next.telegram.connected) {
          const handle = next.telegram.username
            ? ` (@${next.telegram.username})`
            : "";
          notify(
            "success",
            `Telegram Guard connected${handle}. Live phone alerts & kill-switch controls are active.`,
          );
        }

        let needsWorkspaceRefresh = false;
        let telegramToastShown = false;

        for (const esc of next.escalations) {
          const priorStatus = prev.statuses.get(esc.id);
          if (priorStatus === "pending" && esc.status !== "pending") {
            if (
              esc.status === "approved_override" ||
              esc.status === "frozen_vault"
            ) {
              needsWorkspaceRefresh = true;
            }

            if (esc.resolvedBy === "telegram") {
              telegramToastShown = true;
              const txAction = esc.txHash
                ? {
                    label: "View on Stellar Expert",
                    url: stellarExpertTxUrl(esc.txHash),
                  }
                : undefined;

              if (esc.status === "approved_override") {
                notify(
                  "success",
                  `Resolved via Telegram: 1-time override settled for ${esc.vendor}.`,
                  txAction,
                );
              } else if (esc.status === "frozen_vault") {
                notify(
                  "error",
                  `Resolved via Telegram: ${esc.agentName} frozen on-chain.`,
                  txAction,
                );
              } else if (esc.status === "denied") {
                notify(
                  "success",
                  `Resolved via Telegram: Escalation denied for ${esc.vendor}.`,
                );
              }
            }
          }
        }

        // Detect live card freeze/unfreeze triggered via Telegram (/panic, /unfreeze, unfreeze button)
        if (next.cardsSummary) {
          for (const cardItem of next.cardsSummary) {
            const prevFrozen = prev.cardsFrozen.get(cardItem.id);
            if (prevFrozen !== undefined && prevFrozen !== cardItem.frozen) {
              needsWorkspaceRefresh = true;
              if (!telegramToastShown) {
                notify(
                  cardItem.frozen ? "error" : "success",
                  cardItem.frozen
                    ? `Live Update: "${cardItem.label}" frozen on-chain.`
                    : `Live Update: "${cardItem.label}" unfrozen on-chain.`,
                );
              }
            }
          }
        }

        if (needsWorkspaceRefresh) {
          void fetchState()
            .then((fresh) => setState(fresh))
            .catch(() => undefined);
        }
      }

      prevEscalationSnapshotRef.current = {
        workspaceId: next.workspaceId,
        statuses: new Map(next.escalations.map((e) => [e.id, e.status])),
        cardsFrozen: new Map(
          (next.cardsSummary ?? []).map((c) => [c.id, c.frozen]),
        ),
        telegramConnected: next.telegram.connected,
      };
      setEscalationsData(next);
    } catch {
      // Silent background poll failure — retry on next interval
    }
  }, [notify]);

  const isWorkspaceInitialized = Boolean(state?.initialized);

  useEffect(() => {
    if (!isWorkspaceInitialized) {
      setEscalationsData(null);
      prevEscalationSnapshotRef.current = null;
      return;
    }

    let cancelled = false;
    const poll = () => {
      if (cancelled) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void syncEscalations();
    };

    poll();
    const interval = window.setInterval(poll, 4_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isWorkspaceInitialized, workspaceId, syncEscalations]);

  async function handleResolveEscalation(
    escalationId: string,
    action: EscalationAction,
  ) {
    setResolvingEscalation({ id: escalationId, action });
    try {
      const res = await resolveEscalation(escalationId, action);
      setState(res.state);
      const nextEscalations: EscalationsResponse = {
        workspaceId: res.state.workspaceId,
        companyName: res.state.companyName,
        escalations: res.escalations,
        pendingCount: res.pendingCount,
        cardsSummary: res.cardsSummary,
        telegram: res.telegram,
      };
      prevEscalationSnapshotRef.current = {
        workspaceId: nextEscalations.workspaceId,
        statuses: new Map(
          nextEscalations.escalations.map((e) => [e.id, e.status]),
        ),
        cardsFrozen: new Map(
          (nextEscalations.cardsSummary ?? []).map((c) => [c.id, c.frozen]),
        ),
        telegramConnected: nextEscalations.telegram.connected,
      };
      setEscalationsData(nextEscalations);

      const txAction = res.txHash
        ? {
            label: "View on Stellar Expert",
            url: stellarExpertTxUrl(res.txHash),
          }
        : undefined;

      if (res.alreadyResolved) {
        notify("success", `Escalation was already resolved (${res.escalation.status}).`);
      } else if (action === "approve") {
        notify(
          "success",
          `1-time override settled on Stellar Testnet for ${res.escalation.vendor}.`,
          txAction,
        );
      } else if (action === "freeze") {
        notify(
          "error",
          `${res.escalation.agentName} frozen on-chain via spend_vault kill switch.`,
          txAction,
        );
      } else {
        notify("success", `Escalation denied for ${res.escalation.vendor}.`);
      }
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Failed to resolve spend escalation.",
      );
    } finally {
      setResolvingEscalation(null);
    }
  }

  async function handleUnfreezeCard(cardId: number) {
    setUnfreezingCardId(cardId);
    try {
      const res = await unfreezeCard(cardId);
      setState(res.state);
      if (prevEscalationSnapshotRef.current) {
        prevEscalationSnapshotRef.current.cardsFrozen.set(cardId, false);
      }
      void syncEscalations();
      notify(
        "success",
        `Spend Card #${cardId} unfrozen on-chain and velocity window reset.`,
        res.txHash
          ? {
              label: "View on Stellar Expert",
              url: stellarExpertTxUrl(res.txHash),
            }
          : undefined,
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to unfreeze Spend Card.",
      );
    } finally {
      setUnfreezingCardId(null);
    }
  }

  const refreshWorkspace = useCallback(async () => {
    setRefreshing(true);
    try {
      const data = await fetchState();
      setState(data);
      void syncEscalations();
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? `Cannot sync workspace: ${err.message}`
          : "Cannot sync workspace right now.",
      );
    } finally {
      setRefreshing(false);
    }
  }, [notify, syncEscalations]);

  async function handleBootstrap(companyName: string) {
    setBootstrapping(true);
    try {
      const res = await bootstrapWorkspace({
        companyName,
        walletAddress: connectedWalletAddress ?? undefined,
      });
      setState(res.state);
      setActiveTab("cards");
      notify(
        "success",
        `"${res.state.companyName}" treasury funded with 25.00 XLM and starter card "Operations AI Agent" issued.`,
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

  async function handleConnectWalletFromWelcome(companyName: string) {
    setConnectingWallet(true);
    try {
      const result = await connectVarialWallet();
      if (!result.ok) {
        notify("error", result.message, result.action);
        return;
      }

      const nextWsId = switchToWalletWorkspace(result.address);
      setWorkspaceId(nextWsId);

      const loaded = await fetchState();
      if (loaded.initialized) {
        setState(loaded);
        setActiveTab("cards");
        notify(
          "success",
          `Loaded wallet workspace "${loaded.companyName}" (${shortAddress(result.address)}).`,
        );
        return;
      }

      setState({ ...loaded, companyName });
      setConnectingWallet(false);
      setBootstrapping(true);
      try {
        const res = await bootstrapWorkspace({
          companyName,
          walletAddress: result.address,
        });
        setState(res.state);
        setActiveTab("cards");
        notify(
          "success",
          `Linked ${shortAddress(result.address)} and launched "${res.state.companyName}" with 25.00 XLM.`,
        );
      } finally {
        setBootstrapping(false);
      }
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Could not load wallet workspace.",
      );
    } finally {
      setConnectingWallet(false);
    }
  }

  async function handleConnectWalletFromBar() {
    setConnectingWallet(true);
    try {
      const result = await connectVarialWallet();
      if (!result.ok) {
        notify("error", result.message, result.action);
        return;
      }

      const nextWsId = switchToWalletWorkspace(result.address);
      setWorkspaceId(nextWsId);
      setEditingCompany(false);

      const loaded = await fetchState();
      setState(loaded);
      setActiveTab("cards");

      if (loaded.initialized) {
        notify(
          "success",
          `Switched to wallet workspace "${loaded.companyName}" (${shortAddress(result.address)}).`,
        );
      } else {
        notify(
          "success",
          `Connected ${shortAddress(result.address)}. Name your wallet-linked treasury and launch in 1 click.`,
        );
      }
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Failed to switch to wallet workspace.",
      );
    } finally {
      setConnectingWallet(false);
    }
  }

  async function handleDisconnectWallet() {
    setSwitchingWorkspace(true);
    try {
      const browserWsId = returnToBrowserWorkspace();
      setWorkspaceId(browserWsId);
      setEditingCompany(false);

      const loaded = await fetchState();
      setState(loaded);
      setActiveTab("cards");
      notify(
        "success",
        loaded.initialized
          ? `Disconnected wallet. Returned to "${loaded.companyName}" browser workspace.`
          : "Disconnected wallet. Returned to browser workspace.",
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Failed to switch back to browser workspace.",
      );
    } finally {
      setSwitchingWorkspace(false);
    }
  }

  async function handleNewWorkspace() {
    setSwitchingWorkspace(true);
    try {
      const freshWsId = createFreshBrowserWorkspace();
      setWorkspaceId(freshWsId);
      setEditingCompany(false);

      const loaded = await fetchState();
      setState(loaded);
      setActiveTab("cards");
      notify(
        "success",
        "Opened a fresh isolated workspace. Previous sessions remain completely intact.",
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error
          ? err.message
          : "Could not start a new workspace.",
      );
    } finally {
      setSwitchingWorkspace(false);
    }
  }

  function startRenameCompany() {
    if (!state) return;
    setCompanyDraft(state.companyName);
    setEditingCompany(true);
  }

  async function handleRenameSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = companyDraft.trim();
    if (!trimmed) {
      notify("error", "Company name cannot be empty.");
      return;
    }
    setSavingCompany(true);
    try {
      const res = await renameWorkspace(trimmed);
      setState(res.state);
      setEditingCompany(false);
      notify("success", `Renamed workspace to "${res.companyName}".`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to rename workspace.",
      );
    } finally {
      setSavingCompany(false);
    }
  }

  async function handleResetWorkspace() {
    setResetting(true);
    try {
      const res = await resetWorkspace();
      setState(res.state);
      setEscalationsData(null);
      setShowApprovalsDrawer(false);
      prevEscalationSnapshotRef.current = null;
      setShowResetModal(false);
      setEditingCompany(false);
      setActiveTab("cards");
      notify(
        "success",
        "Workspace reset cleanly. Launch a fresh funded Testnet treasury whenever you are ready.",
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

  // Calm editorial Cold-Start Armor & initial connecting state
  if (loading && !state) {
    if (wakeStatus?.waking) {
      const elapsedSec = Math.max(1, Math.round(wakeStatus.elapsedMs / 1000));
      return (
        <div className="welcome-wrap">
          <div className="wake-card" role="status" aria-live="polite">
            <ClearcapLogo
              size={34}
              subtitle="Corporate Spend Control for AI Teams"
            />

            <h2 className="wake-title">
              Waking Clearcap Treasury Engine on Stellar Testnet...
            </h2>
            <p className="wake-sub">
              Starting up the live Soroban treasury &amp; x402 verification
              service from idle sleep. Your isolated workspace will open
              automatically.
            </p>

            <div
              className="wake-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={wakeStatus.progress}
            >
              <div
                className="wake-progress-fill"
                style={{ width: `${wakeStatus.progress}%` }}
              />
            </div>

            <div className="wake-meta tabular">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <Loader2 size={13} className="spin" />
                <span>Connecting to Stellar Testnet node</span>
              </span>
              <span>
                Attempt #{wakeStatus.attempt} · {elapsedSec}s
              </span>
            </div>
          </div>
        </div>
      );
    }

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
        <div
          className="welcome-card"
          style={{ maxWidth: 480, textAlign: "center" }}
        >
          <div style={{ display: "flex", justifyContent: "center", marginBottom: 18 }}>
            <ClearcapLogo size={34} showWordmark />
          </div>
          <h2 style={{ margin: "0 0 8px", fontSize: 20 }}>
            Clearcap Treasury Engine Unavailable
          </h2>
          <p style={{ margin: "0 0 22px", color: "#6E6A63", fontSize: 14 }}>
            The backend node did not respond yet. If it is still waking from
            sleep or running locally on port 4000, click below to reconnect.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setRetryNonce((n) => n + 1)}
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
          defaultCompanyName={state.companyName}
          linkedWalletAddress={connectedWalletAddress}
          bootstrapping={bootstrapping}
          connectingWallet={connectingWallet}
          onBootstrap={handleBootstrap}
          onConnectWallet={handleConnectWalletFromWelcome}
          onSwitchToBrowserWorkspace={handleDisconnectWallet}
        />
        {toast && (
          <div className={`toast ${toast.kind}`} role="status">
            <div>
              <div>{toast.message}</div>
              {toast.action && (
                <a
                  href={toast.action.url}
                  target="_blank"
                  rel="noreferrer"
                  className="toast-link"
                >
                  <span>{toast.action.label}</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>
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

  const isWalletLinked =
    state.identityType === "wallet" || Boolean(connectedWalletAddress);

  const pendingEscalationsCount =
    escalationsData?.pendingCount ?? state.pendingEscalationsCount ?? 0;
  const telegramConnected =
    escalationsData?.telegram.connected ?? Boolean(state.telegramConnected);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <ClearcapLogo size={34} subtitle="Spend Controls & Escrow" />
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
          {/* Active Workspace Identity & Multi-Tenant Switcher */}
          <div className="workspace-identity-card">
            {editingCompany ? (
              <form
                className="workspace-rename-form"
                onSubmit={handleRenameSubmit}
              >
                <input
                  type="text"
                  className="input workspace-rename-input"
                  value={companyDraft}
                  onChange={(e) => setCompanyDraft(e.target.value)}
                  maxLength={64}
                  aria-label="Company name"
                  disabled={savingCompany}
                  autoFocus
                />
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="submit"
                    className="workspace-icon-btn"
                    disabled={savingCompany}
                    aria-label="Save company name"
                    title="Save"
                  >
                    {savingCompany ? (
                      <Loader2 size={13} className="spin" />
                    ) : (
                      <Check size={13} color="#2E6F40" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="workspace-icon-btn"
                    disabled={savingCompany}
                    onClick={() => setEditingCompany(false)}
                    aria-label="Cancel rename"
                    title="Cancel"
                  >
                    <X size={13} />
                  </button>
                </div>
              </form>
            ) : (
              <div className="workspace-identity-header">
                <div
                  className="workspace-name"
                  title={state.companyName}
                >
                  {state.companyName}
                </div>
                <button
                  type="button"
                  className="workspace-icon-btn"
                  onClick={startRenameCompany}
                  aria-label="Rename company workspace"
                  title="Rename workspace"
                >
                  <Pencil size={12} />
                </button>
              </div>
            )}

            <div className="workspace-meta-row">
              {isWalletLinked ? (
                <span className="workspace-status-pill wallet">
                  <Wallet size={11} />
                  <span>Wallet Linked</span>
                </span>
              ) : (
                <span className="workspace-status-pill">
                  <span className="contract-pill-dot" />
                  <span>Active Workspace</span>
                </span>
              )}
              <span className="mono workspace-id-tag" title={state.workspaceId}>
                {isWalletLinked && connectedWalletAddress
                  ? shortAddress(connectedWalletAddress)
                  : state.workspaceId.slice(0, 10)}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={switchingWorkspace || connectingWallet}
              onClick={() => void handleNewWorkspace()}
              style={{ width: "100%", marginTop: 8 }}
            >
              {switchingWorkspace ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Plus size={13} />
              )}
              <span>New Workspace</span>
            </button>
          </div>

          <div className="sidebar-action-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={refreshing}
              onClick={() => void refreshWorkspace()}
              style={{ flex: 1 }}
            >
              <RefreshCw size={12} className={refreshing ? "spin" : ""} />
              <span>{refreshing ? "Syncing..." : "Sync"}</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowResetModal(true)}
              style={{ flex: 1, color: "#6E6A63" }}
              title="Reset only this workspace"
            >
              <RotateCcw size={12} />
              <span>Reset</span>
            </button>
          </div>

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
        </div>
      </aside>

      <main className="main-area">
        <div className="main-inner">
          <WalletBar
            companyName={state.companyName}
            treasuryBalanceXlm={state.kpis.treasuryBalanceXlm}
            ownerAddress={state.ownerAddress}
            connectedWalletAddress={connectedWalletAddress}
            connectingWallet={connectingWallet}
            switchingWorkspace={switchingWorkspace}
            pendingEscalationsCount={pendingEscalationsCount}
            telegramConnected={telegramConnected}
            onOpenApprovals={() => {
              setShowApprovalsDrawer(true);
              void syncEscalations();
            }}
            onConnectWallet={handleConnectWalletFromBar}
            onDisconnectWallet={handleDisconnectWallet}
          />

          {activeTab === "cards" && (
            <CardsTreasuryTab
              state={state}
              onStateChange={setState}
              onNotify={notify}
              onOpenApprovals={() => {
                setShowApprovalsDrawer(true);
                void syncEscalations();
              }}
              onEscalationCreated={() => void syncEscalations()}
            />
          )}
          {activeTab === "charge" && (
            <LiveChargeTab
              state={state}
              onStateChange={setState}
              onNotify={notify}
              onOpenApprovals={() => {
                setShowApprovalsDrawer(true);
                void syncEscalations();
              }}
              onEscalationCreated={() => void syncEscalations()}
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
        </div>
      </main>

      <ApprovalsDrawer
        open={showApprovalsDrawer}
        companyName={state.companyName}
        cards={state.cards}
        data={escalationsData}
        resolving={resolvingEscalation}
        unfreezingCardId={unfreezingCardId}
        onClose={() => setShowApprovalsDrawer(false)}
        onResolve={handleResolveEscalation}
        onUnfreezeCard={handleUnfreezeCard}
      />

      {showResetModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-workspace-modal-title"
        >
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h2 id="reset-workspace-modal-title" className="modal-title">
                Reset Current Workspace?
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
                This clears local history only for{" "}
                <strong style={{ color: "#1A1918" }}>
                  {state.companyName}
                </strong>{" "}
                and generates a fresh isolated Stellar Testnet treasury for this
                workspace. Other workspaces and wallet sessions remain
                completely unaffected, and settled transactions stay permanently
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
                onClick={() => void handleResetWorkspace()}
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
          <div>
            <div>{toast.message}</div>
            {toast.action && (
              <a
                href={toast.action.url}
                target="_blank"
                rel="noreferrer"
                className="toast-link"
              >
                <span>{toast.action.label}</span>
                <ExternalLink size={12} />
              </a>
            )}
          </div>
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
