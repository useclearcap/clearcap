import { useEffect, useState } from "react";
import { Loader2, LogOut, ShieldAlert, ShieldCheck, Wallet } from "lucide-react";
import { fetchHorizonTestnetBalance, formatXlm, shortAddress } from "../api";

export interface ToastAction {
  label: string;
  url: string;
}

interface WalletBarProps {
  companyName: string;
  treasuryBalanceXlm: number;
  ownerAddress: string;
  connectedWalletAddress: string | null;
  connectingWallet: boolean;
  switchingWorkspace: boolean;
  pendingEscalationsCount: number;
  telegramConnected: boolean;
  onOpenApprovals: () => void;
  onConnectWallet: () => Promise<void>;
  onDisconnectWallet: () => Promise<void>;
}

export function WalletBar({
  companyName,
  treasuryBalanceXlm,
  ownerAddress,
  connectedWalletAddress,
  connectingWallet,
  switchingWorkspace,
  pendingEscalationsCount,
  telegramConnected,
  onOpenApprovals,
  onConnectWallet,
  onDisconnectWallet,
}: WalletBarProps) {
  const [walletBalanceXlm, setWalletBalanceXlm] = useState<number | null>(null);

  useEffect(() => {
    if (!connectedWalletAddress) {
      setWalletBalanceXlm(null);
      return;
    }

    let cancelled = false;
    void fetchHorizonTestnetBalance(connectedWalletAddress).then((bal) => {
      if (!cancelled) {
        setWalletBalanceXlm(bal);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [connectedWalletAddress]);

  const busy = connectingWallet || switchingWorkspace;

  return (
    <div className="top-utility-bar">
      <button
        type="button"
        className={`guard-trigger-btn ${
          pendingEscalationsCount > 0 ? "has-pending" : ""
        }`}
        onClick={onOpenApprovals}
      >
        {pendingEscalationsCount > 0 ? (
          <>
            <span className="guard-live-dot" aria-hidden="true" />
            <ShieldAlert size={13} color="#C85228" />
            <span>Guard &amp; Approvals</span>
            <span className="guard-pending-badge tabular">
              {pendingEscalationsCount}{" "}
              {pendingEscalationsCount === 1
                ? "Pending Approval"
                : "Pending Approvals"}
            </span>
          </>
        ) : (
          <>
            <ShieldCheck
              size={13}
              color={telegramConnected ? "#2E6F40" : "#6E6A63"}
            />
            <span>Guard &amp; Approvals</span>
            {telegramConnected && (
              <span
                className="contract-pill-dot"
                title="Telegram Guard Connected"
              />
            )}
          </>
        )}
      </button>

      <div
        className="wallet-pill"
        title={`On-Chain Treasury Vault Owner: ${ownerAddress}`}
      >
        <span className="contract-pill-dot" />
        <span style={{ fontWeight: 600, color: "#1A1918" }}>
          {companyName}
        </span>
        <span style={{ color: "#D5CFC4" }}>·</span>
        <span className="tabular" style={{ fontWeight: 600 }}>
          {formatXlm(treasuryBalanceXlm)}
        </span>
      </div>

      {connectedWalletAddress ? (
        <div className="wallet-pill wallet-pill-connected">
          <Wallet size={13} color="#2E6F40" />
          <span className="mono" style={{ fontWeight: 600, color: "#1A1918" }}>
            {shortAddress(connectedWalletAddress)}
          </span>
          {walletBalanceXlm !== null && (
            <>
              <span style={{ color: "#C5E2CE" }}>·</span>
              <span
                className="tabular"
                style={{ color: "#2E6F40", fontWeight: 600 }}
              >
                {formatXlm(walletBalanceXlm)}
              </span>
            </>
          )}
          <button
            type="button"
            className="wallet-disconnect-btn"
            disabled={busy}
            onClick={() => void onDisconnectWallet()}
            title="Disconnect wallet and return to browser workspace"
            aria-label="Disconnect Varial / Freighter wallet"
          >
            {switchingWorkspace ? (
              <Loader2 size={12} className="spin" />
            ) : (
              <LogOut size={12} />
            )}
            <span>Disconnect</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => void onConnectWallet()}
        >
          {busy ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Wallet size={13} />
          )}
          <span>
            {connectingWallet
              ? "Connecting..."
              : switchingWorkspace
                ? "Switching..."
                : "Connect Varial / Freighter"}
          </span>
        </button>
      )}
    </div>
  );
}
