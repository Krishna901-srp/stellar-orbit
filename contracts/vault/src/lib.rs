//! Warden policy vault.
//!
//! The vault holds the treasury's USDC. The AI agent has no key that can move
//! the USDC directly: it can only call `pay` / `propose`, and every call is
//! checked against the human's rules:
//!
//! * allowlisted destinations (Stellar address, or CCTP domain + 32-byte recipient)
//! * per-transfer cap (hard maximum, even with human approval)
//! * human-approval threshold (amount above it needs `approve` by the human)
//! * spending limit per period (fixed UTC buckets of `period_secs`, by ledger timestamp)
//! * minimum reserve kept in the vault
//!
//! Loosening a rule (or adding a destination) is time-locked; tightening is
//! immediate. A rule violation panics with a readable `#[contracterror]` code,
//! so a refused move is a FAILED transaction on-chain with e.g. `Error(Contract, #4)`.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token, Address, Bytes, BytesN, Env, Map, String,
};

#[cfg(test)]
mod test;

/// Stellar's own CCTP domain id. Bridging "to Stellar" makes no sense from here.
pub const STELLAR_CCTP_DOMAIN: u32 = 27;
/// Above-threshold proposals expire after this long if the human does nothing.
pub const PROPOSAL_TTL_SECS: u64 = 3 * 24 * 60 * 60;
/// Longest invoice number accepted (bytes).
pub const MAX_INVOICE_LEN: u32 = 64;
/// Smallest payment accepted: 1 USDC (7 decimals). Stops a stolen agent key from
/// filling the paid-invoice book with dust payments.
pub const MIN_PAYMENT: i128 = 10_000_000;
/// Most paid invoices the vault remembers. All rule state lives in one instance
/// ledger entry (64 KB cap); this keeps the owner's admin calls working even if a
/// stolen agent key pays as many invoices as it can.
pub const MAX_INVOICES: u32 = 400;
/// Allowance given to the CCTP TokenMessengerMinter lives only a few ledgers.
const APPROVE_LEDGERS: u32 = 20;

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    Paused = 2,
    InvalidAmount = 3,
    DestinationNotAllowed = 4,
    ExceedsPerTxCap = 5,
    ExceedsDailyLimit = 6,
    BelowMinReserve = 7,
    NeedsHumanApproval = 8,
    ProposalNotFound = 9,
    ProposalNotPending = 10,
    ProposalExpired = 11,
    InvalidRules = 12,
    NothingPending = 13,
    TimelockNotElapsed = 14,
    AmountNotCctpAligned = 15,
    UnsupportedDomain = 16,
    BelowApprovalThreshold = 17,
    /// This invoice number was already paid (accounts-payable de-dupe).
    DuplicateInvoice = 18,
    /// Payee was added or changed recently and is still in its cooling-off period.
    PayeeCoolingOff = 19,
    /// Invoice number empty or longer than MAX_INVOICE_LEN.
    InvalidInvoice = 20,
    /// The paid-invoice book holds MAX_INVOICES entries; no new payments.
    InvoiceBookFull = 21,
}

/// Where money may go.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Destination {
    /// A Stellar account or contract (G... / C...).
    Stellar(Address),
    /// Another chain via Circle CCTP: (destination domain, mint recipient as 32 bytes;
    /// for EVM that is the 20-byte address left-padded with zeros).
    Cctp(u32, BytesN<32>),
}

/// The human's rules. Amounts are USDC in Stellar units (7 decimals).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rules {
    /// Max total spent per period (approved payments included).
    pub daily_limit: i128,
    /// Max single transfer, even with human approval.
    pub per_tx_cap: i128,
    /// Transfers strictly above this need the human's `approve`.
    pub approval_threshold: i128,
    /// The vault balance may never drop below this.
    pub min_reserve: i128,
    /// Length of the spending window in seconds (86400 = a UTC day).
    pub period_secs: u64,
}

/// Settings for the CCTP burn (set by the human, timelocked like rules).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CctpConfig {
    pub token_messenger: Address,
    pub max_fee: i128,
    pub min_finality_threshold: u32,
    /// Empty = plain deposit_for_burn. Non-empty = deposit_for_burn_with_hook with
    /// these bytes (e.g. Circle Forwarding Service hook, so Circle mints on the
    /// destination chain and we need no EVM gas). `max_fee` must cover the forward fee.
    pub hook_data: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendWindow {
    /// `timestamp / period_secs` of the window being counted.
    pub bucket: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRules {
    pub rules: Rules,
    pub eta: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Pending = 0,
    Executed = 1,
    Rejected = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub dest: Destination,
    pub amount: i128,
    pub invoice: String,
    pub memo: String,
    pub created: u64,
    pub status: Status,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    // ---- instance storage (one ledger entry: same footprint for allowed and refused calls)
    Admin,
    Agent,
    Token,
    Cctp,
    Rules,
    Timelock,
    Paused,
    Spend,
    /// Map<Destination, String label>
    Allow,
    /// Map<Destination, (String label, u64 eta)>
    PendingAllow,
    PendingRules,
    NextId,
    /// Map<String invoice, u64 payment id>: invoices already paid. Kept in instance
    /// storage so a refused duplicate has the same footprint as a fresh payment.
    Invoices,
    // ---- persistent storage
    Proposal(u64),
}

// ---------------------------------------------------------------- events
#[contractevent]
pub struct Paid {
    #[topic]
    pub id: u64,
    pub dest: Destination,
    pub amount: i128,
    pub invoice: String,
    pub memo: String,
    pub approved_by_human: bool,
    pub spent_in_period: i128,
}

#[contractevent]
pub struct Proposed {
    #[topic]
    pub id: u64,
    pub dest: Destination,
    pub amount: i128,
    pub invoice: String,
    pub memo: String,
}

#[contractevent]
pub struct ProposalRejected {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct RulesQueued {
    pub rules: Rules,
    pub eta: u64,
}

#[contractevent]
pub struct RulesChanged {
    pub rules: Rules,
}

#[contractevent]
pub struct AllowQueued {
    pub dest: Destination,
    pub label: String,
    pub eta: u64,
}

#[contractevent]
pub struct AllowChanged {
    pub dest: Destination,
    pub label: String,
    pub allowed: bool,
}

#[contractevent]
pub struct CctpChanged {
    pub max_fee: i128,
    pub min_finality_threshold: u32,
    pub hook_data: Bytes,
}

#[contractevent]
pub struct PauseChanged {
    pub paused: bool,
}

#[contractevent]
pub struct AgentChanged {
    pub agent: Address,
}

#[contractevent]
pub struct Withdrawn {
    pub to: Address,
    pub amount: i128,
}

/// The part of Circle's TokenMessengerMinter the vault uses
/// (signature read from the testnet contract spec).
#[contractclient(name = "TokenMessengerClient")]
pub trait TokenMessenger {
    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    );
    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    );
}

// ---------------------------------------------------------------- helpers
fn bump(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_BUMP_THRESHOLD, INSTANCE_BUMP_TO);
}

fn get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, k: &DataKey) -> V {
    env.storage().instance().get(k).unwrap()
}

fn admin(env: &Env) -> Address {
    get(env, &DataKey::Admin)
}

fn rules(env: &Env) -> Rules {
    get(env, &DataKey::Rules)
}

fn allow_map(env: &Env) -> Map<Destination, String> {
    get(env, &DataKey::Allow)
}

fn invoices(env: &Env) -> Map<String, u64> {
    env.storage().instance().get(&DataKey::Invoices).unwrap_or(Map::new(env))
}

fn validate_rules(env: &Env, r: &Rules) {
    let ok = r.period_secs > 0
        && r.min_reserve >= 0
        && r.approval_threshold > 0
        && r.approval_threshold <= r.per_tx_cap
        && r.per_tx_cap <= r.daily_limit;
    if !ok {
        panic_with_error!(env, Error::InvalidRules);
    }
}

/// True when `new` is at least as strict as `old` on every rule.
fn is_tightening(old: &Rules, new: &Rules) -> bool {
    new.daily_limit <= old.daily_limit
        && new.per_tx_cap <= old.per_tx_cap
        && new.approval_threshold <= old.approval_threshold
        && new.min_reserve >= old.min_reserve
        && new.period_secs == old.period_secs
}

fn current_spent(env: &Env, r: &Rules) -> (u64, i128) {
    let bucket = env.ledger().timestamp() / r.period_secs;
    let w: SpendWindow = get(env, &DataKey::Spend);
    if w.bucket == bucket {
        (bucket, w.spent)
    } else {
        (bucket, 0)
    }
}

/// All rule checks except the approval threshold. Order matters for the demo:
/// an unknown wallet is reported as DestinationNotAllowed first.
fn check_rules(env: &Env, dest: &Destination, amount: i128, invoice: &String) -> Result<(), Error> {
    if env.storage().instance().get(&DataKey::Paused).unwrap_or(false) {
        return Err(Error::Paused);
    }
    if amount < MIN_PAYMENT {
        return Err(Error::InvalidAmount);
    }
    if invoice.len() == 0 || invoice.len() > MAX_INVOICE_LEN {
        return Err(Error::InvalidInvoice);
    }
    let book = invoices(env);
    if book.contains_key(invoice.clone()) {
        return Err(Error::DuplicateInvoice);
    }
    if book.len() >= MAX_INVOICES {
        return Err(Error::InvoiceBookFull);
    }
    if let Destination::Cctp(domain, _) = dest {
        if *domain == STELLAR_CCTP_DOMAIN {
            return Err(Error::UnsupportedDomain);
        }
        // CCTP burns 6-decimal amounts; refuse amounts that would leave dust.
        if amount % 10 != 0 {
            return Err(Error::AmountNotCctpAligned);
        }
    }
    if !allow_map(env).contains_key(dest.clone()) {
        let pending: Map<Destination, (String, u64)> = get(env, &DataKey::PendingAllow);
        if pending.contains_key(dest.clone()) {
            return Err(Error::PayeeCoolingOff);
        }
        return Err(Error::DestinationNotAllowed);
    }
    let r = rules(env);
    if amount > r.per_tx_cap {
        return Err(Error::ExceedsPerTxCap);
    }
    let (_, spent) = current_spent(env, &r);
    if spent + amount > r.daily_limit {
        return Err(Error::ExceedsDailyLimit);
    }
    let token: Address = get(env, &DataKey::Token);
    let balance = token::Client::new(env, &token).balance(&env.current_contract_address());
    if balance - amount < r.min_reserve {
        return Err(Error::BelowMinReserve);
    }
    Ok(())
}

fn ok_or_panic(env: &Env, r: Result<(), Error>) {
    if let Err(e) = r {
        panic_with_error!(env, e);
    }
}

fn next_id(env: &Env) -> u64 {
    let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
    env.storage().instance().set(&DataKey::NextId, &(id + 1));
    id
}

/// Moves the money. Caller must have run `check_rules` first.
fn execute(env: &Env, id: u64, dest: &Destination, amount: i128, invoice: String, memo: String, approved_by_human: bool) {
    let mut inv = invoices(env);
    inv.set(invoice.clone(), id);
    env.storage().instance().set(&DataKey::Invoices, &inv);
    let r = rules(env);
    let (bucket, spent) = current_spent(env, &r);
    let spent = spent + amount;
    env.storage().instance().set(&DataKey::Spend, &SpendWindow { bucket, spent });

    let token_addr: Address = get(env, &DataKey::Token);
    let token = token::Client::new(env, &token_addr);
    let me = env.current_contract_address();
    match dest {
        Destination::Stellar(to) => token.transfer(&me, to, &amount),
        Destination::Cctp(domain, recipient) => {
            let cfg: CctpConfig = get(env, &DataKey::Cctp);
            // The vault is the direct invoker of both calls, so both `require_auth`s
            // (approve: from=vault; deposit_for_burn: caller=vault) are satisfied
            // without authorize_as_current_contract. TMM then pulls with transfer_from.
            let exp = env.ledger().sequence() + APPROVE_LEDGERS;
            token.approve(&me, &cfg.token_messenger, &amount, &exp);
            let tmm = TokenMessengerClient::new(env, &cfg.token_messenger);
            let anyone = BytesN::from_array(env, &[0u8; 32]);
            if cfg.hook_data.is_empty() {
                tmm.deposit_for_burn(&me, &amount, domain, recipient, &token_addr, &anyone, &cfg.max_fee, &cfg.min_finality_threshold);
            } else {
                tmm.deposit_for_burn_with_hook(
                    &me, &amount, domain, recipient, &token_addr, &anyone, &cfg.max_fee, &cfg.min_finality_threshold, &cfg.hook_data,
                );
            }
        }
    }
    Paid { id, dest: dest.clone(), amount, invoice, memo, approved_by_human, spent_in_period: spent }.publish(env);
}

fn timelock_eta(env: &Env) -> u64 {
    let t: u64 = get(env, &DataKey::Timelock);
    env.ledger().timestamp() + t
}

#[contract]
pub struct WardenVault;

#[contractimpl]
impl WardenVault {
    /// One-time setup. `timelock_secs` delays every loosening change.
    pub fn __constructor(
        env: Env,
        admin: Address,
        agent: Address,
        token: Address,
        cctp: CctpConfig,
        rules: Rules,
        timelock_secs: u64,
    ) {
        validate_rules(&env, &rules);
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Agent, &agent);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::Cctp, &cctp);
        s.set(&DataKey::Rules, &rules);
        s.set(&DataKey::Timelock, &timelock_secs);
        s.set(&DataKey::Paused, &false);
        s.set(&DataKey::Spend, &SpendWindow { bucket: 0, spent: 0 });
        s.set(&DataKey::Allow, &Map::<Destination, String>::new(&env));
        s.set(&DataKey::PendingAllow, &Map::<Destination, (String, u64)>::new(&env));
        s.set(&DataKey::NextId, &1u64);
        bump(&env);
    }

    // ------------------------------------------------------------ agent
    /// Agent pays an allowlisted destination, at most `approval_threshold`.
    /// Returns the payment id. Refusals panic with an `Error` code.
    pub fn pay(env: Env, dest: Destination, amount: i128, invoice: String, memo: String) -> u64 {
        let agent: Address = get(&env, &DataKey::Agent);
        agent.require_auth();
        bump(&env);
        ok_or_panic(&env, check_rules(&env, &dest, amount, &invoice));
        if amount > rules(&env).approval_threshold {
            panic_with_error!(&env, Error::NeedsHumanApproval);
        }
        let id = next_id(&env);
        execute(&env, id, &dest, amount, invoice, memo, false);
        id
    }

    /// Agent asks the human for an above-threshold payment. All other rules are
    /// checked now (fail early) and again at approval time.
    pub fn propose(env: Env, dest: Destination, amount: i128, invoice: String, memo: String) -> u64 {
        let agent: Address = get(&env, &DataKey::Agent);
        agent.require_auth();
        bump(&env);
        ok_or_panic(&env, check_rules(&env, &dest, amount, &invoice));
        if amount <= rules(&env).approval_threshold {
            panic_with_error!(&env, Error::BelowApprovalThreshold);
        }
        let id = next_id(&env);
        let p = Proposal { dest: dest.clone(), amount, invoice: invoice.clone(), memo: memo.clone(), created: env.ledger().timestamp(), status: Status::Pending };
        let key = DataKey::Proposal(id);
        env.storage().persistent().set(&key, &p);
        env.storage().persistent().extend_ttl(&key, DAY_IN_LEDGERS, 7 * DAY_IN_LEDGERS);
        Proposed { id, dest, amount, invoice, memo }.publish(&env);
        id
    }

    /// Read-only dry run for the dashboard: Ok(()) if the agent could `pay` this now.
    pub fn check(env: Env, dest: Destination, amount: i128, invoice: String) -> Result<(), Error> {
        check_rules(&env, &dest, amount, &invoice)?;
        if amount > rules(&env).approval_threshold {
            return Err(Error::NeedsHumanApproval);
        }
        Ok(())
    }

    // ------------------------------------------------------------ human
    /// Human approves a pending proposal; it executes immediately (rules re-checked).
    pub fn approve(env: Env, id: u64) {
        admin(&env).require_auth();
        bump(&env);
        let key = DataKey::Proposal(id);
        let mut p: Proposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ProposalNotFound));
        if p.status != Status::Pending {
            panic_with_error!(&env, Error::ProposalNotPending);
        }
        if env.ledger().timestamp() > p.created + PROPOSAL_TTL_SECS {
            panic_with_error!(&env, Error::ProposalExpired);
        }
        ok_or_panic(&env, check_rules(&env, &p.dest, p.amount, &p.invoice));
        p.status = Status::Executed;
        env.storage().persistent().set(&key, &p);
        execute(&env, id, &p.dest, p.amount, p.invoice.clone(), p.memo.clone(), true);
    }

    pub fn reject(env: Env, id: u64) {
        admin(&env).require_auth();
        let key = DataKey::Proposal(id);
        let mut p: Proposal = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ProposalNotFound));
        if p.status != Status::Pending {
            panic_with_error!(&env, Error::ProposalNotPending);
        }
        p.status = Status::Rejected;
        env.storage().persistent().set(&key, &p);
        ProposalRejected { id }.publish(&env);
    }

    /// Tightening rules apply now (returns 0); loosening is queued (returns the eta).
    pub fn set_rules(env: Env, new_rules: Rules) -> u64 {
        admin(&env).require_auth();
        validate_rules(&env, &new_rules);
        bump(&env);
        if is_tightening(&rules(&env), &new_rules) {
            env.storage().instance().set(&DataKey::Rules, &new_rules);
            env.storage().instance().remove(&DataKey::PendingRules);
            RulesChanged { rules: new_rules }.publish(&env);
            return 0;
        }
        let eta = timelock_eta(&env);
        env.storage().instance().set(&DataKey::PendingRules, &PendingRules { rules: new_rules.clone(), eta });
        RulesQueued { rules: new_rules, eta }.publish(&env);
        eta
    }

    /// Applies queued rules once the timelock has passed.
    pub fn apply_rules(env: Env) {
        admin(&env).require_auth();
        let p: PendingRules = env
            .storage()
            .instance()
            .get(&DataKey::PendingRules)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NothingPending));
        if env.ledger().timestamp() < p.eta {
            panic_with_error!(&env, Error::TimelockNotElapsed);
        }
        env.storage().instance().set(&DataKey::Rules, &p.rules);
        env.storage().instance().remove(&DataKey::PendingRules);
        RulesChanged { rules: p.rules }.publish(&env);
    }

    /// Adding a destination is a loosening change: queued behind the timelock.
    pub fn queue_allow(env: Env, dest: Destination, label: String) -> u64 {
        admin(&env).require_auth();
        if let Destination::Cctp(domain, _) = &dest {
            if *domain == STELLAR_CCTP_DOMAIN {
                panic_with_error!(&env, Error::UnsupportedDomain);
            }
        }
        let eta = timelock_eta(&env);
        let mut pending: Map<Destination, (String, u64)> = get(&env, &DataKey::PendingAllow);
        pending.set(dest.clone(), (label.clone(), eta));
        env.storage().instance().set(&DataKey::PendingAllow, &pending);
        AllowQueued { dest, label, eta }.publish(&env);
        eta
    }

    pub fn apply_allow(env: Env, dest: Destination) {
        admin(&env).require_auth();
        let mut pending: Map<Destination, (String, u64)> = get(&env, &DataKey::PendingAllow);
        let (label, eta) = pending
            .get(dest.clone())
            .unwrap_or_else(|| panic_with_error!(&env, Error::NothingPending));
        if env.ledger().timestamp() < eta {
            panic_with_error!(&env, Error::TimelockNotElapsed);
        }
        pending.remove(dest.clone());
        env.storage().instance().set(&DataKey::PendingAllow, &pending);
        let mut allow = allow_map(&env);
        allow.set(dest.clone(), label.clone());
        env.storage().instance().set(&DataKey::Allow, &allow);
        AllowChanged { dest, label, allowed: true }.publish(&env);
    }

    /// Removing a destination is tightening: immediate. Also cancels a queued add.
    pub fn remove_allow(env: Env, dest: Destination) {
        admin(&env).require_auth();
        let mut allow = allow_map(&env);
        let label = allow.get(dest.clone()).unwrap_or(String::from_str(&env, ""));
        allow.remove(dest.clone());
        env.storage().instance().set(&DataKey::Allow, &allow);
        let mut pending: Map<Destination, (String, u64)> = get(&env, &DataKey::PendingAllow);
        pending.remove(dest.clone());
        env.storage().instance().set(&DataKey::PendingAllow, &pending);
        AllowChanged { dest, label, allowed: false }.publish(&env);
    }

    /// Change CCTP settings (fee / finality / hook). Admin only.
    /// UNVERIFIED design choice: immediate, because it cannot change WHERE money goes
    /// (the allowlist does) and token_messenger is pinned at deploy.
    pub fn set_cctp(env: Env, max_fee: i128, min_finality_threshold: u32, hook_data: Bytes) {
        admin(&env).require_auth();
        if max_fee < 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let mut cfg: CctpConfig = get(&env, &DataKey::Cctp);
        cfg.max_fee = max_fee;
        cfg.min_finality_threshold = min_finality_threshold;
        cfg.hook_data = hook_data.clone();
        env.storage().instance().set(&DataKey::Cctp, &cfg);
        CctpChanged { max_fee, min_finality_threshold, hook_data }.publish(&env);
    }

    /// Kill switch: immediate.
    pub fn set_paused(env: Env, paused: bool) {
        admin(&env).require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        PauseChanged { paused }.publish(&env);
    }

    /// Rotate or revoke the agent key: immediate.
    pub fn set_agent(env: Env, agent: Address) {
        admin(&env).require_auth();
        env.storage().instance().set(&DataKey::Agent, &agent);
        AgentChanged { agent }.publish(&env);
    }

    /// The human's escape hatch: the human may always take funds out.
    pub fn withdraw(env: Env, to: Address, amount: i128) {
        admin(&env).require_auth();
        let token: Address = get(&env, &DataKey::Token);
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        Withdrawn { to, amount }.publish(&env);
    }

    // ------------------------------------------------------------ views
    pub fn get_rules(env: Env) -> Rules {
        rules(&env)
    }
    pub fn get_pending_rules(env: Env) -> Option<PendingRules> {
        env.storage().instance().get(&DataKey::PendingRules)
    }
    pub fn get_allowlist(env: Env) -> Map<Destination, String> {
        allow_map(&env)
    }
    pub fn get_pending_allow(env: Env) -> Map<Destination, (String, u64)> {
        get(&env, &DataKey::PendingAllow)
    }
    pub fn get_proposal(env: Env, id: u64) -> Option<Proposal> {
        env.storage().persistent().get(&DataKey::Proposal(id))
    }
    /// Amount already spent in the current period.
    pub fn spent_in_period(env: Env) -> i128 {
        current_spent(&env, &rules(&env)).1
    }
    pub fn get_admin(env: Env) -> Address {
        admin(&env)
    }
    pub fn get_agent(env: Env) -> Address {
        get(&env, &DataKey::Agent)
    }
    /// Payment id that paid this invoice, if any.
    pub fn invoice_paid(env: Env, invoice: String) -> Option<u64> {
        invoices(&env).get(invoice)
    }

    /// Cooling-off period (seconds) for new payees and looser rules.
    pub fn get_timelock(env: Env) -> u64 {
        get(&env, &DataKey::Timelock)
    }
    /// CCTP settings, including the fee Circle may keep per cross-chain payment.
    pub fn get_cctp(env: Env) -> CctpConfig {
        get(&env, &DataKey::Cctp)
    }
    /// Number of invoices in the paid-invoice book (at most MAX_INVOICES).
    pub fn invoice_count(env: Env) -> u32 {
        invoices(&env).len()
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage().instance().get(&DataKey::Paused).unwrap_or(false)
    }
}
