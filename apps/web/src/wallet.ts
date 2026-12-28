import { isConnected, requestAccess } from "@stellar/varial-sdk";
import { fetchHorizonTestnetBalance } from "./api";

export type WalletConnectResult =
  | {
      ok: true;
      address: string;
      balanceXlm: number;
    }
  | {
      ok: false;
      message: string;
      action?: { label: string; url: string };
    };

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

export async function connectVarialWallet(): Promise<WalletConnectResult> {
  try {
    const connection = await isConnected();
    if (!connection || !connection.isConnected) {
      return {
        ok: false,
        message:
          "Varial / Freighter wallet extension was not detected in this browser. You can still launch an isolated browser workspace in 1 click.",
        action: {
          label: "Install Varial Wallet",
          url: "https://varialwallet.com",
        },
      };
    }

    const access = await requestAccess();
    if (access.error || !access.address) {
      return {
        ok: false,
        message: extractWalletError(
          access.error,
          "Wallet connection was declined.",
        ),
      };
    }

    const balanceXlm = await fetchHorizonTestnetBalance(access.address);
    return {
      ok: true,
      address: access.address,
      balanceXlm,
    };
  } catch {
    return {
      ok: false,
      message:
        "Could not reach Varial / Freighter extension. You can install it at varialwallet.com or continue with an isolated browser workspace.",
      action: {
        label: "Visit varialwallet.com",
        url: "https://varialwallet.com",
      },
    };
  }
}
