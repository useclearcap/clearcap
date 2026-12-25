import { useState, type FormEvent } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CreditCard,
  ExternalLink,
  Flame,
  Loader2,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Snowflake,
  Unlock,
  Wallet,
  X,
} from "lucide-react";
import {
  depositTreasury,
  formatExpiryDate,
  formatXlm,
  issueCard,
  shortAddress,
  stellarExpertTxUrl,
  toggleCardFreeze,
  updateCardPolicy,
  withdrawTreasury,
} from "../api";
import type { SpendCard, WorkspaceStateResponse } from "../types";

interface CardsTreasuryTabProps {
  state: WorkspaceStateResponse;
  onStateChange: (next: WorkspaceStateResponse) => void;
  onNotify: (kind: "success" | "error", message: string) => void;
}

export function CardsTreasuryTab({
  state,
  onStateChange,
  onNotify,
}: CardsTreasuryTabProps) {
  const [treasuryAmount, setTreasuryAmount] = useState("10");
  const [treasuryBusy, setTreasuryBusy] = useState<"deposit" | "withdraw" | null>(
    null,
  );
  const [freezingCardId, setFreezingCardId] = useState<number | null>(null);

  // Issue Spend Card modal state
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [cardLabel, setCardLabel] = useState("");
  const [perTxLimit, setPerTxLimit] = useState("1.50");
  const [dailyLimit, setDailyLimit] = useState("5.00");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [selectedVendors, setSelectedVendors] = useState<string[]>([
    "cloudcompute",
    "marketdata",
  ]);
  const [issuing, setIssuing] = useState(false);

  // Edit Card Policy modal state
  const [editingCard, setEditingCard] = useState<SpendCard | null>(null);
  const [editPerTxLimit, setEditPerTxLimit] = useState("1.00");
  const [editDailyLimit, setEditDailyLimit] = useState("3.00");
  const [editExpiresInDays, setEditExpiresInDays] = useState("30");
  const [editVendors, setEditVendors] = useState<string[]>([]);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);

  const vendorNameMap = new Map<string, string>(
    state.vendors.map((v) => [v.id, v.name]),
  );

  async function handleTreasuryAction(action: "deposit" | "withdraw") {
    const num = Number.parseFloat(treasuryAmount);
    if (!Number.isFinite(num) || num <= 0) {
      onNotify("error", "Enter a valid positive XLM amount.");
      return;
    }
    setTreasuryBusy(action);
    try {
      const res =
        action === "deposit"
          ? await depositTreasury(num)
          : await withdrawTreasury(num);
      onStateChange(res.state);
      onNotify(
        "success",
        action === "deposit"
          ? `Deposited ${formatXlm(num)} into Treasury Balance.`
          : `Withdrew ${formatXlm(num)} back to Company Owner Wallet.`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Treasury update failed.",
      );
    } finally {
      setTreasuryBusy(null);
    }
  }

  async function handleToggleFreeze(cardId: number, nextFrozen: boolean) {
    setFreezingCardId(cardId);
    try {
      const res = await toggleCardFreeze(cardId, nextFrozen);
      onStateChange(res.state);
      onNotify(
        "success",
        nextFrozen
          ? `Card #${cardId} frozen on-chain. All future charges will be blocked.`
          : `Card #${cardId} unfrozen and active again.`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Could not update card status.",
      );
    } finally {
      setFreezingCardId(null);
    }
  }

  function handleVendorCheckbox(vendorId: string) {
    setSelectedVendors((prev) =>
      prev.includes(vendorId)
        ? prev.filter((id) => id !== vendorId)
        : [...prev, vendorId],
    );
  }

  function openEditPolicy(card: SpendCard) {
    const remainingDays = Math.max(
      1,
      Math.ceil((card.expiresAt - Math.floor(Date.now() / 1000)) / 86_400),
    );
    setEditingCard(card);
    setEditPerTxLimit(card.perTxLimitXlm.toFixed(2));
    setEditDailyLimit(card.dailyLimitXlm.toFixed(2));
    setEditExpiresInDays(String(remainingDays));
    setEditVendors([...card.allowedVendorIds]);
  }

  function handleEditVendorCheckbox(vendorId: string) {
    setEditVendors((prev) =>
      prev.includes(vendorId)
        ? prev.filter((id) => id !== vendorId)
        : [...prev, vendorId],
    );
  }

  async function handleUpdatePolicySubmit(e: FormEvent) {
    e.preventDefault();
    if (!editingCard) return;

    const perTx = Number.parseFloat(editPerTxLimit);
    const daily = Number.parseFloat(editDailyLimit);
    const days = Number.parseInt(editExpiresInDays, 10);

    if (
      !Number.isFinite(perTx) ||
      perTx <= 0 ||
      !Number.isFinite(daily) ||
      daily < perTx
    ) {
      onNotify(
        "error",
        "Daily limit must be greater than or equal to the per-transaction limit.",
      );
      return;
    }

    setUpdatingPolicy(true);
    try {
      const res = await updateCardPolicy(editingCard.id, {
        perTxLimitXlm: perTx,
        dailyLimitXlm: daily,
        allowedVendorIds: editVendors,
        expiresInDays: Number.isFinite(days) && days > 0 ? days : undefined,
      });
      onStateChange(res.state);
      const updatedLabel = editingCard.label;
      setEditingCard(null);
      onNotify(
        "success",
        `Updated on-chain spend policy for "${updatedLabel}".`,
      );
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Failed to update card policy.",
      );
    } finally {
      setUpdatingPolicy(false);
    }
  }

  async function handleIssueSubmit(e: FormEvent) {
    e.preventDefault();
    const perTx = Number.parseFloat(perTxLimit);
    const daily = Number.parseFloat(dailyLimit);
    const days = Number.parseInt(expiresInDays, 10);

    if (!cardLabel.trim()) {
      onNotify("error", "Please enter a name for the Spend Card.");
      return;
    }
    if (!Number.isFinite(perTx) || perTx <= 0 || !Number.isFinite(daily) || daily < perTx) {
      onNotify(
        "error",
        "Daily limit must be greater than or equal to the per-transaction limit.",
      );
      return;
    }

    setIssuing(true);
    try {
      const res = await issueCard({
        label: cardLabel.trim(),
        perTxLimitXlm: perTx,
        dailyLimitXlm: daily,
        allowedVendorIds: selectedVendors,
        expiresInDays: Number.isFinite(days) && days > 0 ? days : 30,
      });
      onStateChange(res.state);
      setShowIssueModal(false);
      setCardLabel("");
      onNotify("success", `Issued Spend Card "${cardLabel.trim()}" on-chain.`);
    } catch (err) {
      onNotify(
        "error",
        err instanceof Error ? err.message : "Failed to issue Spend Card.",
      );
    } finally {
      setIssuing(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Cards &amp; Treasury</h1>
          <p className="page-subtitle">
            Manage company treasury liquidity, issue policy-bound Spend Cards,
            and trigger instant kill switches.
          </p>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowIssueModal(true)}
          >
            <Plus size={16} />
            <span>Issue Spend Card</span>
          </button>
        </div>
      </div>

      {/* 4 KPI Metric Cards */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>Treasury Balance</span>
            <Wallet size={15} color="#6E6A63" />
          </div>
          <div className="kpi-value tabular">
            {formatXlm(state.kpis.treasuryBalanceXlm)}
          </div>
          <div className="kpi-meta tabular">
            Owner Wallet: {formatXlm(state.ownerWalletXlm)}
          </div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-label">
            <span>Active Cards</span>
            <CreditCard size={15} color="#6E6A63" />
          </div>
          <div className="kpi-value tabular">
            {state.kpis.activeCardsCount}
            <span
              style={{
                fontSize: 15,
                fontWeight: 500,
                color: "#989289",
                marginLeft: 4,
              }}
            >
              / {state.kpis.totalCardsCount}
            </span>
          </div>
          <div className="kpi-meta">Scoped per-agent spending policies</div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-label">
            <span>Total Settled</span>
            <Flame size={15} color="#2E6F40" />
          </div>
          <div className="kpi-value tabular" style={{ color: "#2E6F40" }}>
            {formatXlm(state.kpis.totalSettledXlm)}
          </div>
          <div className="kpi-meta tabular">
            In Escrow: {formatXlm(state.kpis.lockedEscrowXlm)}
          </div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-label">
            <span>Fraud Attempts Blocked</span>
            <ShieldAlert size={15} color="#B42318" />
          </div>
          <div className="kpi-value tabular" style={{ color: "#B42318" }}>
            {state.kpis.fraudBlockedCount}
          </div>
          <div className="kpi-meta tabular">
            Protected: {formatXlm(state.kpis.fraudSavedXlm)}
          </div>
        </div>
      </div>

      {/* Inline Treasury Deposit / Withdraw Bar */}
      <div className="card treasury-bar">
        <div className="treasury-bar-info">
          <div className="treasury-bar-title">Treasury Liquidity Controls</div>
          <div className="treasury-bar-sub">
            Move XLM between your company owner wallet (
            <span className="mono">{shortAddress(state.ownerAddress)}</span>) and
            the Clearcap Treasury Vault.
          </div>
        </div>

        <div className="treasury-bar-form">
          <input
            type="number"
            min="0.1"
            step="0.5"
            className="input input-sm tabular"
            value={treasuryAmount}
            onChange={(e) => setTreasuryAmount(e.target.value)}
            aria-label="Treasury XLM amount"
          />
          <span style={{ fontSize: 13, color: "#6E6A63", fontWeight: 500 }}>
            XLM
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={treasuryBusy !== null}
            onClick={() => handleTreasuryAction("deposit")}
          >
            {treasuryBusy === "deposit" ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <ArrowDownLeft size={14} />
            )}
            <span>+ Deposit</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={treasuryBusy !== null}
            onClick={() => handleTreasuryAction("withdraw")}
          >
            {treasuryBusy === "withdraw" ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <ArrowUpRight size={14} />
            )}
            <span>Withdraw</span>
          </button>
        </div>
      </div>

      {/* Spend Card Grid */}
      <div className="section-heading">
        <span>Issued Spend Cards ({state.cards.length})</span>
      </div>

      {state.cards.length === 0 ? (
        <div className="card empty-state">
          No Spend Cards issued yet. Click <strong>+ Issue Spend Card</strong> to
          create one.
        </div>
      ) : (
        <div className="cards-grid">
          {state.cards.map((card) => {
            const pct =
              card.dailyLimitXlm > 0
                ? Math.min(100, (card.spentTodayXlm / card.dailyLimitXlm) * 100)
                : 0;
            const isFreezing = freezingCardId === card.id;

            return (
              <div
                key={card.id}
                className={`card spend-card ${card.frozen ? "frozen" : ""}`}
              >
                <div className="spend-card-top">
                  <div className="spend-card-header">
                    <div>
                      <div className="spend-card-title">{card.label}</div>
                      <div className="spend-card-id mono">
                        Card #{card.id} · {shortAddress(card.spenderPublicKey)}
                      </div>
                    </div>

                    <span
                      className={`badge ${
                        card.frozen ? "badge-crimson" : "badge-forest"
                      }`}
                    >
                      {card.frozen ? "Frozen" : "Active"}
                    </span>
                  </div>
                </div>

                <div className="spend-card-body">
                  <div>
                    <div className="budget-meter-header">
                      <span style={{ color: "#6E6A63", fontWeight: 500 }}>
                        24h Daily Limit Usage
                      </span>
                      <span className="tabular" style={{ fontWeight: 600 }}>
                        {formatXlm(card.spentTodayXlm)} /{" "}
                        {formatXlm(card.dailyLimitXlm)}
                      </span>
                    </div>
                    <div className="budget-track">
                      <div
                        className={`budget-fill ${
                          card.frozen ? "frozen" : pct >= 80 ? "warn" : ""
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  <div className="card-stats-row">
                    <div>
                      <div className="card-stat-label">Per-Tx Cap</div>
                      <div className="card-stat-val tabular">
                        {formatXlm(card.perTxLimitXlm)}
                      </div>
                    </div>
                    <div>
                      <div className="card-stat-label">Expires</div>
                      <div className="card-stat-val">
                        {formatExpiryDate(card.expiresAt)}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div
                      className="card-stat-label"
                      style={{ marginBottom: 6 }}
                    >
                      Approved Vendors
                    </div>
                    <div className="vendor-chips">
                      {card.allowedVendorIds.length === 0 ? (
                        <span className="vendor-chip">
                          Any Vendor (No Allowlist)
                        </span>
                      ) : (
                        card.allowedVendorIds.map((vid) => (
                          <span key={vid} className="vendor-chip">
                            {vendorNameMap.get(vid) ?? vid}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="spend-card-footer">
                    {card.issuedTxHash ? (
                      <a
                        href={stellarExpertTxUrl(card.issuedTxHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="expert-link"
                      >
                        <span>Issued Tx</span>
                        <ExternalLink size={12} />
                      </a>
                    ) : (
                      <span />
                    )}

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => openEditPolicy(card)}
                      >
                        <SlidersHorizontal size={13} />
                        <span>Edit Policy</span>
                      </button>

                      <button
                        type="button"
                        className={`btn btn-sm ${
                          card.frozen ? "btn-forest" : "btn-crimson-outline"
                        }`}
                        disabled={isFreezing}
                        onClick={() => handleToggleFreeze(card.id, !card.frozen)}
                      >
                        {isFreezing ? (
                          <Loader2 size={14} className="spin" />
                        ) : card.frozen ? (
                          <Unlock size={14} />
                        ) : (
                          <Snowflake size={14} />
                        )}
                        <span>
                          {card.frozen ? "Unfreeze Card" : "Freeze Card"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Issue Spend Card Modal */}
      {showIssueModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="issue-card-modal-title"
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 id="issue-card-modal-title" className="modal-title">
                Issue Spend Card
              </h2>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => !issuing && setShowIssueModal(false)}
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleIssueSubmit}>
              <div className="modal-body">
                <div className="field-group">
                  <label className="field-label" htmlFor="card-label">
                    Card Name
                  </label>
                  <input
                    id="card-label"
                    type="text"
                    className="input"
                    placeholder="e.g., Procurement Agent — Q4"
                    value={cardLabel}
                    onChange={(e) => setCardLabel(e.target.value)}
                    required
                  />
                </div>

                <div className="field-row">
                  <div className="field-group">
                    <label className="field-label" htmlFor="per-tx-limit">
                      Per-Tx Limit (XLM)
                    </label>
                    <input
                      id="per-tx-limit"
                      type="number"
                      min="0.05"
                      step="0.1"
                      className="input tabular"
                      value={perTxLimit}
                      onChange={(e) => setPerTxLimit(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="daily-limit">
                      Daily Limit (XLM)
                    </label>
                    <input
                      id="daily-limit"
                      type="number"
                      min="0.05"
                      step="0.1"
                      className="input tabular"
                      value={dailyLimit}
                      onChange={(e) => setDailyLimit(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="expiry-days">
                    Card Expiry (Days)
                  </label>
                  <input
                    id="expiry-days"
                    type="number"
                    min="1"
                    max="365"
                    className="input tabular"
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(e.target.value)}
                    required
                  />
                </div>

                <div className="field-group" style={{ marginBottom: 0 }}>
                  <div className="field-label">Approved Vendors</div>
                  <div className="field-hint">
                    Leave all unchecked to allow any vendor, or restrict this
                    card to approved vendors only.
                  </div>
                  <div className="checkbox-list" style={{ marginTop: 6 }}>
                    {state.vendors.map((vendor) => (
                      <label key={vendor.id} className="checkbox-row">
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                            {vendor.name}
                          </div>
                          <div style={{ fontSize: 12, color: "#6E6A63" }}>
                            {vendor.category} · Default{" "}
                            {formatXlm(vendor.defaultPriceXlm)}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={selectedVendors.includes(vendor.id)}
                          onChange={() => handleVendorCheckbox(vendor.id)}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={issuing}
                  onClick={() => setShowIssueModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={issuing}
                >
                  {issuing ? (
                    <>
                      <Loader2 size={15} className="spin" />
                      <span>Issuing On-Chain...</span>
                    </>
                  ) : (
                    <span>Issue Spend Card</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Card Policy Modal */}
      {editingCard && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-policy-modal-title"
        >
          <div className="modal-card">
            <div className="modal-header">
              <h2 id="edit-policy-modal-title" className="modal-title">
                Edit Policy — {editingCard.label}
              </h2>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => !updatingPolicy && setEditingCard(null)}
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleUpdatePolicySubmit}>
              <div className="modal-body">
                <div className="field-row">
                  <div className="field-group">
                    <label className="field-label" htmlFor="edit-per-tx-limit">
                      Per-Tx Limit (XLM)
                    </label>
                    <input
                      id="edit-per-tx-limit"
                      type="number"
                      min="0.05"
                      step="0.1"
                      className="input tabular"
                      value={editPerTxLimit}
                      onChange={(e) => setEditPerTxLimit(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="edit-daily-limit">
                      Daily Limit (XLM)
                    </label>
                    <input
                      id="edit-daily-limit"
                      type="number"
                      min="0.05"
                      step="0.1"
                      className="input tabular"
                      value={editDailyLimit}
                      onChange={(e) => setEditDailyLimit(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="edit-expiry-days">
                    Expiry Window (Days from Today)
                  </label>
                  <input
                    id="edit-expiry-days"
                    type="number"
                    min="1"
                    max="365"
                    className="input tabular"
                    value={editExpiresInDays}
                    onChange={(e) => setEditExpiresInDays(e.target.value)}
                    required
                  />
                </div>

                <div className="field-group" style={{ marginBottom: 0 }}>
                  <div className="field-label">Approved Vendors</div>
                  <div className="field-hint">
                    Changes write directly to your Stellar spend vault policy on
                    confirmation.
                  </div>
                  <div className="checkbox-list" style={{ marginTop: 6 }}>
                    {state.vendors.map((vendor) => (
                      <label key={vendor.id} className="checkbox-row">
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                            {vendor.name}
                          </div>
                          <div style={{ fontSize: 12, color: "#6E6A63" }}>
                            {vendor.category} · Default{" "}
                            {formatXlm(vendor.defaultPriceXlm)}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={editVendors.includes(vendor.id)}
                          onChange={() => handleEditVendorCheckbox(vendor.id)}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={updatingPolicy}
                  onClick={() => setEditingCard(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={updatingPolicy}
                >
                  {updatingPolicy ? (
                    <>
                      <Loader2 size={15} className="spin" />
                      <span>Updating On-Chain...</span>
                    </>
                  ) : (
                    <span>Save Policy On-Chain</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
