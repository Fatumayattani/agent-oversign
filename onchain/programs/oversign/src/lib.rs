use anchor_lang::prelude::*;

declare_id!("HU2xH8trPS4uABuiCV48cPpqGjbqNGi8ndWpSwYov8RF");

// Agent Oversign on-chain registry.
//
// One account per agent wallet holds what the owner has committed to publicly:
// the policy in force (its SHA-256 fingerprint), the attestor allowed to record
// decisions, and the kill switch. The Oversign signer reads `frozen` before every
// signature, and only the owner's wallet can change it. Each decision Oversign makes
// is recorded here by the attestor, so anyone can audit the decision log on chain.
#[program]
pub mod oversign {
    use super::*;

    pub fn initialize_agent(ctx: Context<InitializeAgent>, attestor: Pubkey, policy_hash: [u8; 32]) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.owner = ctx.accounts.owner.key();
        config.agent = ctx.accounts.agent.key();
        config.attestor = attestor;
        config.policy_hash = policy_hash;
        config.frozen = false;
        config.decisions = 0;
        config.last_record_hash = [0u8; 32];
        config.bump = ctx.bumps.config;
        emit!(AgentRegistered { agent: config.agent, owner: config.owner, attestor, policy_hash });
        Ok(())
    }

    // The kill switch. Only the owner's wallet can flip it.
    pub fn set_frozen(ctx: Context<OwnerOnly>, frozen: bool) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.frozen = frozen;
        emit!(FreezeChanged { agent: config.agent, frozen });
        Ok(())
    }

    // Commit to a new policy. The fingerprint is what every decision record names.
    pub fn update_policy(ctx: Context<OwnerOnly>, policy_hash: [u8; 32]) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.policy_hash = policy_hash;
        emit!(PolicyUpdated { agent: config.agent, policy_hash });
        Ok(())
    }

    // The attestor records one decision: its record hash and the verdict
    // (0 = allow, 1 = review, 2 = block). An allow can't be recorded while the agent
    // is frozen, but blocks and holds are still logged during a freeze.
    pub fn record_decision(ctx: Context<RecordDecision>, record_hash: [u8; 32], verdict: u8) -> Result<()> {
        require!(verdict <= 2, OversignError::InvalidVerdict);
        let config = &mut ctx.accounts.config;
        require!(!(config.frozen && verdict == 0), OversignError::AgentFrozen);
        config.decisions = config.decisions.checked_add(1).ok_or(OversignError::Overflow)?;
        config.last_record_hash = record_hash;
        emit!(DecisionRecorded {
            agent: config.agent,
            record_hash,
            verdict,
            index: config.decisions,
            policy_hash: config.policy_hash,
        });
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct AgentConfig {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub attestor: Pubkey,
    pub policy_hash: [u8; 32],
    pub frozen: bool,
    pub decisions: u64,
    pub last_record_hash: [u8; 32],
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitializeAgent<'info> {
    #[account(
        init,
        payer = owner,
        space = 8 + AgentConfig::INIT_SPACE,
        seeds = [b"agent", agent.key().as_ref()],
        bump
    )]
    pub config: Account<'info, AgentConfig>,
    #[account(mut)]
    pub owner: Signer<'info>,
    /// CHECK: The agent wallet this registry entry is for. Only its address is stored.
    pub agent: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    #[account(
        mut,
        seeds = [b"agent", config.agent.as_ref()],
        bump = config.bump,
        has_one = owner
    )]
    pub config: Account<'info, AgentConfig>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct RecordDecision<'info> {
    #[account(
        mut,
        seeds = [b"agent", config.agent.as_ref()],
        bump = config.bump,
        has_one = attestor
    )]
    pub config: Account<'info, AgentConfig>,
    pub attestor: Signer<'info>,
}

#[event]
pub struct AgentRegistered {
    pub agent: Pubkey,
    pub owner: Pubkey,
    pub attestor: Pubkey,
    pub policy_hash: [u8; 32],
}

#[event]
pub struct FreezeChanged {
    pub agent: Pubkey,
    pub frozen: bool,
}

#[event]
pub struct PolicyUpdated {
    pub agent: Pubkey,
    pub policy_hash: [u8; 32],
}

#[event]
pub struct DecisionRecorded {
    pub agent: Pubkey,
    pub record_hash: [u8; 32],
    pub verdict: u8,
    pub index: u64,
    pub policy_hash: [u8; 32],
}

#[error_code]
pub enum OversignError {
    #[msg("Verdict must be 0 (allow), 1 (review) or 2 (block).")]
    InvalidVerdict,
    #[msg("The agent is frozen, so an allow can't be recorded.")]
    AgentFrozen,
    #[msg("Decision counter overflowed.")]
    Overflow,
}
