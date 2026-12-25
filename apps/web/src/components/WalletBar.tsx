import { useState } from "react";
import { Loader2, LogOut, Wallet } from "lucide-react";
import { isConnected, requestAccess } from "@stellar/varial-sdk";
import {
  fetchHorizonTestnetBalance,
  formatXlm,
  shortAddress,
} from "../api";

export interface ToastAction {
  label: string;
  url: string;
}

interface WalletBarProps {
  treasuryBalanceXlm: number;
  ownerAddress: string;
  onNotify: (
    kind: "success" | "error",
    message: string,
    action?: ToastAction,
  ) => void;
}

interface ConnectedWallet {
  address: string;
  balanceXlm: number;
}

function extractWalletError(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) {
      return msg;
    }
  }
  return fallback;
}

export function WalletBar({
  treasuryBalanceXlm,
  ownerAddress,
  onNotify,
}: WalletBarProps) {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);

  async function handleConnect() {
    setConnecting(true);
    try {
      const connection = await isConnected();
      if (!connection || !connection.isConnected) {
        onNotify(
          "error",
          "Varial / Freighter wallet extension was not detected in this browser. Your 1-Click Funded Sandbox Treasury remains fully active.",
          { label: "Install Varial Wallet", url: "https://varialwallet.com" },
        );
        return;
      }

      const access = await requestAccess();
      if (access.error || !access.address) {
        onNotify(
          "error",
          extractWalletError(access.error, "Wallet connection was declined."),
        );
        return;
      }

      const balanceXlm = await fetchHorizonTestnetBalance(access.address);
      setWallet({ address: access.address, balanceXlm });
      onNotify(
        "success",
        `Connected Varial / Freighter wallet (${shortAddress(access.address)}).`,
      );
    } catch {
      onNotify(
        "error",
        "Could not reach Varial / Freighter extension. You can install it at varialwallet.com — Sandbox Treasury stays 100% usable.",
        { label: "Visit varialwallet.com", url: "https://varialwallet.com" },
      );
    } finally {
      setConnecting(false);
    }
  }

  function handleDisconnect() {
    setWallet(null);
    onNotify(
      "success",
      "Disconnected browser wallet. Continuing with Sandbox Treasury.",
    );
  }

  return (
    <div className="top-utility-bar">
      <div className="wallet-pill" title={`Sandbox Treasury Owner: ${ownerAddress}`}>
        <span className="contract-pill-dot" />
        <span style={{ fontWeight: 600, color: "#1A1918" }}>
          Sandbox Treasury
        </span>
        <span style={{ color: "#D5CFC4" }}>·</span>
        <span className="tabular" style={{ fontWeight: 600 }}>
          {formatXlm(treasuryBalanceXlm)}
        </span>
      </div>

      {wallet ? (
        <div className="wallet-pill wallet-pill-connected">
          <Wallet size={13} color="#2E6F40" />
          <span className="mono" style={{ fontWeight: 600, color: "#1A1918" }}>
            {shortAddress(wallet.address)}
          </span>
          <span style={{ color: "#C5E2CE" }}>·</span>
          <span className="tabular" style={{ color: "#2E6F40", fontWeight: 600 }}>
            {formatXlm(wallet.balanceXlm)}
          </span>
          <button
            type="button"
            className="wallet-disconnect-btn"
            onClick={handleDisconnect}
            title="Disconnect wallet"
            aria-label="Disconnect Varial / Freighter wallet"
          >
            <LogOut size={12} />
            <span>Disconnect</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={connecting}
          onClick={() => void handleConnect()}
        >
          {connecting ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Wallet size={13} />
          )}
          <span>
            {connecting ? "Connecting..." : "Connect Varial / Freighter"}
          </span>
        </button>
      )}
    </div>
  );
}
