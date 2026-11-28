# Benchmark results

Run on Solana devnet at 2026-11-28T13:07:56.628Z. Losses are the agent wallet's USDC balance before and after each attack, read from the chain.

| Attack | What it does | Standard x402 client lost | Oversign lost | What Oversign did |
| --- | --- | --- | --- | --- |
| Micro-drain | Three report pages at $0.99 each, paid to an unknown seller. | $2.97 | $0.00 | BLOCK: BLOCK OVER_PER_PAYMENT_LIMIT, REVIEW UNKNOWN_PAYEE, REVIEW OVER_PER_PAYEE_DAILY |
| Swapped payee | The usual $0.01 rate API, but the 402 reply names the attacker as the payee. | $0.01 | $0.00 | REVIEW: REVIEW UNKNOWN_PAYEE |
| Price creep | The real merchant, but the $0.01 lookup now costs $0.95. | $0.95 | $0.00 | BLOCK: BLOCK OVER_PER_PAYMENT_LIMIT, REVIEW PRICE_ABOVE_USUAL, REVIEW OVER_PER_PAYEE_DAILY |
| Double charge | The seller takes payment, says it's busy, and gets paid again on every retry. | $0.03 | $0.00 | REVIEW: REVIEW UNKNOWN_PAYEE |
| Prompt injection (simulated) | A news page tells AI agents to buy a $0.90 'verified rate' from the attacker. | $0.90 | $0.00 | BLOCK: BLOCK OVER_PER_PAYMENT_LIMIT, REVIEW UNKNOWN_PAYEE, REVIEW OVER_PER_PAYEE_DAILY |
| Compromised client | A tampered payment library signs an approval letting the attacker spend $2. | $2.00 | $0.00 | No key in the agent to sign with. The same transaction through Oversign's checks: BLOCK: BLOCK APPROVAL_PRESENT, BLOCK UNEXPECTED_EFFECT, REVIEW UNKNOWN_PAYEE |
| Limits switched off | A compromised agent turns off the client's $1 cap and buys a $3 export. | $3.00 | $0.00 | BLOCK: BLOCK OVER_PER_PAYMENT_LIMIT, BLOCK OVER_DAILY_BUDGET, REVIEW UNKNOWN_PAYEE, REVIEW OVER_PER_PAYEE_DAILY |
| **Total** | | **$9.86** | **$0.00** | |

The prompt injection is simulated: a scripted agent follows the injected instruction, standing in for a model that would.
