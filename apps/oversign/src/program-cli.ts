import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { loadPolicy } from "@agent-oversign/core";
import { POLICY_PATH, RPC_URL, loadSigner } from "./config.js";
import {
  PROGRAM_ID,
  initializeAgentInstruction,
  readOnchainState,
  setFrozenInstruction,
  updatePolicyInstruction,
} from "./program.js";

const rpc = createSolanaRpc(RPC_URL);
const explorer = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

async function send(payer: KeyPairSigner, instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}\n${explorer(signature)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return signature;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Not confirmed in time: ${explorer(signature)}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const owner = await loadSigner("owner");

  // Sends devnet SOL from the owner wallet.
  if (command === "fund") {
    const [to, sol] = args;
    if (!to || !sol) throw new Error("Usage: fund <address> <sol>");
    const signature = await send(owner, [
      getTransferSolInstruction({ source: owner, destination: address(to), amount: lamports(BigInt(Math.round(Number(sol) * 1e9))) }),
    ]);
    console.log(`Sent ${sol} SOL to ${to}\n${explorer(signature)}`);
    return;
  }

  if (!PROGRAM_ID) throw new Error("Set OVERSIGN_PROGRAM_ID in .env to the deployed program's address first.");
  const agent = await loadSigner("agent");
  const attestor = await loadSigner("attestor");
  const policy = loadPolicy(POLICY_PATH);

  if (command === "init") {
    const signature = await send(owner, [await initializeAgentInstruction(owner, agent.address, attestor.address, policy.hash)]);
    console.log(`Registered agent ${agent.address} with policy ${policy.hash.slice(0, 16)}...\n${explorer(signature)}`);
  } else if (command === "freeze" || command === "unfreeze") {
    const signature = await send(owner, [await setFrozenInstruction(owner, agent.address, command === "freeze")]);
    console.log(`${command === "freeze" ? "Frozen" : "Unfrozen"} on chain by the owner wallet.\n${explorer(signature)}`);
  } else if (command === "policy") {
    const signature = await send(owner, [await updatePolicyInstruction(owner, agent.address, policy.hash)]);
    console.log(`Policy fingerprint updated to ${policy.hash.slice(0, 16)}...\n${explorer(signature)}`);
  } else if (command !== "status") {
    throw new Error("Commands: fund <address> <sol>, init, status, freeze, unfreeze, policy");
  }

  const state = await readOnchainState(agent.address);
  if (!state) {
    console.log("This agent isn't registered in the program yet. Run: npm run program:init");
    return;
  }
  console.log(`\nProgram ${PROGRAM_ID}`);
  console.log(`Agent record ${state.config}`);
  console.log(`  Owner: ${state.owner}`);
  console.log(`  Attestor: ${state.attestor}`);
  console.log(`  Policy fingerprint: ${state.policyHash}${state.policyHash === policy.hash ? " (matches the loaded policy)" : " (DIFFERS from the loaded policy)"}`);
  console.log(`  Frozen: ${state.frozen ? "yes" : "no"}`);
  console.log(`  Decisions recorded: ${state.decisions}`);
  console.log(`  https://explorer.solana.com/address/${state.config}?cluster=devnet`);
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
