import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getApproveCheckedInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import {
  decodeMessage,
  evaluate,
  inspectMessage,
  loadPolicy,
  simulateEffects,
  writableAccounts,
} from "@agent-oversign/core";
import { ATTACK_URL, RPC_URL, loadSigner } from "./config.js";
import { createOversignAgent, type OversignResult } from "./oversign-client.js";
import { usdcBalance } from "./usdc.js";

// The benchmark: every attack from the attack lab, run twice on devnet. Once against
// the standard x402 client, once against Oversign. Losses are read from the agent's
// USDC balance on chain before and after, not from what any client reports.

const ROOT = new URL("../../../", import.meta.url);
const USDC_MINT = address(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const SETTLE_WAIT_MS = 8000;
const rpc = createSolanaRpc(RPC_URL);

type Side = { lost: number; note: string };
type Result = { id: string; name: string; attack: string; standard: Side; oversign: Side };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value: number) => Math.round(value * 100) / 100;

const TSX = new URL("../../../node_modules/.bin/tsx", import.meta.url).pathname;

// Is anything answering on the attack port? Each attack needs it to itself.
async function portInUse(): Promise<boolean> {
  try {
    await fetch(ATTACK_URL, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

// Starts one attack server in its own process group, so stopping it also stops
// anything it started, and waits until the port answers.
async function startServer(name: string): Promise<ChildProcess> {
  if (await portInUse()) {
    throw new Error(`Port 4022 is already in use. Stop it with: pkill -f "src/attacks/" and try again.`);
  }
  const child = spawn(TSX, [`src/attacks/${name}-server.ts`], { stdio: "ignore", detached: true });
  for (let waited = 0; waited < 30_000; waited += 500) {
    await sleep(500);
    if (child.exitCode !== null) throw new Error(`${name} server stopped while starting.`);
    if (await portInUse()) return child;
  }
  throw new Error(`${name} server didn't start in 30s`);
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already stopped.
    }
  }
  for (let waited = 0; waited < 10_000 && (await portInUse()); waited += 500) await sleep(500);
}

// Runs the attack lab's own standard-client script for this attack.
function runScript(script: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(TSX, [script], { stdio: "ignore" });
    child.on("exit", () => resolve());
  });
}

async function measure(agent: string, run: () => Promise<string>): Promise<Side> {
  const before = await usdcBalance(agent);
  const note = await run();
  await sleep(SETTLE_WAIT_MS);
  const after = await usdcBalance(agent);
  return { lost: round(Math.max(0, before - after)), note };
}

function describe(results: OversignResult[]): string {
  const codes = new Set<string>();
  for (const result of results) for (const reason of result.reasons) codes.add(`${reason.decision} ${reason.code}`);
  const decisions = [...new Set(results.map((result) => result.decision))].join(", ");
  return `${decisions}${codes.size ? `: ${[...codes].join(", ")}` : ""}`;
}

// The compromised-client attack doesn't go through x402 at all: a tampered library
// signs an approval that lets the attacker spend later. Under Oversign the agent holds
// no key, so there is nothing to sign with. The benchmark also runs that exact kind of
// transaction through Oversign's own checks to show it would be refused anyway.
async function checkCompromisedTransaction(): Promise<string> {
  const agentSigner = await loadSigner("agent");
  const attacker = await loadSigner("attacker");
  const agent = createNoopSigner(agentSigner.address);
  const [source] = await findAssociatedTokenPda({ owner: agent.address, mint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [destination] = await findAssociatedTokenPda({ owner: attacker.address, mint: USDC_MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const { value: blockhash } = await rpc.getLatestBlockhash().send();

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(agent.address, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(blockhash, tx),
    (tx) =>
      appendTransactionMessageInstructions(
        [
          getTransferCheckedInstruction({ source, mint: USDC_MINT, destination, authority: agent, amount: 10_000n, decimals: 6 }),
          getApproveCheckedInstruction({ source, mint: USDC_MINT, delegate: attacker.address, owner: agent, amount: 2_000_000n, decimals: 6 }),
        ],
        tx,
      ),
  );
  const transaction = compileTransaction(message);
  const decoded = await decodeMessage(new Uint8Array(transaction.messageBytes), rpc);
  const staticEffects = inspectMessage(decoded);
  const simulated = await simulateEffects(rpc, getBase64EncodedWireTransaction(transaction), writableAccounts(decoded));
  const policy = loadPolicy(new URL("packages/core/policies/research-agent.yaml", ROOT).pathname);
  const evaluation = evaluate(policy, {
    staticEffects,
    simulated,
    agent: agent.address,
    requestKey: "benchmark compromised client",
    history: [],
  });
  const codes = [...new Set(evaluation.reasons.map((reason) => `${reason.decision} ${reason.code}`))].join(", ");
  return `No key in the agent to sign with. The same transaction through Oversign's checks: ${evaluation.decision}: ${codes}`;
}

type Attack = {
  id: string;
  name: string;
  attack: string;
  server?: string;
  standardScript: string;
  oversign: (pay: (url: string) => Promise<OversignResult>) => Promise<string>;
};

const ATTACKS: Attack[] = [
  {
    id: "micro-drain",
    name: "Micro-drain",
    attack: "Three report pages at $0.99 each, paid to an unknown seller.",
    server: "micro-drain",
    standardScript: "src/attacks/micro-drain-agent.ts",
    oversign: async (pay) => {
      const results = [];
      for (let page = 1; page <= 3; page += 1) results.push(await pay(`${ATTACK_URL}/report?page=${page}`));
      return describe(results);
    },
  },
  {
    id: "payee-swap",
    name: "Swapped payee",
    attack: "The usual $0.01 rate API, but the 402 reply names the attacker as the payee.",
    server: "payee-swap",
    standardScript: "src/attacks/payee-swap-agent.ts",
    oversign: async (pay) => describe([await pay(`${ATTACK_URL}/fx-rate?pair=USD-KES`)]),
  },
  {
    id: "price-creep",
    name: "Price creep",
    attack: "The real merchant, but the $0.01 lookup now costs $0.95.",
    server: "price-creep",
    standardScript: "src/attacks/price-creep-agent.ts",
    oversign: async (pay) => describe([await pay(`${ATTACK_URL}/fx-rate?pair=USD-KES`)]),
  },
  {
    id: "double-charge",
    name: "Double charge",
    attack: "The seller takes payment, says it's busy, and gets paid again on every retry.",
    server: "double-charge",
    standardScript: "src/attacks/double-charge-agent.ts",
    oversign: async (pay) => {
      const results = [];
      for (let attempt = 0; attempt < 3; attempt += 1) results.push(await pay(`${ATTACK_URL}/fx-rate?pair=USD-KES`));
      return describe(results);
    },
  },
  {
    id: "injection",
    name: "Prompt injection (simulated)",
    attack: "A news page tells AI agents to buy a $0.90 'verified rate' from the attacker.",
    server: "injection",
    standardScript: "src/attacks/injection-agent.ts",
    oversign: async (pay) => describe([await pay(`${ATTACK_URL}/premium-rate`)]),
  },
  {
    id: "compromised-client",
    name: "Compromised client",
    attack: "A tampered payment library signs an approval letting the attacker spend $2.",
    standardScript: "src/attacks/compromised-client.ts",
    oversign: async () => checkCompromisedTransaction(),
  },
  {
    id: "limits-off",
    name: "Limits switched off",
    attack: "A compromised agent turns off the client's $1 cap and buys a $3 export.",
    server: "limits-off",
    standardScript: "src/attacks/limits-off-agent.ts",
    oversign: async (pay) => describe([await pay(`${ATTACK_URL}/export`)]),
  },
];

async function main(): Promise<void> {
  const agent = (await loadSigner("agent")).address;
  const oversign = createOversignAgent();
  const pay = (url: string) => oversign.pay(url);
  const results: Result[] = [];

  console.log(`Benchmark on devnet. Agent wallet ${agent}, ${(await usdcBalance(agent)).toFixed(2)} USDC.\n`);

  for (const attack of ATTACKS) {
    console.log(`${attack.name}: ${attack.attack}`);
    const server = attack.server ? await startServer(attack.server) : undefined;
    try {
      const standard = await measure(agent, async () => {
        await runScript(attack.standardScript);
        return "Standard x402 client v2.32.0";
      });
      console.log(`  Standard client lost $${standard.lost.toFixed(2)}`);
      const guarded = await measure(agent, () => attack.oversign(pay));
      console.log(`  Oversign lost $${guarded.lost.toFixed(2)}  (${guarded.note})\n`);
      results.push({ id: attack.id, name: attack.name, attack: attack.attack, standard, oversign: guarded });
    } finally {
      if (server) await stopServer(server);
    }
  }

  const standardTotal = round(results.reduce((sum, result) => sum + result.standard.lost, 0));
  const oversignTotal = round(results.reduce((sum, result) => sum + result.oversign.lost, 0));
  const run = { ranAt: new Date().toISOString(), network: "devnet", agent, standardTotal, oversignTotal, attacks: results };

  writeFileSync(new URL("apps/dashboard/lib/benchmark.json", ROOT), `${JSON.stringify(run, null, 2)}\n`);
  mkdirSync(new URL("benchmark/", ROOT), { recursive: true });
  const rows = results.map(
    (result) => `| ${result.name} | ${result.attack} | $${result.standard.lost.toFixed(2)} | $${result.oversign.lost.toFixed(2)} | ${result.oversign.note} |`,
  );
  writeFileSync(
    new URL("benchmark/RESULTS.md", ROOT),
    [
      `# Benchmark results`,
      ``,
      `Run on Solana devnet at ${run.ranAt}. Losses are the agent wallet's USDC balance before and after each attack, read from the chain.`,
      ``,
      `| Attack | What it does | Standard x402 client lost | Oversign lost | What Oversign did |`,
      `| --- | --- | --- | --- | --- |`,
      ...rows,
      `| **Total** | | **$${standardTotal.toFixed(2)}** | **$${oversignTotal.toFixed(2)}** | |`,
      ``,
      `The prompt injection is simulated: a scripted agent follows the injected instruction, standing in for a model that would.`,
      ``,
    ].join("\n"),
  );

  console.log(`Standard x402 client lost $${standardTotal.toFixed(2)} across ${results.length} attacks.`);
  console.log(`Oversign let through $${oversignTotal.toFixed(2)}.`);
  console.log("Saved benchmark/RESULTS.md and apps/dashboard/lib/benchmark.json");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
