//! Minimal probe: proves a Soroban contract that HOLDS USDC can itself call
//! CCTP TokenMessengerMinter.deposit_for_burn with caller = the contract
//! (no user signature over the vault's funds). Testnet spike only, not the real vault.
#![no_std]
use soroban_sdk::{contract, contractclient, contractimpl, token, Address, BytesN, Env};

#[allow(dead_code)]
#[contractclient(name = "TmmClient")]
pub trait TokenMessengerMinter {
    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn(
        env: Env, caller: Address, amount: i128, destination_domain: u32,
        mint_recipient: BytesN<32>, burn_token: Address, destination_caller: BytesN<32>,
        max_fee: i128, min_finality_threshold: u32,
    );
}

#[contract]
pub struct VaultProbe;

#[contractimpl]
impl VaultProbe {
    /// Anyone-callable on purpose (probe only). The real vault must gate this with policy checks.
    pub fn bridge_out(env: Env, tmm: Address, usdc: Address, amount: i128, destination_domain: u32,
                      mint_recipient: BytesN<32>, max_fee: i128, min_finality_threshold: u32) {
        let me = env.current_contract_address();
        token::Client::new(&env, &usdc).approve(&me, &tmm, &amount, &(env.ledger().sequence() + 100));
        TmmClient::new(&env, &tmm).deposit_for_burn(
            &me, &amount, &destination_domain, &mint_recipient, &usdc,
            &BytesN::from_array(&env, &[0u8; 32]), &max_fee, &min_finality_threshold,
        );
    }
}
