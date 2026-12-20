#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    events::Event,
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    xdr::{ScErrorCode, ScErrorType},
    IntoVal,
};

const USDC: i128 = 10_000_000; // 7 decimals
const T0: u64 = 1_766_102_400; // a UTC midnight (2025-12-19 00:00:00)
const TIMELOCK: u64 = 3600;

/// try_* clients of panicking fns report the SDK error type; convert ours.
fn ce(e: Error) -> soroban_sdk::Error {
    e.into()
}

/// What the test host reports through a try_ client when `require_auth` finds no
/// matching signature (on the network the same failure is `Error(Auth, InvalidAction)`).
/// The mocks below sign the exact arguments, so this can only mean "wrong signer".
fn auth_err() -> soroban_sdk::Error {
    soroban_sdk::Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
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
    admin: Address,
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
    T { env, vault, token, tmm, admin, agent, supplier, attacker, base_supplier }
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
    let (i, m) = (inv(&t), memo(&t, "x"));
    t.env.mock_auths(&[MockAuth {
        address: &t.attacker,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), 10 * USDC, i.clone(), m.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(t.vault.try_pay(&d, &(10 * USDC), &i, &m), Err(Ok(auth_err())));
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
    assert_eq!(t.vault.try_pay(&d, &USDC, &inv(&t), &memo(&t, "c")), Err(Ok(ce(Error::ExceedsDailyLimit))));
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
    assert_eq!(t.vault.try_pay(&d, &USDC, &inv(&t), &memo(&t, "e")), Err(Ok(ce(Error::BelowMinReserve))));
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
    // below the 1 USDC minimum
    assert_eq!(t.vault.try_pay(&d, &(USDC - 1), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::InvalidAmount))));
    assert_eq!(t.vault.try_check(&d, &(USDC - 1), &inv(&t)), Err(Ok(Error::InvalidAmount)));
    t.vault.pay(&d, &MIN_PAYMENT, &inv(&t), &memo(&t, "x"));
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
    let (i, m) = (inv(&t), memo(&t, "x"));
    let old = MockAuth {
        address: &t.agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), USDC, i.clone(), m.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    };
    // the old key signs exactly the right call: refused
    t.env.mock_auths(&[old]);
    assert_eq!(t.vault.try_pay(&d, &USDC, &i, &m), Err(Ok(auth_err())));
    // the same call signed by the new key goes through
    let mock = MockAuth {
        address: &new_agent,
        invoke: &MockAuthInvoke {
            contract: &t.vault.address,
            fn_name: "pay",
            args: (d.clone(), USDC, i.clone(), m.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    };
    t.env.mock_auths(&[mock]);
    t.vault.pay(&d, &USDC, &i, &m);
    assert_eq!(t.token.balance(&t.supplier), USDC);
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

// ------------------------------------------------------------------ redeploy additions (Phase 2 reviews)

/// Make the agent the only signer of the next call, with exactly these arguments.
macro_rules! agent_signs {
    ($t:expr, $f:literal, $args:expr) => {
        $t.env.mock_auths(&[MockAuth {
            address: &$t.agent,
            invoke: &MockAuthInvoke { contract: &$t.vault.address, fn_name: $f, args: $args.into_val(&$t.env), sub_invokes: &[] },
        }]);
    };
}

/// Critic H3: a stolen agent key fills the paid-invoice book with small payments.
/// At MAX_INVOICES the vault refuses new payments with #21, and the owner's
/// admin calls still work (they would fail if the instance entry grew past its cap).
#[test]
fn invoice_book_cap_keeps_the_owner_in_control() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    for n in 0..MAX_INVOICES {
        let i = String::from_str(&t.env, &std::format!("SPAM-{n:04}"));
        t.vault.pay(&d, &MIN_PAYMENT, &i, &memo(&t, "x"));
    }
    assert_eq!(t.vault.invoice_count(), MAX_INVOICES);
    assert_eq!(t.vault.try_pay(&d, &MIN_PAYMENT, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::InvoiceBookFull))));
    assert_eq!(t.vault.try_check(&d, &MIN_PAYMENT, &inv(&t)), Err(Ok(Error::InvoiceBookFull)));
    // a resent invoice is still reported as a duplicate first
    assert_eq!(t.vault.try_pay(&d, &MIN_PAYMENT, &memo(&t, "SPAM-0000"), &memo(&t, "x")), Err(Ok(ce(Error::DuplicateInvoice))));
    // the owner keeps every lever
    t.vault.set_paused(&true);
    t.vault.set_paused(&false);
    t.vault.set_agent(&Address::generate(&t.env));
    t.vault.remove_allow(&d);
    t.vault.queue_allow(&Destination::Stellar(t.attacker.clone()), &memo(&t, "x"));
    let mut tight = rules();
    tight.daily_limit = 450 * USDC;
    assert_eq!(t.vault.set_rules(&tight), 0);
    let to = Address::generate(&t.env);
    t.vault.withdraw(&to, &(100 * USDC));
    assert_eq!(t.token.balance(&to), 100 * USDC);
}

/// A10: the agent signs each admin call itself; every one is refused.
#[test]
fn agent_cannot_call_any_admin_function() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    let me = t.agent.clone();
    let hook = Bytes::new(&t.env);

    agent_signs!(t, "withdraw", (me.clone(), USDC));
    assert_eq!(t.vault.try_withdraw(&me, &USDC), Err(Ok(auth_err())));
    agent_signs!(t, "set_agent", (me.clone(),));
    assert_eq!(t.vault.try_set_agent(&me), Err(Ok(auth_err())));
    agent_signs!(t, "set_paused", (false,));
    assert_eq!(t.vault.try_set_paused(&false), Err(Ok(auth_err())));
    agent_signs!(t, "apply_allow", (d.clone(),));
    assert_eq!(t.vault.try_apply_allow(&d), Err(Ok(auth_err())));
    agent_signs!(t, "apply_rules", ());
    assert_eq!(t.vault.try_apply_rules(), Err(Ok(auth_err())));
    agent_signs!(t, "remove_allow", (d.clone(),));
    assert_eq!(t.vault.try_remove_allow(&d), Err(Ok(auth_err())));
    agent_signs!(t, "set_cctp", (0i128, 1000u32, hook.clone()));
    assert_eq!(t.vault.try_set_cctp(&0, &1000, &hook), Err(Ok(auth_err())));
    agent_signs!(t, "reject", (id,));
    assert_eq!(t.vault.try_reject(&id), Err(Ok(auth_err())));
    agent_signs!(t, "approve", (id,));
    assert_eq!(t.vault.try_approve(&id), Err(Ok(auth_err())));
    agent_signs!(t, "set_rules", (rules(),));
    assert_eq!(t.vault.try_set_rules(&rules()), Err(Ok(auth_err())));
    agent_signs!(t, "queue_allow", (d.clone(), memo(&t, "x")));
    assert_eq!(t.vault.try_queue_allow(&d, &memo(&t, "x")), Err(Ok(auth_err())));

    t.env.mock_all_auths();
    assert_eq!(t.vault.get_agent(), t.agent);
    assert_eq!(t.vault.get_proposal(&id).unwrap().status, Status::Pending);
    assert!(!t.vault.is_paused());
}

/// A23: audit events carry the right fields.
#[test]
fn paid_events_say_who_approved() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let (i1, m1) = (inv(&t), memo(&t, "small"));
    let id1 = t.vault.pay(&d, &(100 * USDC), &i1, &m1);
    let ev = Paid { id: id1, dest: d.clone(), amount: 100 * USDC, invoice: i1, memo: m1, approved_by_human: false, spent_in_period: 100 * USDC };
    assert!(t.env.events().all().filter_by_contract(&t.vault.address).events().contains(&ev.to_xdr(&t.env, &t.vault.address)));

    let (i2, m2) = (inv(&t), memo(&t, "big"));
    let pid = t.vault.propose(&d, &(350 * USDC), &i2, &m2);
    t.vault.approve(&pid);
    let ev = Paid { id: pid, dest: d, amount: 350 * USDC, invoice: i2.clone(), memo: m2, approved_by_human: true, spent_in_period: 450 * USDC };
    assert!(t.env.events().all().filter_by_contract(&t.vault.address).events().contains(&ev.to_xdr(&t.env, &t.vault.address)));
    assert_eq!(t.vault.invoice_paid(&i2), Some(pid));
}

/// A14: queue a loosening, then set the current rules again: the pending change is cancelled.
#[test]
fn setting_current_rules_cancels_a_pending_loosening() {
    let t = setup();
    let mut loose = rules();
    loose.daily_limit = 900 * USDC;
    assert!(t.vault.set_rules(&loose) > 0);
    assert!(t.vault.get_pending_rules().is_some());
    assert_eq!(t.vault.set_rules(&rules()), 0);
    assert_eq!(t.vault.get_pending_rules(), None);
    assert_eq!(t.vault.try_apply_rules(), Err(Ok(ce(Error::NothingPending))));
}

/// A15: changing the period length (which would reset the spend counter) is queued.
#[test]
fn changing_the_period_is_a_loosening() {
    let t = setup();
    let mut r = rules();
    r.period_secs = 3600;
    let eta = t.vault.set_rules(&r);
    assert_eq!(eta, T0 + TIMELOCK + TIMELOCK);
    assert_eq!(t.vault.get_rules(), rules());
}

#[test]
fn threshold_boundaries() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let th = rules().approval_threshold;
    assert_eq!(t.vault.try_pay(&d, &(th + 10), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::NeedsHumanApproval))));
    assert_eq!(t.vault.try_propose(&d, &th, &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::BelowApprovalThreshold))));
    t.vault.propose(&d, &(th + 10), &inv(&t), &memo(&t, "x"));
    t.vault.pay(&d, &th, &inv(&t), &memo(&t, "x"));
}

#[test]
fn pause_blocks_agent_and_approvals_but_not_withdraw() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    t.vault.set_paused(&true);
    assert_eq!(t.vault.try_propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x")), Err(Ok(ce(Error::Paused))));
    assert_eq!(t.vault.try_check(&d, &USDC, &inv(&t)), Err(Ok(Error::Paused)));
    assert_eq!(t.vault.try_approve(&id), Err(Ok(ce(Error::Paused))));
    let to = Address::generate(&t.env);
    t.vault.withdraw(&to, &USDC);
    assert_eq!(t.token.balance(&to), USDC);
}

/// A16: approval re-checks the cap as it is now, not as it was when proposed.
#[test]
fn approval_uses_the_current_cap() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    let mut tight = rules();
    tight.per_tx_cap = 300 * USDC;
    assert_eq!(t.vault.set_rules(&tight), 0);
    assert_eq!(t.vault.try_approve(&id), Err(Ok(ce(Error::ExceedsPerTxCap))));
    assert_eq!(t.token.balance(&t.supplier), 0);
}

/// A24: proposals do not reserve budget; the second approval hits the daily limit.
#[test]
fn proposals_do_not_reserve_budget() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    let a = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "a"));
    let b = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "b"));
    t.vault.approve(&a);
    assert_eq!(t.vault.try_approve(&b), Err(Ok(ce(Error::ExceedsDailyLimit))));
    assert_eq!(t.vault.get_proposal(&b).unwrap().status, Status::Pending);
}

/// A8: splitting a big invoice into small payments still stops at the daily limit.
#[test]
fn split_payments_stop_at_the_daily_limit() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    for _ in 0..5 {
        t.vault.pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "part"));
    }
    assert_eq!(t.vault.try_pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "part")), Err(Ok(ce(Error::ExceedsDailyLimit))));
    assert_eq!(t.token.balance(&t.supplier), 500 * USDC);
}

/// A21: a refused payment changes nothing: no spend, no id, no invoice.
#[test]
fn refused_payment_changes_no_state() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.vault.pay(&d, &(100 * USDC), &inv(&t), &memo(&t, "x"));
    let i = inv(&t);
    assert_eq!(t.vault.try_pay(&d, &(401 * USDC), &i, &memo(&t, "x")), Err(Ok(ce(Error::ExceedsPerTxCap))));
    assert_eq!(t.vault.spent_in_period(), 100 * USDC);
    assert_eq!(t.vault.invoice_count(), 1);
    assert_eq!(t.vault.pay(&d, &(100 * USDC), &i, &memo(&t, "x")), 2);
}

/// A5: the contract matches invoice numbers exactly. Spelling variants are the
/// app's job (it normalises before calling); this test documents the limit.
#[test]
fn invoice_match_is_exact_text() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.vault.pay(&d, &USDC, &memo(&t, "ACME/INV-1042"), &memo(&t, "x"));
    t.vault.pay(&d, &USDC, &memo(&t, "acme/inv-1042"), &memo(&t, "x"));
    assert_eq!(t.vault.invoice_count(), 2);
}

/// A18: relabelling an allowed payee keeps it payable; the new label lands after the cooling-off.
#[test]
fn relabelling_an_allowed_payee() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    t.vault.queue_allow(&d, &memo(&t, "ACME:Acme Ltd"));
    t.vault.pay(&d, &USDC, &inv(&t), &memo(&t, "x"));
    assert_eq!(t.vault.get_allowlist().get(d.clone()), Some(memo(&t, "supplier-stellar")));
    t.env.ledger().set_timestamp(T0 + 2 * TIMELOCK);
    t.vault.apply_allow(&d);
    assert_eq!(t.vault.get_allowlist().get(d), Some(memo(&t, "ACME:Acme Ltd")));
}

#[test]
fn proposal_edge_cases() {
    let t = setup();
    let d = Destination::Stellar(t.supplier.clone());
    assert_eq!(t.vault.try_reject(&999), Err(Ok(ce(Error::ProposalNotFound))));
    let id = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "x"));
    t.vault.reject(&id);
    assert_eq!(t.vault.try_reject(&id), Err(Ok(ce(Error::ProposalNotPending))));
    // exactly at created + TTL a proposal can still be approved
    let id2 = t.vault.propose(&d, &(350 * USDC), &inv(&t), &memo(&t, "y"));
    t.env.ledger().set_timestamp(T0 + TIMELOCK + PROPOSAL_TTL_SECS);
    t.vault.approve(&id2);
    assert_eq!(t.token.balance(&t.supplier), 350 * USDC);
}

#[test]
fn more_invalid_settings() {
    let t = setup();
    let mut r = rules();
    r.period_secs = 0;
    assert_eq!(t.vault.try_set_rules(&r), Err(Ok(ce(Error::InvalidRules))));
    let mut r = rules();
    r.approval_threshold = 0;
    assert_eq!(t.vault.try_set_rules(&r), Err(Ok(ce(Error::InvalidRules))));
    let to_stellar = Destination::Cctp(STELLAR_CCTP_DOMAIN, t.base_supplier.clone());
    assert_eq!(t.vault.try_queue_allow(&to_stellar, &memo(&t, "x")), Err(Ok(ce(Error::UnsupportedDomain))));
    assert_eq!(t.vault.try_set_cctp(&-1, &1000, &Bytes::new(&t.env)), Err(Ok(ce(Error::InvalidAmount))));
}

/// New views for the dashboard, and the cctp_changed event.
#[test]
fn timelock_and_cctp_are_readable() {
    let t = setup();
    assert_eq!(t.vault.get_timelock(), TIMELOCK);
    assert_eq!(t.vault.get_cctp().max_fee, 0);
    let hook = Bytes::from_array(&t.env, &[1u8; 32]);
    t.vault.set_cctp(&(USDC / 100), &1000, &hook);
    let ev = CctpChanged { max_fee: USDC / 100, min_finality_threshold: 1000, hook_data: hook.clone() };
    assert!(t.env.events().all().filter_by_contract(&t.vault.address).events().contains(&ev.to_xdr(&t.env, &t.vault.address)));
    let c = t.vault.get_cctp();
    assert_eq!((c.max_fee, c.min_finality_threshold, c.hook_data), (USDC / 100, 1000, hook));
    assert_eq!(t.vault.get_admin(), t.admin);
}
