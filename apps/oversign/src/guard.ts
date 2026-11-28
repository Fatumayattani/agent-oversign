import {
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  type KeyPairSigner,
  type TransactionPartialSigner,
} from "@solana/kit";
import {
  decodeMessage,
  evaluate,
  inspectMessage,
  simulateEffects,
  writableAccounts,
  type Evaluation,
  type LoadedPolicy,
} from "@agent-oversign/core";
import { anchorRecordHash } from "./anchor.js";
import { PROGRAM_ID, VERDICT, readOnchainState } from "./program.js";
import { buildEvidence } from "./evidence.js";
import { RPC_URL } from "./config.js";
import { buildBody, signBody, type DecisionRecord } from "./records.js";
import { appendDecision, isFrozen, loadHistory, recordPayment, takeApproval, updateDecision } from "./store.js";

const rpc = createSolanaRpc(RPC_URL);

export type GuardContext = {
  requestKey: string;
  url: string;
  outcome?: { record: DecisionRecord; evaluation: Evaluation; signed: boolean };
};

export class OversignRefusal extends Error {
  constructor(readonly record: DecisionRecord) {
    super(`Oversign ${record.decision}: ${record.reasons.map((reason) => reason.code).join(", ")}`);
  }
}

// The signing boundary. The x402 client builds the payment, but the only way to get
// a signature is through this signer, which checks the exact bytes first.
// The agent never holds the key, so it cannot skip this step. If Supabase cannot be
// reached, a read or write throws and nothing is signed: it fails closed.
// The owner's on-chain kill switch. If the program is configured but the chain can't
// be read, this throws and nothing is signed.
async function frozenOnchain(agent: KeyPairSigner["address"]): Promise<boolean> {
  if (!PROGRAM_ID) return false;
  const state = await readOnchainState(agent);
  return state?.frozen ?? false;
}

export function createGuardedSigner(
  agent: KeyPairSigner,
  attestor: KeyPairSigner,
  policy: LoadedPolicy,
  context: GuardContext,
): TransactionPartialSigner {
  return {
    address: agent.address,
    async signTransactions(transactions, config) {
      for (const transaction of transactions) {
        const messageBytes = new Uint8Array(transaction.messageBytes);
        const started = performance.now();
        const decoded = await decodeMessage(messageBytes, rpc);
        const staticEffects = inspectMessage(decoded);
        const decodedAt = performance.now();
        const simulated = await simulateEffects(
          rpc,
          getBase64EncodedWireTransaction(transaction),
          writableAccounts(decoded),
        );
        const simulatedAt = performance.now();
        const evaluation = evaluate(policy, {
          staticEffects,
          simulated,
          agent: agent.address,
          requestKey: context.requestKey,
          history: await loadHistory(agent.address),
          frozen: (await isFrozen(agent.address)) || (await frozenOnchain(agent.address)),
        });
        const evidence = buildEvidence(staticEffects, simulated, {
          decodeMs: Math.round(decodedAt - started),
          simulateMs: Math.round(simulatedAt - decodedAt),
          evaluateMs: Math.round(performance.now() - simulatedAt),
        });

        // An owner approval can clear a REVIEW for this one payment. It never clears a BLOCK.
        const approvedByOwner =
          evaluation.decision === "REVIEW" &&
          evaluation.payment !== undefined &&
          (await takeApproval(agent.address, context.requestKey, evaluation.payment.payee, evaluation.payment.amount));
        const signed = evaluation.decision === "ALLOW" || approvedByOwner;

        const record = await signBody(
          buildBody({ agent: agent.address, requestKey: context.requestKey, url: context.url, evaluation, messageBytes, approvedByOwner }),
          attestor,
        );
        await appendDecision(record, evidence);
        context.outcome = { record, evaluation, signed };

        anchorRecordHash(attestor, record.recordHash, { agent: agent.address, verdict: VERDICT[record.decision] })
          .then((signature) => updateDecision(record.id, { anchorTransaction: signature }))
          .catch((error: Error) => console.error(`Anchoring ${record.id} failed: ${error.message}`));

        if (!signed) {
          throw new OversignRefusal(record);
        }

        // Counted as spent the moment it is signed, because funds can move even when a
        // server later reports the settlement as pending.
        if (evaluation.payment) {
          await recordPayment(agent.address, record.id, {
            timestamp: Date.now(),
            payee: evaluation.payment.payee,
            amount: evaluation.payment.amount,
            requestKey: context.requestKey,
          });
        }
      }
      return agent.signTransactions(transactions, config);
    },
  };
}
