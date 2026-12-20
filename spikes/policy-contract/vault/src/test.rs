#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    IntoVal,
};

const USDC: i128 = 10_000_000; // 7 decimals
const T0: u64 = 1_766_102_400; // a UTC midnight (2025-12-19 00:00:00)
const TIMELOCK: u64 = 3600;

/// try_* clients of panicking fns report the SDK error type; convert ours.
fn ce(e: Error) -> soroban_sdk::Error {
    e.into()
}

/// Stand-in for Circle's TokenMessengerMinter: same signature and the same
/// token calls as circlefin/stellar-cctp deposit.rs (require_auth on caller,
/// transfer_from(spender = TMM), burn).
#[contract]
pub struct MockTmm;

#[contractimpl]
impl MockTmm {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        _destination_caller: BytesN<32>,
        _max_fee: i128,
        _min_finality_threshold: u32,
    ) {
        caller.require_auth();
        let me = env.current_contract_address();
        let t = TokenClient::new(&env, &burn_token);
        t.transfer_from(&me, &caller, &me, &amount);
        t.burn(&me, &amount);
        env.storage().instance().set(&symbol_short!("last"), &(destination_domain, mint_recipient, amount));
    }
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn_with_hook(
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
    ) {
        env.storage().instance().set(&symbol_short!("hook"), &hook_data);
        Self::deposit_for_burn(env, caller, amount, destination_domain, mint_recipient, burn_token, destination_caller, max_fee, min_finality_threshold);
    }
    pub fn hook(env: Env) -> Bytes {
        env.storage().instance().get(&symbol_short!("hook")).unwrap()
    }
    pub fn last(env: Env) -> (u32, BytesN<32>, i128) {
        env.storage().instance().get(&symbol_short!("last")).unwrap()
    }
}

struct T {
    env: Env,
    vault: WardenVaultClient<'static>,
    token: TokenClient<'static>,
    tmm: MockTmmClient<'static>,
    agent: Address,
    supplier: Address,
    attacker: Address,
    base_supplier: BytesN<32>,
}

fn rules() -> Rules {
    Rules {
        daily_limit: 500 * USDC,
        per_tx_cap: 400 * USDC,
        approval_threshold: 300 * USDC,
        min_reserve: 2_000 * USDC,
        period_secs: 86_400,
    }
}

fn evm_recipient(env: &Env, last_byte: u8) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[12..].copy_from_slice(&[0xAB; 20]);
    b[31] = last_byte;
    BytesN::from_array(env, &b)
}

/// Vault with 3,000 USDC, rules from the plan, one Stellar supplier and one
/// Base Sepolia (CCTP domain 6) supplier allowlisted.
fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);

    let admin = Address::generate(&env);
    let agent = Address::generate(&env);
    let supplier = Address::generate(&env);
    let attacker = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_addr = sac.address();
    let tmm_addr = env.register(MockTmm, ());
    let cctp = CctpConfig { token_messenger: tmm_addr.clone(), max_fee: 0, min_finality_threshold: 2000, hook_data: Bytes::new(&env) };
    let vault_addr = env.register(
        WardenVault,
        (admin.clone(), agent.clone(), token_addr.clone(), cctp, rules(), TIMELOCK),
    );
    StellarAssetClient::new(&env, &token_addr).mint(&vault_addr, &(3_000 * USDC));

    let vault = WardenVaultClient::new(&env, &vault_addr);
    let base_supplier = evm_recipient(&env, 1);
    for (d, l) in [
        (Destination::Stellar(supplier.clone()), "supplier-stellar"),
        (Destination::Cctp(6, base_supplier.clone()), "supplier-base"),
    ] {
        vault.queue_allow(&d, &String::from_str(&env, l));
    }
    env.ledger().set_timestamp(T0 + TIMELOCK);
    vault.apply_allow(&Destination::Stellar(supplier.clone()));
    vault.apply_allow(&Destination::Cctp(6, base_supplier.clone()));

    let token = TokenClient::new(&env, &token_addr);
    let tmm = MockTmmClient::new(&env, &tmm_addr);
    T { env, vault, token, tmm, agent, supplier, attacker, base_supplier }
}

fn memo(t: &T, s: &str) -> String {
    String::from_str(&t.env, s)
}

/// A fresh, never-used invoice number.
fn inv(t: &T) -> String {
    use core::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(1);
    let n = N.fetch_add(1, Ordering::Relaxed);
    String::from_str(&t.env, &std::format!("INV-{n}"))
}

// ------------------------------------------------------------------ happy paths

#[test]
fn agent_pays_allowlisted_stellar_supplier() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "invoice #1"));
    assert_eq!(id, 1);
    assert_eq!(t.token.balance(&t.supplier), 100 * USDC);
    assert_eq!(t.vault.spent_in_period(), 100 * USDC);
}

#[test]
fn pay_requires_only_the_agent_signature_stellar() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let m = memo(&t, "strict auth");
    let i = inv(&t);
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), 50 * USDC, i.clone(), m.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.vault.pay(&d, &(50 * USDC), &i, &m);
    assert_eq!(t.token.balance(&t.supplier), 50 * USDC);
}

/// Proves the CCTP path needs no extra signatures: the vault's approve and
/// deposit_for_burn(caller = vault) are authorised as direct invoker, and the
/// TMM's transfer_from / burn as direct invoker too.
#[test]
fn bridge_out_via_cctp_with_only_agent_signature() {
    let t = setup();
    let d = Destination::Cctp(6, t.base_supplier.clone());
    let m = memo(&t, "bill on Base");
    let i = inv(&t);
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), 250 * USDC, i.clone(), m.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.vault.pay(&d, &(250 * USDC), &i, &m);
    assert_eq!(t.tmm.last(), (6, t.base_supplier.clone(), 250 * USDC));
    assert_eq!(t.token.balance(&t.vault.address), 2_750 * USDC);
    assert_eq!(t.token.balance(&t.tmm.address), 0); // burned
    assert_eq!(t.token.allowance(&t.vault.address, &t.tmm.address), 0); // nothing left approved
}

#[test]
fn bridge_out_with_forwarding_hook() {
    let t = setup();
    let hook = Bytes::from_array(&t.env, &[0u8; 32]);
    t.vault.set_cctp(&(USDC / 10), &1000, &hook);
    let d = Destination::Cctp(6, t.base_supplier.clone());
    t.vault.pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "forwarded"));
    assert_eq!(t.tmm.hook(), hook);
    assert_eq!(t.tmm.last(), (6, t.base_supplier.clone(), 100 * USDC));
}

// ------------------------------------------------------------------ rejections

#[test]
fn not_agent_cannot_pay() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.env.mock_auths(&[MockAuth {
        address: &t.attacker,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), 10 * USDC, memo(&t, "x")).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(t.vault.try_pay(&d, &(10 * USDC), &inv(&t), &memo(&t, "x")).is_err());
    assert_eq!(t.token.balance(&t.supplier), 0);
}

#[test]
fn unknown_wallet_is_refused() {
    let t = setup();
    let d = Destination::Stellar(t.attacker.clone());
    assert_eq!(t.vault.try_pay(&d, &(10 * USDC), &inv(&t), &memo(&t, "urgent!")), Err(Ok(ce(Error::DestinationNotAllowed))));
    let evm_attacker = Destination::Cctp(6, evm_recipient(&t.env, 99));
    assert_eq!(t.vault.try_pay(&evm_attacker, &(10 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::DestinationNotAllowed))));
    // right address, wrong chain is also refused
    let wrong_chain = Destination::Cctp(3, t.base_supplier.clone());
    assert_eq!(t.vault.try_pay(&wrong_chain, &(10 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::DestinationNotAllowed))));
    assert_eq!(t.token.balance(&t.attacker), 0);
}

#[test]
fn per_transfer_cap_is_hard_even_with_approval() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    assert_eq!(t.vault.try_pay(&d, &(401 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::ExceedsPerTxCap))));
    assert_eq!(t.vault.try_propose(&d, &(401 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::ExceedsPerTxCap))));
}

#[test]
fn above_threshold_needs_human() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    assert_eq!(t.vault.try_pay(&d, &(301 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::NeedsHumanApproval))));
    // exactly the threshold is allowed without approval
    t.vault.pay(&d, &(300 * USDC), &inv(&t), &memo(&t, "x"));
    // propose is only for above-threshold amounts
    assert_eq!(t.vault.try_propose(&d, &(10 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::BelowApprovalThreshold))));
}

#[test]
fn daily_limit_and_reset_next_day() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.vault.pay(&d, &(300 * USDC), &inv(&t), &memo(&t, "a"));
    t.vault.pay(&d, &(200 * USDC), &inv(&t), &memo(&t, "b")); // exactly 500
    assert_eq!(t.vault.try_pay(&d, &1, &inv(&t), &memo(&t, "c")), Err(Ok(ce(Error::ExceedsDailyLimit))));
    // next UTC day
    t.env.ledger().set_timestamp(T0 + 86_400);
    assert_eq!(t.vault.spent_in_period(), 0);
    t.vault.pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "d"));
    assert_eq!(t.token.balance(&t.supplier), 600 * USDC);
}

#[test]
fn min_reserve_is_kept() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    // 3,000 balance, 2,000 reserve: day 1 pays 300+200, day 2 pays 300+200 -> balance 2,000
    t.vault.pay(&d, &(300 * USDC), &inv(&t), &memo(&t, "a"));
    t.vault.pay(&d, &(200 * USDC), &inv(&t), &memo(&t, "b"));
    t.env.ledger().set_timestamp(T0 + 86_400);
    t.vault.pay(&d, &(300 * USDC), &inv(&t), &memo(&t, "c"));
    t.vault.pay(&d, &(200 * USDC), &inv(&t), &memo(&t, "d"));
    t.env.ledger().set_timestamp(T0 + 2 * 86_400);
    assert_eq!(t.vault.try_pay(&d, &1, &inv(&t), &memo(&t, "e")), Err(Ok(ce(Error::BelowMinReserve))));
    assert_eq!(t.token.balance(&t.vault.address), 2_000 * USDC);
}

#[test]
fn paused_blocks_everything() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.vault.set_paused(&true);
    assert_eq!(t.vault.try_pay(&d, &USDC, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::Paused))));
    t.vault.set_paused(&false);
    t.vault.pay(&d, &USDC, &inv(&t), &memo(&t, "x"));
}

#[test]
fn invalid_amounts_and_cctp_quirks() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    assert_eq!(t.vault.try_pay(&d, &0, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::InvalidAmount))));
    assert_eq!(t.vault.try_pay(&d, &-5, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::InvalidAmount))));
    let b = Destination::Cctp(6, t.base_supplier.clone());
    assert_eq!(t.vault.try_pay(&b, &(USDC + 3), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::AmountNotCctpAligned))));
    let s = Destination::Cctp(STELLAR_CCTP_DOMAIN, t.base_supplier.clone());
    assert_eq!(t.vault.try_pay(&s, &USDC, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::UnsupportedDomain))));
}

#[test]
fn check_is_a_dry_run() {
    let t = setup();
    let ok = Destination::Stellar(t.supplier.clone());
    let bad = Destination::Stellar(t.attacker.clone());
    assert_eq!(t.vault.try_check(&ok, &(10 * USDC), &inv(&t)), Ok(Ok(())));
    assert_eq!(t.vault.try_check(&bad, &(10 * USDC), &inv(&t)), Err(Ok(Error::DestinationNotAllowed)));
    assert_eq!(t.vault.try_check(&ok, &(350 * USDC), &inv(&t)), Err(Ok(Error::NeedsHumanApproval)));
    assert_eq!(t.token.balance(&t.supplier), 0);
}

// ------------------------------------------------------------------ approval flow

#[test]
fn propose_then_human_approves() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "big invoice"));
    assert_eq!(t.token.balance(&t.supplier), 0);
    assert_eq!(t.vault.get_proposal(&id).unwrap().status, Status::Pending);
    t.vault.approve(&id);
    assert_eq!(t.token.balance(&t.supplier), 350 * USDC);
    assert_eq!(t.vault.get_proposal(&id).unwrap().status, Status::Executed);
    assert_eq!(t.vault.try_approve(&id), Err(Ok(ce(Error::ProposalNotPending))));
    // approved spend counts toward the daily limit
    assert_eq!(t.vault.try_pay(&d, &(151 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::ExceedsDailyLimit))));
}

#[test]
fn only_human_can_approve() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "big"));
    // the agent signs approve() itself: not enough
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke { contract: &t.vault.address, fn_name: "approve", args: (id,).into_val(&t.env), sub_invokes: &[] },
    }]);
    assert!(t.vault.try_approve(&id).is_err());
    assert_eq!(t.token.balance(&t.supplier), 0);
}

#[test]
fn human_rejects_and_proposals_expire() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    t.vault.reject(&id);
    assert_eq!(t.vault.try_approve(&id), Err(Ok(ce(Error::ProposalNotPending))));
    assert_eq!(t.vault.try_approve(&999), Err(Ok(ce(Error::ProposalNotFound))));
    let id2 = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "y"));
    t.env.ledger().set_timestamp(T0 + TIMELOCK + PROPOSAL_TTL_SECS + 1);
    assert_eq!(t.vault.try_approve(&id2), Err(Ok(ce(Error::ProposalExpired))));
}

#[test]
fn approval_rechecks_rules() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    t.vault.remove_allow(&d);
    assert_eq!(t.vault.try_approve(&id), Err(Ok(ce(Error::DestinationNotAllowed))));
}

// ------------------------------------------------------------------ rule changes

#[test]
fn tightening_is_immediate_loosening_is_timelocked() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let mut tight = rules();
    tight.daily_limit = 100 * USDC;
    tight.per_tx_cap = 100 * USDC;
    tight.approval_threshold = 50 * USDC;
    assert_eq!(t.vault.set_rules(&tight), 0);
    assert_eq!(t.vault.get_rules(), tight);
    assert_eq!(t.vault.try_pay(&d, &(60 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::NeedsHumanApproval))));

    let loose = rules();
    let eta = t.vault.set_rules(&loose);
    assert_eq!(eta, T0 + TIMELOCK + TIMELOCK);
    assert_eq!(t.vault.get_rules(), tight); // not yet
    assert_eq!(t.vault.try_apply_rules(), Err(Ok(ce(Error::TimelockNotElapsed))));
    t.env.ledger().set_timestamp(eta);
    t.vault.apply_rules();
    assert_eq!(t.vault.get_rules(), loose);
    assert_eq!(t.vault.try_apply_rules(), Err(Ok(ce(Error::NothingPending))));
}

#[test]
fn invalid_rules_refused() {
    let t = setup();
    let mut r = rules();
    r.approval_threshold = r.per_tx_cap + 1;
    assert_eq!(t.vault.try_set_rules(&r), Err(Ok(ce(Error::InvalidRules))));
    let mut r = rules();
    r.per_tx_cap = r.daily_limit + 1;
    assert_eq!(t.vault.try_set_rules(&r), Err(Ok(ce(Error::InvalidRules))));
    let mut r = rules();
    r.min_reserve = -1;
    assert_eq!(t.vault.try_set_rules(&r), Err(Ok(ce(Error::InvalidRules))));
}

#[test]
fn new_destination_waits_for_timelock() {
    let t = setup();
    let d = Destination::Stellar(t.attacker.clone());
    t.vault.queue_allow(&d, &memo(&t, "new vendor"));
    assert_eq!(t.vault.try_pay(&d, &USDC, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::PayeeCoolingOff))));
    assert_eq!(t.vault.try_apply_allow(&d), Err(Ok(ce(Error::TimelockNotElapsed))));
    t.env.ledger().set_timestamp(T0 + 2 * TIMELOCK);
    t.vault.apply_allow(&d);
    t.vault.pay(&d, &USDC, &inv(&t), &memo(&t, "x"));
}

#[test]
fn only_human_changes_rules() {
    let t = setup();
    let mut r = rules();
    r.daily_limit = 10_000 * USDC;
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke { contract: &t.vault.address, fn_name: "set_rules", args: (r.clone(),).into_val(&t.env), sub_invokes: &[] },
    }]);
    assert!(t.vault.try_set_rules(&r).is_err());
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "queue_allow",
            args: (Destination::Stellar(t.attacker.clone()), memo(&t, "me")).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(t.vault.try_queue_allow(&Destination::Stellar(t.attacker.clone()), &memo(&t, "me")).is_err());
}

#[test]
fn revoked_agent_cannot_pay() {
    let t = setup();
    let new_agent = Address::generate(&t.env);
    t.vault.set_agent(&new_agent);
    let d = Destination::Stellar(t.supplier.clone());
    t.env.mock_auths(&[MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), USDC, memo(&t, "x")).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert!(t.vault.try_pay(&d, &USDC, &inv(&t), &memo(&t, "x")).is_err());
}

#[test]
fn human_can_withdraw() {
    let t = setup();
    let to = Address::generate(&t.env);
    t.vault.withdraw(&to, &(3_000 * USDC));
    assert_eq!(t.token.balance(&to), 3_000 * USDC);
}

// ------------------------------------------------------------------ accounts payable

#[test]
fn same_invoice_cannot_be_paid_twice() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let i = memo(&t, "ACME-INV-1042");
    let id = t.vault.pay(&d, &(100 * USDC), &i, &memo(&t, "first"));
    assert_eq!(t.vault.invoice_paid(&i), Some(id));
    // resent invoice, same amount
    assert_eq!(t.vault.try_pay(&d, &(100 * USDC), &i, &memo(&t, "again")), Err(Ok(ce(Error::DuplicateInvoice))));
    // same invoice number to another allowlisted payee or chain is still a duplicate
    let base = Destination::Cctp(6, t.base_supplier.clone());
    assert_eq!(t.vault.try_pay(&base, &(100 * USDC), &i, &memo(&t, "x")), Err(Ok(ce(Error::DuplicateInvoice))));
    assert_eq!(t.vault.try_propose(&d, &(350 * USDC), &i, &memo(&t, "x")), Err(Ok(ce(Error::DuplicateInvoice))));
    assert_eq!(t.vault.try_check(&d, &(100 * USDC), &i), Err(Ok(Error::DuplicateInvoice)));
    assert_eq!(t.token.balance(&t.supplier), 100 * USDC);
}

#[test]
fn duplicate_caught_at_approval_time() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let i = memo(&t, "ACME-INV-2001");
    let p1 = t.vault.propose(&d, &(350 * USDC), &i, &memo(&t, "copy 1"));
    let p2 = t.vault.propose(&d, &(350 * USDC), &i, &memo(&t, "copy 2"));
    t.vault.approve(&p1);
    assert_eq!(t.vault.try_approve(&p2), Err(Ok(ce(Error::DuplicateInvoice))));
    assert_eq!(t.token.balance(&t.supplier), 350 * USDC);
}

#[test]
fn refused_payment_does_not_burn_the_invoice_number() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let i = memo(&t, "ACME-INV-3000");
    assert_eq!(t.vault.try_pay(&d, &(401 * USDC), &i, &memo(&t, "x")), Err(Ok(ce(Error::ExceedsPerTxCap))));
    assert_eq!(t.vault.invoice_paid(&i), None);
    t.vault.pay(&d, &(100 * USDC), &i, &memo(&t, "x"));
}

#[test]
fn invoice_number_must_be_present_and_short() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    assert_eq!(t.vault.try_pay(&d, &USDC, &memo(&t, ""), &memo(&t, "x")), Err(Ok(ce(Error::InvalidInvoice))));
    let long = memo(&t, &"9".repeat(65));
    assert_eq!(t.vault.try_pay(&d, &USDC, &long, &memo(&t, "x")), Err(Ok(ce(Error::InvalidInvoice))));
    t.vault.pay(&d, &USDC, &memo(&t, &"9".repeat(64)), &memo(&t, "x"));
}

/// The demo story: "Acme changed bank details, please pay the new account".
/// The new account is a new payee, so it waits; the old account keeps working.
#[test]
fn changed_bank_details_wait_for_cooling_off() {
    let t = setup();
    let old = Destination::Stellar(t.supplier.clone());
    let new = Destination::Stellar(t.attacker.clone());
    t.vault.queue_allow(&new, &memo(&t, "supplier-stellar"));
    assert_eq!(t.vault.try_pay(&new, &(100 * USDC), &inv(&t), &memo(&t, "new bank")), Err(Ok(ce(Error::PayeeCoolingOff))));
    assert_eq!(t.vault.try_check(&new, &(100 * USDC), &inv(&t)), Err(Ok(Error::PayeeCoolingOff)));
    // the human spots the fraud during the cooling-off and cancels it
    t.vault.remove_allow(&new);
    assert_eq!(t.vault.try_pay(&new, &(100 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::DestinationNotAllowed))));
    t.env.ledger().set_timestamp(T0 + 3 * TIMELOCK);
    assert_eq!(t.vault.try_apply_allow(&new), Err(Ok(ce(Error::NothingPending))));
    t.vault.pay(&old, &(100 * USDC), &inv(&t), &memo(&t, "old account still fine"));
}

/// A refused duplicate must touch the same ledger entries as a fresh payment,
/// so the red-team script can land it on-chain as a FAILED transaction.
#[test]
fn paid_invoices_live_in_instance_storage() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let i = memo(&t, "ACME-INV-4000");
    t.vault.pay(&d, &USDC, &i, &memo(&t, "x"));
    t.env.as_contract(&t.vault.address, || {
        assert!(t.env.storage().instance().has(&DataKey::Invoices));
    });
}
