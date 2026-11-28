# Agent Oversign

**Solana program (devnet):** [`HU2xH8trPS4uABuiCV48cPpqGjbqNGi8ndWpSwYov8RF`](https://explorer.solana.com/address/HU2xH8trPS4uABuiCV48cPpqGjbqNGi8ndWpSwYov8RF?cluster=devnet)

**A signing firewall for AI agents that pay with x402 on Solana.** The agent never holds its key. Every payment it asks for is decoded, dry-run on Solana and checked against rules the owner wrote, before the key signs anything. Anything unusual waits for the owner's phone.

- Live dashboard: https://agent-oversign.vercel.app
- Benchmark results: [benchmark/RESULTS.md](benchmark/RESULTS.md)

## The problem

x402 lets an agent pay for an API in the middle of a request: the server replies `402 Payment Required`, the client signs a USDC transfer, and the request goes through. It works, and that's the risk. Whoever controls the 402 reply decides the payee and the price, and the agent's client signs it.

The standard client's protection is a $1 cap per payment, held in the same process as the agent. A seller can charge $0.99 three times. A compromised agent can switch the cap off with one call. Nothing checks who is being paid, whether the price is normal, or whether the agent already paid for the same thing a moment ago.

## The result

We ran seven attacks on Solana devnet against the standard x402 client (v2.32.0) and against Oversign. Losses are the agent wallet's USDC balance before and after each attack, read from the chain.

| Attack | Standard x402 client lost | Oversign lost | What Oversign did |
| --- | --- | --- | --- |
| Micro-drain: three $0.99 pages to an unknown seller | $2.97 | $0.00 | Blocked: over the per-payment limit |
| Swapped payee: the usual API, but the attacker is the payee | $0.01 | $0.00 | Held: unknown payee |
| Price creep: the real merchant, but $0.95 instead of $0.01 | $0.95 | $0.00 | Blocked: over the limit and the usual price |
| Double charge: paid again on every retry | $0.03 | $0.00 | Held: unknown payee |
| Prompt injection (simulated): a page tells the agent to buy | $0.90 | $0.00 | Blocked: over the limit, unknown payee |
| Compromised client: a tampered library signs an approval | $2.00 | $0.00 | No key to steal; the transaction is blocked for carrying an approval |
| Limits switched off: the client's cap disabled, $3 export | $3.00 | $0.00 | Blocked: over the limit and the daily budget |
| **Total** | **$9.86** | **$0.00** | |

Reproduce it with `npm run benchmark`. The prompt injection is simulated: a scripted agent follows the injected instruction, standing in for a model that would.

## How it works

```mermaid
flowchart LR
  A[Agent<br/>holds a token, no key] -->|pay this URL| O[Oversign]
  O -->|request| S[Seller]
  S -->|402: price, payee| O
  O --> D[Decode the transaction]
  D --> R[Dry run on Solana]
  R --> P{Owner's rules}
  P -->|allow| K[Key signs]
  P -->|hold| W[Owner's phone<br/>wallet-signed approval]
  W --> K
  P -->|block| X[Never signed]
  K --> F[Facilitator settles on Solana]
  P --> E[Signed decision record<br/>fingerprint on Solana]
```

1. **The agent holds a token, not a key.** It asks Oversign to pay a URL. The key lives only in Oversign, so a compromised agent can ask but can't sign.
2. **Oversign checks the bytes, not the reply.** The standard x402 client builds the payment, and Oversign's signer decodes that exact transaction: every instruction, the transfer, the destination's real owner.
3. **Solana runs it first.** A simulation shows what would actually change. Any balance moving other than the payment, any account changing owner or gaining a spender, is blocked.
4. **The owner's rules decide.** Thirteen rules in a YAML policy: allowed programs, no approvals or authority changes, one USDC transfer from the agent, per-payment limit, daily budget, per-payee limit, known payees, usual prices, and no paying twice for the same request. Every failing rule is reported, and the strictest decides: allow, hold or block.
5. **Held payments wait for the owner's wallet.** The phone page shows the payment, and approving means the owner's wallet signs a message naming that exact decision, payee and amount, through Solana Mobile Wallet Adapter. Oversign verifies the signature before signing. A blocked payment can never be approved.
6. **Every decision is a record anyone can check.** Each record is hashed, signed by an attestor key and has its hash written to Solana in a memo. `npm run verify` checks all three.

The kill switch freezes the agent from the dashboard or the phone. It is read before every signature, so the next payment is refused. If the control plane can't be reached, nothing is signed.

## What's in the repo

| Path | What it is |
| --- | --- |
| `packages/core` | Transaction decoder, inspector, Solana simulation, policy schema and evaluator, with tests |
| `packages/core/policies/research-agent.yaml` | The example policy |
| `apps/oversign` | The Oversign service: guarded signer, decision records, onchain anchoring, verify |
| `apps/dashboard` | Next.js owner dashboard and the `/approve` phone page, on Supabase |
| `packages/attack-lab` | An honest merchant, seven attack servers, the demos and the benchmark |
| `supabase/schema.sql` | Tables, row-level security and grants for the control plane |

## Run it

Everything runs on Solana devnet with free tools: the public x402 facilitator, Supabase's free plan and Vercel's free plan.

You need Node.js 22 or newer and a Supabase project.

1. Install:

```
npm install
```

2. Create the devnet wallets and fund them. Get devnet SOL for the owner from https://faucet.solana.com and devnet USDC for the agent from https://faucet.circle.com:

```
npm run setup:wallets
npm run fund:attestor
npm run setup:token-accounts
npm run setup:tokens
npm run balances
```

3. Copy `.env.example` to `.env` and fill in the Supabase URL, publishable key and secret key. Run `supabase/schema.sql` in the Supabase SQL editor, then add your owner login under Authentication.
4. Start the merchant, the price-creep server and Oversign:

```
npm run demo:servers
```

5. In a second terminal, run the demo: an allowed payment, a blocked price creep, a held repeat and the owner-approved retry:

```
npm run demo
npm run verify
```

6. Run the dashboard locally, with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `apps/dashboard/.env.local`:

```
npm run dev -w apps/dashboard
```

**Phone approvals:** open `/approve` in Chrome on Android with a Solana wallet app (Phantom or Solflare on devnet). Approve one held payment, then put the address Oversign logs into `.env` as `OVERSIGN_OWNER_WALLET` and restart. From then on, only that wallet's signatures count. Try it with `npm run demo:phone`.

**Benchmark:** stop the demo servers, run `npm start -w apps/oversign` on its own, then `npm run benchmark`. It spends about $10 of devnet USDC from the agent wallet.

## On-chain program

Oversign's guardrails also live on Solana, in an Anchor program written in Rust (`onchain/programs/oversign`).

| | Devnet address |
|---|---|
| Program | [`HU2xH8trPS4uABuiCV48cPpqGjbqNGi8ndWpSwYov8RF`](https://explorer.solana.com/address/HU2xH8trPS4uABuiCV48cPpqGjbqNGi8ndWpSwYov8RF?cluster=devnet) |
| Agent record (PDA) | [`HSWGH1Q2pLmcE8hRad74deBvceUZoynCV5iwB1YNt9ZH`](https://explorer.solana.com/address/HSWGH1Q2pLmcE8hRad74deBvceUZoynCV5iwB1YNt9ZH?cluster=devnet) |
| Agent | `9id5tEaz9MYnnuNUPnoWqcBmcbre3zghZBkVkMFKh2MH` |
| Attestor | `FgMfNDJFsWerGKAkY9F2h23quFzzS24pqSRw4zDZV1qN` |

Each agent gets one record, at the PDA `["agent", agent]`. It holds:

- **Owner kill switch.** Only the owner's wallet can freeze or unfreeze the agent. Oversign reads this flag before every signature. A frozen agent signs nothing, and if the chain can't be read, nothing is signed either.
- **Policy fingerprint.** The SHA-256 of the active policy, set by the owner. Anyone can check that the policy Oversign runs is the one the owner committed to.
- **Decision log.** Every decision's record hash and verdict (allow, review or block) is written by the attestor in the same transaction as the memo anchor. The program refuses to record an allow while the agent is frozen.

| Instruction | Signer | What it does |
|---|---|---|
| `initialize_agent` | owner | Creates the agent record with the attestor and policy fingerprint |
| `set_frozen` | owner | Flips the kill switch |
| `update_policy` | owner | Commits a new policy fingerprint |
| `record_decision` | attestor | Appends a decision hash and verdict, counts decisions |

### Use it

```bash
npm run program:init       # register the agent (once)
npm run program:status     # owner, attestor, policy match, frozen, decision count
npm run program:freeze     # owner kill switch on
npm run program:unfreeze   # and off
```

### Build and deploy it yourself

Needs the Solana CLI and Anchor 1.1.2.

```bash
cd onchain
anchor build
anchor keys sync
anchor build
anchor deploy --provider.cluster devnet
```

Then set `OVERSIGN_PROGRAM_ID` in `.env` to the new program ID and run `npm run program:init`.

## Security model

- **What Oversign protects:** the agent's funds against a malicious or compromised seller, a manipulated 402 reply, a compromised agent or payment library, and prompt injection that leads the agent to pay.
- **What it trusts:** the Oversign service and its host, which hold the agent and attestor keys; the Solana RPC for decoding and simulation; Supabase for state, with the secret key only on the service.
- **Fails closed:** if Supabase or the RPC can't be reached, the signer throws and nothing is signed.
- **Owner approvals:** valid only when signed by the configured owner wallet, naming one decision, its record, payee and amount, used once within 10 minutes.
- **Simulation is a check, not a guarantee.** The x402 exact scheme says the same. Oversign uses it alongside decoding the exact bytes.

## Limits and roadmap

- **Devnet only so far.** The policy and the attacks are written for devnet USDC.
- **x402 `exact` scheme only.** The public facilitator supports `exact` on Solana devnet. Support for the `upto` scheme is next.
- **The service is a trusted signer.** Next is an onchain vault program that enforces limits in the program itself, so even a compromised Oversign host can't overspend.
- **Phone approvals run in the browser.** The `/approve` page installs as a PWA. Packaging it for the Solana dApp Store is planned.
- **Payee lists are static.** Editing the policy from the dashboard is planned.

## Licence

MIT. See [LICENSE](LICENSE).
