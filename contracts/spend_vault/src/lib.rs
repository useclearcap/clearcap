#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
    String, Vec,
};

const SECONDS_PER_DAY: u64 = 86_400;
const INSTANCE_TTL_THRESHOLD: u32 = 17_280;
const INSTANCE_TTL_BUMP: u32 = 518_400;
const PERSISTENT_TTL_THRESHOLD: u32 = 17_280;
const PERSISTENT_TTL_BUMP: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    InvalidAmount = 1,
    InvalidLimits = 2,
    CardNotFound = 3,
    EscrowNotFound = 4,
    ReceiptNotFound = 5,
    Unauthorized = 6,
    CardFrozen = 7,
    CardExpired = 8,
    MerchantNotAllowed = 9,
    ExceedsPerTxLimit = 10,
    ExceedsDailyLimit = 11,
    InsufficientTreasury = 12,
    InvalidEscrowStatus = 13,
    Overflow = 14,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReceiptKind {
    DirectSpend,
    EscrowPayout,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub id: u64,
    pub card_id: u64,
    pub merchant: Address,
    pub amount: i128,
    pub memo: String,
    pub kind: ReceiptKind,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendCard {
    pub id: u64,
    pub owner: Address,
    pub spender: Address,
    pub label: String,
    pub token: Address,
    pub per_tx_limit: i128,
    pub daily_limit: i128,
    pub spent_today: i128,
    pub window_start: u64,
    pub total_spent: i128,
    pub allowed_merchants: Vec<Address>,
    pub expires_at: u64,
    pub frozen: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    Funded,
    Submitted,
    Released,
    Disputed,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskEscrow {
    pub id: u64,
    pub card_id: u64,
    pub owner: Address,
    pub hirer: Address,
    pub worker: Address,
    pub token: Address,
    pub amount: i128,
    pub task_desc: String,
    pub deliverable: String,
    pub status: EscrowStatus,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    TreasuryBalance(Address, Address),
    Card(u64),
    Escrow(u64),
    Receipt(u64),
    CardCount,
    EscrowCount,
    ReceiptCount,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CardIssued {
    #[topic]
    pub card_id: u64,
    #[topic]
    pub owner: Address,
    #[topic]
    pub spender: Address,
    pub token: Address,
    pub per_tx_limit: i128,
    pub daily_limit: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendSettled {
    #[topic]
    pub card_id: u64,
    #[topic]
    pub receipt_id: u64,
    #[topic]
    pub merchant: Address,
    pub amount: i128,
    pub memo: String,
    pub timestamp: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowCreated {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub card_id: u64,
    #[topic]
    pub worker: Address,
    pub hirer: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowReleased {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub card_id: u64,
    #[topic]
    pub worker: Address,
    pub receipt_id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRefunded {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub card_id: u64,
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

#[contract]
pub struct SpendVault;

#[contractimpl]
impl SpendVault {
    // -------------------------------------------------------------------------
    // 1. Treasury Vaults
    // -------------------------------------------------------------------------

    pub fn deposit_treasury(
        env: Env,
        owner: Address,
        token: Address,
        amount: i128,
    ) -> Result<(), VaultError> {
        owner.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        let token_client = token::TokenClient::new(&env, &token);
        token_client.transfer(&owner, &env.current_contract_address(), &amount);

        let key = DataKey::TreasuryBalance(owner, token);
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        let updated = current.checked_add(amount).ok_or(VaultError::Overflow)?;
        Self::set_persistent(&env, &key, &updated);
        Self::bump_instance(&env);

        Ok(())
    }

    pub fn withdraw_treasury(
        env: Env,
        owner: Address,
        token: Address,
        amount: i128,
    ) -> Result<(), VaultError> {
        owner.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        let key = DataKey::TreasuryBalance(owner.clone(), token.clone());
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if current < amount {
            return Err(VaultError::InsufficientTreasury);
        }

        let updated = current.checked_sub(amount).ok_or(VaultError::Overflow)?;
        Self::set_persistent(&env, &key, &updated);
        Self::bump_instance(&env);

        let token_client = token::TokenClient::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &owner, &amount);

        Ok(())
    }

    pub fn get_treasury_balance(env: Env, owner: Address, token: Address) -> i128 {
        let key = DataKey::TreasuryBalance(owner, token);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    // -------------------------------------------------------------------------
    // 2. Scoped Spend Cards
    // -------------------------------------------------------------------------

    pub fn issue_card(
        env: Env,
        owner: Address,
        spender: Address,
        label: String,
        token: Address,
        per_tx_limit: i128,
        daily_limit: i128,
        allowed_merchants: Vec<Address>,
        expires_at: u64,
    ) -> Result<u64, VaultError> {
        owner.require_auth();
        if per_tx_limit <= 0 || daily_limit <= 0 || per_tx_limit > daily_limit {
            return Err(VaultError::InvalidLimits);
        }

        let card_id = Self::next_id(&env, &DataKey::CardCount)?;
        let now = env.ledger().timestamp();

        let card = SpendCard {
            id: card_id,
            owner: owner.clone(),
            spender: spender.clone(),
            label,
            token: token.clone(),
            per_tx_limit,
            daily_limit,
            spent_today: 0,
            window_start: now,
            total_spent: 0,
            allowed_merchants,
            expires_at,
            frozen: false,
        };

        Self::set_persistent(&env, &DataKey::Card(card_id), &card);
        Self::bump_instance(&env);

        CardIssued {
            card_id,
            owner,
            spender,
            token,
            per_tx_limit,
            daily_limit,
            expires_at,
        }
        .publish(&env);

        Ok(card_id)
    }

    pub fn set_card_frozen(
        env: Env,
        owner: Address,
        card_id: u64,
        frozen: bool,
    ) -> Result<(), VaultError> {
        owner.require_auth();

        let key = DataKey::Card(card_id);
        let mut card: SpendCard = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::CardNotFound)?;

        if card.owner != owner {
            return Err(VaultError::Unauthorized);
        }

        card.frozen = frozen;
        Self::set_persistent(&env, &key, &card);
        Self::bump_instance(&env);

        Ok(())
    }

    pub fn update_card_policy(
        env: Env,
        owner: Address,
        card_id: u64,
        per_tx_limit: i128,
        daily_limit: i128,
        allowed_merchants: Vec<Address>,
        expires_at: u64,
    ) -> Result<(), VaultError> {
        owner.require_auth();
        if per_tx_limit <= 0 || daily_limit <= 0 || per_tx_limit > daily_limit {
            return Err(VaultError::InvalidLimits);
        }

        let key = DataKey::Card(card_id);
        let mut card: SpendCard = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::CardNotFound)?;

        if card.owner != owner {
            return Err(VaultError::Unauthorized);
        }

        card.per_tx_limit = per_tx_limit;
        card.daily_limit = daily_limit;
        card.allowed_merchants = allowed_merchants;
        card.expires_at = expires_at;

        Self::set_persistent(&env, &key, &card);
        Self::bump_instance(&env);

        Ok(())
    }

    pub fn spend(
        env: Env,
        card_id: u64,
        merchant: Address,
        amount: i128,
        memo: String,
    ) -> Result<u64, VaultError> {
        let card_key = DataKey::Card(card_id);
        let mut card: SpendCard = env
            .storage()
            .persistent()
            .get(&card_key)
            .ok_or(VaultError::CardNotFound)?;

        card.spender.require_auth();

        let now = Self::enforce_policy_and_debit(&env, &mut card, Some(&merchant), amount)?;
        Self::set_persistent(&env, &card_key, &card);

        let receipt_id = Self::next_id(&env, &DataKey::ReceiptCount)?;
        let receipt = Receipt {
            id: receipt_id,
            card_id,
            merchant: merchant.clone(),
            amount,
            memo: memo.clone(),
            kind: ReceiptKind::DirectSpend,
            timestamp: now,
        };
        Self::set_persistent(&env, &DataKey::Receipt(receipt_id), &receipt);
        Self::bump_instance(&env);

        let token_client = token::TokenClient::new(&env, &card.token);
        token_client.transfer(&env.current_contract_address(), &merchant, &amount);

        SpendSettled {
            card_id,
            receipt_id,
            merchant,
            amount,
            memo,
            timestamp: now,
        }
        .publish(&env);

        Ok(receipt_id)
    }

    // -------------------------------------------------------------------------
    // 3. Agent-to-Agent Task Escrow & Dispute Protection
    // -------------------------------------------------------------------------

    pub fn create_escrow(
        env: Env,
        card_id: u64,
        worker: Address,
        amount: i128,
        task_desc: String,
    ) -> Result<u64, VaultError> {
        let card_key = DataKey::Card(card_id);
        let mut card: SpendCard = env
            .storage()
            .persistent()
            .get(&card_key)
            .ok_or(VaultError::CardNotFound)?;

        card.spender.require_auth();

        let now = Self::enforce_policy_and_debit(&env, &mut card, None, amount)?;
        Self::set_persistent(&env, &card_key, &card);

        let escrow_id = Self::next_id(&env, &DataKey::EscrowCount)?;
        let escrow = TaskEscrow {
            id: escrow_id,
            card_id,
            owner: card.owner.clone(),
            hirer: card.spender.clone(),
            worker: worker.clone(),
            token: card.token.clone(),
            amount,
            task_desc,
            deliverable: String::from_str(&env, ""),
            status: EscrowStatus::Funded,
            created_at: now,
        };

        Self::set_persistent(&env, &DataKey::Escrow(escrow_id), &escrow);
        Self::bump_instance(&env);

        EscrowCreated {
            escrow_id,
            card_id,
            worker,
            hirer: card.spender,
            amount,
        }
        .publish(&env);

        Ok(escrow_id)
    }

    pub fn submit_deliverable(
        env: Env,
        escrow_id: u64,
        deliverable: String,
    ) -> Result<(), VaultError> {
        let key = DataKey::Escrow(escrow_id);
        let mut escrow: TaskEscrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::EscrowNotFound)?;

        escrow.worker.require_auth();

        if escrow.status != EscrowStatus::Funded {
            return Err(VaultError::InvalidEscrowStatus);
        }

        escrow.deliverable = deliverable;
        escrow.status = EscrowStatus::Submitted;

        Self::set_persistent(&env, &key, &escrow);
        Self::bump_instance(&env);

        Ok(())
    }

    pub fn approve_escrow(
        env: Env,
        escrow_id: u64,
        approver: Address,
    ) -> Result<u64, VaultError> {
        approver.require_auth();

        let key = DataKey::Escrow(escrow_id);
        let mut escrow: TaskEscrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::EscrowNotFound)?;

        if approver != escrow.hirer && approver != escrow.owner {
            return Err(VaultError::Unauthorized);
        }

        if escrow.status != EscrowStatus::Funded && escrow.status != EscrowStatus::Submitted {
            return Err(VaultError::InvalidEscrowStatus);
        }

        escrow.status = EscrowStatus::Released;
        Self::set_persistent(&env, &key, &escrow);

        let now = env.ledger().timestamp();
        let receipt_id = Self::next_id(&env, &DataKey::ReceiptCount)?;
        let receipt = Receipt {
            id: receipt_id,
            card_id: escrow.card_id,
            merchant: escrow.worker.clone(),
            amount: escrow.amount,
            memo: escrow.task_desc.clone(),
            kind: ReceiptKind::EscrowPayout,
            timestamp: now,
        };
        Self::set_persistent(&env, &DataKey::Receipt(receipt_id), &receipt);
        Self::bump_instance(&env);

        let token_client = token::TokenClient::new(&env, &escrow.token);
        token_client.transfer(
            &env.current_contract_address(),
            &escrow.worker,
            &escrow.amount,
        );

        EscrowReleased {
            escrow_id,
            card_id: escrow.card_id,
            worker: escrow.worker,
            receipt_id,
            amount: escrow.amount,
        }
        .publish(&env);

        Ok(receipt_id)
    }

    pub fn dispute_and_refund(
        env: Env,
        escrow_id: u64,
        caller: Address,
    ) -> Result<(), VaultError> {
        caller.require_auth();

        let key = DataKey::Escrow(escrow_id);
        let mut escrow: TaskEscrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::EscrowNotFound)?;

        if caller != escrow.owner && caller != escrow.hirer {
            return Err(VaultError::Unauthorized);
        }

        if escrow.status != EscrowStatus::Funded && escrow.status != EscrowStatus::Submitted {
            return Err(VaultError::InvalidEscrowStatus);
        }

        escrow.status = EscrowStatus::Refunded;
        Self::set_persistent(&env, &key, &escrow);

        let treasury_key = DataKey::TreasuryBalance(escrow.owner.clone(), escrow.token.clone());
        let current: i128 = env.storage().persistent().get(&treasury_key).unwrap_or(0);
        let updated = current
            .checked_add(escrow.amount)
            .ok_or(VaultError::Overflow)?;
        Self::set_persistent(&env, &treasury_key, &updated);
        Self::bump_instance(&env);

        EscrowRefunded {
            escrow_id,
            card_id: escrow.card_id,
            owner: escrow.owner,
            amount: escrow.amount,
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Read-Only Getters
    // -------------------------------------------------------------------------

    pub fn get_card(env: Env, card_id: u64) -> Result<SpendCard, VaultError> {
        env.storage()
            .persistent()
            .get(&DataKey::Card(card_id))
            .ok_or(VaultError::CardNotFound)
    }

    pub fn get_escrow(env: Env, escrow_id: u64) -> Result<TaskEscrow, VaultError> {
        env.storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(VaultError::EscrowNotFound)
    }

    pub fn get_receipt(env: Env, receipt_id: u64) -> Result<Receipt, VaultError> {
        env.storage()
            .persistent()
            .get(&DataKey::Receipt(receipt_id))
            .ok_or(VaultError::ReceiptNotFound)
    }

    pub fn get_counts(env: Env) -> (u64, u64, u64) {
        let storage = env.storage().instance();
        let cards: u64 = storage.get(&DataKey::CardCount).unwrap_or(0);
        let escrows: u64 = storage.get(&DataKey::EscrowCount).unwrap_or(0);
        let receipts: u64 = storage.get(&DataKey::ReceiptCount).unwrap_or(0);
        (cards, escrows, receipts)
    }
}

impl SpendVault {
    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    fn enforce_policy_and_debit(
        env: &Env,
        card: &mut SpendCard,
        merchant: Option<&Address>,
        amount: i128,
    ) -> Result<u64, VaultError> {
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        if card.frozen {
            return Err(VaultError::CardFrozen);
        }

        let now = env.ledger().timestamp();
        if now > card.expires_at {
            return Err(VaultError::CardExpired);
        }

        if let Some(m) = merchant {
            if !card.allowed_merchants.is_empty() && !card.allowed_merchants.contains(m) {
                return Err(VaultError::MerchantNotAllowed);
            }
        }

        if amount > card.per_tx_limit {
            return Err(VaultError::ExceedsPerTxLimit);
        }

        if now >= card.window_start.saturating_add(SECONDS_PER_DAY) {
            card.spent_today = 0;
            card.window_start = now;
        }

        let new_spent_today = card
            .spent_today
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;
        if new_spent_today > card.daily_limit {
            return Err(VaultError::ExceedsDailyLimit);
        }

        let treasury_key = DataKey::TreasuryBalance(card.owner.clone(), card.token.clone());
        let balance: i128 = env.storage().persistent().get(&treasury_key).unwrap_or(0);
        if balance < amount {
            return Err(VaultError::InsufficientTreasury);
        }

        let new_balance = balance.checked_sub(amount).ok_or(VaultError::Overflow)?;
        let new_total_spent = card
            .total_spent
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;

        card.spent_today = new_spent_today;
        card.total_spent = new_total_spent;
        Self::set_persistent(env, &treasury_key, &new_balance);

        Ok(now)
    }

    fn next_id(env: &Env, key: &DataKey) -> Result<u64, VaultError> {
        let current: u64 = env.storage().instance().get(key).unwrap_or(0);
        let next = current.checked_add(1).ok_or(VaultError::Overflow)?;
        env.storage().instance().set(key, &next);
        Ok(next)
    }

    fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
        env: &Env,
        key: &DataKey,
        val: &V,
    ) {
        let storage = env.storage().persistent();
        storage.set(key, val);
        storage.extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
    }

    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
    }
}

#[cfg(test)]
mod test;
