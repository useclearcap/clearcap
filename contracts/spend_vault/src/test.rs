#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{vec, Address, Env, String};

fn setup_env() -> (
    Env,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(10_000);

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let worker = Address::generate(&env);

    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let token_admin = token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&owner, &10_000_0000000);

    let vault_id = env.register(SpendVault, ());

    (env, vault_id, token_id, owner, agent, merchant, worker)
}

#[test]
fn test_deposit_issue_and_valid_spend_creates_receipt() {
    let (env, vault_id, token_id, owner, agent, merchant, _worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);
    assert_eq!(
        client.get_treasury_balance(&owner, &token_id),
        1_000_0000000
    );
    assert_eq!(token_client.balance(&vault_id), 1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Research Agent Card"),
        &token_id,
        &100_0000000,
        &300_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 30),
    );
    assert_eq!(card_id, 1);

    let memo = String::from_str(&env, "x402 market data query");
    let receipt_id = client.spend(&card_id, &merchant, &45_0000000, &memo);
    assert_eq!(receipt_id, 1);

    assert_eq!(token_client.balance(&merchant), 45_0000000);
    assert_eq!(client.get_treasury_balance(&owner, &token_id), 955_0000000);

    let card = client.get_card(&card_id);
    assert_eq!(card.spent_today, 45_0000000);
    assert_eq!(card.total_spent, 45_0000000);
    assert!(!card.frozen);

    let receipt = client.get_receipt(&receipt_id);
    assert_eq!(receipt.id, 1);
    assert_eq!(receipt.card_id, card_id);
    assert_eq!(receipt.merchant, merchant);
    assert_eq!(receipt.amount, 45_0000000);
    assert_eq!(receipt.memo, memo);
    assert_eq!(receipt.kind, ReceiptKind::DirectSpend);
    assert_eq!(receipt.timestamp, 10_000);
    assert_eq!(client.get_counts(), (1, 0, 1));

    // Also verify owner can withdraw remaining treasury funds.
    client.withdraw_treasury(&owner, &token_id, &55_0000000);
    assert_eq!(client.get_treasury_balance(&owner, &token_id), 900_0000000);
}

#[test]
fn test_blocks_spend_exceeding_per_tx_limit() {
    let (env, vault_id, token_id, owner, agent, merchant, _worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Strict Per-Tx Card"),
        &token_id,
        &50_0000000,
        &200_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 7),
    );

    let res = client.try_spend(
        &card_id,
        &merchant,
        &51_0000000,
        &String::from_str(&env, "oversized invoice"),
    );
    assert_eq!(res, Err(Ok(VaultError::ExceedsPerTxLimit)));
    assert_eq!(token_client.balance(&merchant), 0);
    assert_eq!(
        client.get_treasury_balance(&owner, &token_id),
        1_000_0000000
    );
}

#[test]
fn test_blocks_spend_exceeding_daily_limit_and_resets_after_24h() {
    let (env, vault_id, token_id, owner, agent, merchant, _worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Daily Cap Card"),
        &token_id,
        &60_0000000,
        &100_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 7),
    );

    // First spend of 60 succeeds (60 / 100 daily used).
    client.spend(
        &card_id,
        &merchant,
        &60_0000000,
        &String::from_str(&env, "batch 1"),
    );

    // Second spend of 50 exceeds the 100 daily limit (60 + 50 > 100).
    let blocked = client.try_spend(
        &card_id,
        &merchant,
        &50_0000000,
        &String::from_str(&env, "batch 2 over cap"),
    );
    assert_eq!(blocked, Err(Ok(VaultError::ExceedsDailyLimit)));

    // Spend of 40 hits the exact 100 daily limit.
    client.spend(
        &card_id,
        &merchant,
        &40_0000000,
        &String::from_str(&env, "batch 2 exact cap"),
    );

    // Advance ledger by 24 hours to reset rolling daily window.
    let next_day = 10_000 + SECONDS_PER_DAY;
    env.ledger().set_timestamp(next_day);

    client.spend(
        &card_id,
        &merchant,
        &60_0000000,
        &String::from_str(&env, "day 2 batch 1"),
    );

    let card = client.get_card(&card_id);
    assert_eq!(card.spent_today, 60_0000000);
    assert_eq!(card.total_spent, 160_0000000);
    assert_eq!(card.window_start, next_day);
    assert_eq!(token_client.balance(&merchant), 160_0000000);
}

#[test]
fn test_blocks_unapproved_merchant_when_allowlist_set() {
    let (env, vault_id, token_id, owner, agent, approved_merchant, _worker) = setup_env();
    let rogue_merchant = Address::generate(&env);
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let allowlist = vec![&env, approved_merchant.clone()];
    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Allowlisted API Card"),
        &token_id,
        &100_0000000,
        &500_0000000,
        &allowlist,
        &(10_000 + SECONDS_PER_DAY * 30),
    );

    let blocked = client.try_spend(
        &card_id,
        &rogue_merchant,
        &25_0000000,
        &String::from_str(&env, "unverified endpoint"),
    );
    assert_eq!(blocked, Err(Ok(VaultError::MerchantNotAllowed)));
    assert_eq!(token_client.balance(&rogue_merchant), 0);

    // Approved merchant succeeds.
    client.spend(
        &card_id,
        &approved_merchant,
        &25_0000000,
        &String::from_str(&env, "verified endpoint"),
    );
    assert_eq!(token_client.balance(&approved_merchant), 25_0000000);
}

#[test]
fn test_kill_switch_freeze_blocks_spend() {
    let (env, vault_id, token_id, owner, agent, merchant, _worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Kill Switch Card"),
        &token_id,
        &100_0000000,
        &500_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 30),
    );

    // Trigger 1-click kill switch.
    client.set_card_frozen(&owner, &card_id, &true);
    assert!(client.get_card(&card_id).frozen);

    let blocked = client.try_spend(
        &card_id,
        &merchant,
        &10_0000000,
        &String::from_str(&env, "spend while frozen"),
    );
    assert_eq!(blocked, Err(Ok(VaultError::CardFrozen)));
    assert_eq!(token_client.balance(&merchant), 0);

    // Unfreeze restores spend ability.
    client.set_card_frozen(&owner, &card_id, &false);
    client.spend(
        &card_id,
        &merchant,
        &10_0000000,
        &String::from_str(&env, "spend after unfreeze"),
    );
    assert_eq!(token_client.balance(&merchant), 10_0000000);
}

#[test]
fn test_agent_escrow_full_hire_submit_and_approve_payout() {
    let (env, vault_id, token_id, owner, agent, _merchant, worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Autonomous Hiring Card"),
        &token_id,
        &200_0000000,
        &500_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 30),
    );

    let task_desc = String::from_str(&env, "Audit Soroban contract invariants");
    let escrow_id = client.create_escrow(&card_id, &worker, &150_0000000, &task_desc);
    assert_eq!(escrow_id, 1);

    // Funds are deducted from treasury and held in contract escrow.
    assert_eq!(client.get_treasury_balance(&owner, &token_id), 850_0000000);
    assert_eq!(token_client.balance(&worker), 0);

    let escrow = client.get_escrow(&escrow_id);
    assert_eq!(escrow.status, EscrowStatus::Funded);
    assert_eq!(escrow.owner, owner);
    assert_eq!(escrow.hirer, agent);
    assert_eq!(escrow.worker, worker);

    // Worker submits deliverable.
    let deliverable = String::from_str(&env, "ipfs://bafy-audit-report-v1");
    client.submit_deliverable(&escrow_id, &deliverable);

    let submitted = client.get_escrow(&escrow_id);
    assert_eq!(submitted.status, EscrowStatus::Submitted);
    assert_eq!(submitted.deliverable, deliverable);

    // Hirer approves escrow and releases payout to worker.
    let receipt_id = client.approve_escrow(&escrow_id, &agent);
    assert_eq!(receipt_id, 1);
    assert_eq!(token_client.balance(&worker), 150_0000000);

    let released = client.get_escrow(&escrow_id);
    assert_eq!(released.status, EscrowStatus::Released);

    let receipt = client.get_receipt(&receipt_id);
    assert_eq!(receipt.kind, ReceiptKind::EscrowPayout);
    assert_eq!(receipt.merchant, worker);
    assert_eq!(receipt.amount, 150_0000000);
    assert_eq!(receipt.memo, task_desc);
    assert_eq!(client.get_counts(), (1, 1, 1));
}

#[test]
fn test_agent_escrow_dispute_clawback_returns_funds_to_treasury() {
    let (env, vault_id, token_id, owner, agent, _merchant, worker) = setup_env();
    let client = SpendVaultClient::new(&env, &vault_id);
    let token_client = token::TokenClient::new(&env, &token_id);

    client.deposit_treasury(&owner, &token_id, &1_000_0000000);

    let card_id = client.issue_card(
        &owner,
        &agent,
        &String::from_str(&env, "Escrow Protected Card"),
        &token_id,
        &250_0000000,
        &500_0000000,
        &Vec::new(&env),
        &(10_000 + SECONDS_PER_DAY * 30),
    );

    let escrow_id = client.create_escrow(
        &card_id,
        &worker,
        &200_0000000,
        &String::from_str(&env, "Generate Q4 risk report"),
    );
    assert_eq!(client.get_treasury_balance(&owner, &token_id), 800_0000000);
    assert_eq!(token_client.balance(&worker), 0);

    // Worker submits an unsatisfactory deliverable.
    client.submit_deliverable(
        &escrow_id,
        &String::from_str(&env, "incomplete placeholder output"),
    );

    // Treasury owner disputes and claws back funds to treasury.
    client.dispute_and_refund(&escrow_id, &owner);

    let refunded = client.get_escrow(&escrow_id);
    assert_eq!(refunded.status, EscrowStatus::Refunded);
    assert_eq!(
        client.get_treasury_balance(&owner, &token_id),
        1_000_0000000
    );
    assert_eq!(token_client.balance(&worker), 0);

    // Subsequent approval attempt must fail because escrow is already refunded.
    let res = client.try_approve_escrow(&escrow_id, &agent);
    assert_eq!(res, Err(Ok(VaultError::InvalidEscrowStatus)));
}
