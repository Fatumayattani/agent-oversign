import {
  address,
  appendTransactionMessageInstruction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { MEMO_PROGRAM } from "@agent-oversign/core";
import { RPC_URL } from "./config.js";
import { PROGRAM_ID, readOnchainState, recordDecisionInstruction } from "./program.js";

const rpc = createSolanaRpc(RPC_URL);
export const ANCHOR_PREFIX = "oversign:v1:";

// Whether this agent is registered in the Oversign program, checked once.
const registered = new Map<string, Promise<boolean>>();
function isRegistered(agent: Address): Promise<boolean> {
  if (!PROGRAM_ID) return Promise.resolve(false);
  if (!registered.has(agent)) registered.set(agent, readOnchainState(agent).then((state) => state !== undefined));
  return registered.get(agent)!;
}

// Writes the record hash to Solana in a memo signed by the attestor. Once confirmed,
// the record cannot be changed without the change being visible. When the agent is
// registered in the Oversign program, the same transaction also records the decision
// in the program's log.
export async function anchorRecordHash(
  attestor: KeyPairSigner,
  recordHash: string,
  decision?: { agent: Address; verdict: number },
): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const programInstruction =
    decision && (await isRegistered(decision.agent))
      ? await recordDecisionInstruction(attestor, decision.agent, recordHash, decision.verdict)
      : undefined;
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(attestor, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) =>
      appendTransactionMessageInstruction(
        { programAddress: address(MEMO_PROGRAM), data: new TextEncoder().encode(`${ANCHOR_PREFIX}${recordHash}`) },
        m,
      ),
    (m) => (programInstruction ? appendTransactionMessageInstruction(programInstruction, m) : m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err) throw new Error(`Anchor transaction failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      return signature;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Anchor transaction was not confirmed in time.");
}

// Reads the memo back from the chain, for verification.
export async function readAnchoredHash(signature: string): Promise<string | undefined> {
  const transaction = await rpc
    .getTransaction(signature as Signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 })
    .send();
  const logs = transaction?.meta?.logMessages ?? [];
  const memoLog = logs.find((line) => line.includes(ANCHOR_PREFIX));
  const match = memoLog?.match(/oversign:v1:([0-9a-f]{64})/);
  return match?.[1];
}
