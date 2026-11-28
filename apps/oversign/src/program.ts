import { createHash } from "node:crypto";
import {
  address,
  createSolanaRpc,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { RPC_URL } from "./config.js";

// Client for the Oversign on-chain program (onchain/programs/oversign). It holds, per
// agent, the owner's kill switch, the committed policy fingerprint and the decision
// log. Instructions are encoded with Anchor's layout, so no extra client is needed.

export const PROGRAM_ID: Address | undefined = process.env.OVERSIGN_PROGRAM_ID
  ? address(process.env.OVERSIGN_PROGRAM_ID.trim())
  : undefined;

const rpc = createSolanaRpc(RPC_URL);
const sha256 = (text: string) => createHash("sha256").update(text).digest();
const discriminator = (name: string) => Uint8Array.from(sha256(`global:${name}`).subarray(0, 8));
const ACCOUNT_DISCRIMINATOR = Uint8Array.from(sha256("account:AgentConfig").subarray(0, 8));

export const VERDICT = { ALLOW: 0, REVIEW: 1, BLOCK: 2 } as const;

export async function configAddress(agent: Address): Promise<Address> {
  if (!PROGRAM_ID) throw new Error("OVERSIGN_PROGRAM_ID is not set in .env.");
  const [pda] = await getProgramDerivedAddress({
    programAddress: PROGRAM_ID,
    seeds: [new TextEncoder().encode("agent"), getAddressEncoder().encode(agent)],
  });
  return pda;
}

export type OnchainState = {
  config: Address;
  owner: Address;
  agent: Address;
  attestor: Address;
  policyHash: string;
  frozen: boolean;
  decisions: bigint;
  lastRecordHash: string;
};

// Reads the agent's registry account. Undefined if it hasn't been created yet.
export async function readOnchainState(agent: Address): Promise<OnchainState | undefined> {
  const config = await configAddress(agent);
  const { value } = await rpc.getAccountInfo(config, { encoding: "base64" }).send();
  if (!value) return undefined;
  if (value.owner !== PROGRAM_ID) throw new Error(`Account ${config} isn't owned by the Oversign program.`);
  const data = Buffer.from(value.data[0], "base64");
  if (!data.subarray(0, 8).equals(Buffer.from(ACCOUNT_DISCRIMINATOR))) {
    throw new Error(`Account ${config} isn't an Oversign agent record.`);
  }
  const decode = getAddressDecoder();
  const key = (offset: number) => decode.decode(data.subarray(offset, offset + 32));
  return {
    config,
    owner: key(8),
    agent: key(40),
    attestor: key(72),
    policyHash: data.subarray(104, 136).toString("hex"),
    frozen: data[136] === 1,
    decisions: data.readBigUInt64LE(137),
    lastRecordHash: data.subarray(145, 177).toString("hex"),
  };
}

const hex32 = (value: string) => {
  const bytes = Buffer.from(value, "hex");
  if (bytes.length !== 32) throw new Error("Expected a 32-byte hex value.");
  return bytes;
};

const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

export async function initializeAgentInstruction(
  owner: TransactionSigner,
  agent: Address,
  attestor: Address,
  policyHash: string,
): Promise<Instruction> {
  const config = await configAddress(agent);
  return {
    programAddress: PROGRAM_ID!,
    accounts: [
      { address: config, role: 1 },
      { address: owner.address, role: 3, signer: owner },
      { address: agent, role: 0 },
      { address: SYSTEM_PROGRAM, role: 0 },
    ],
    data: Buffer.concat([discriminator("initialize_agent"), Buffer.from(getAddressEncoder().encode(attestor)), hex32(policyHash)]),
  } as Instruction;
}

export async function setFrozenInstruction(owner: TransactionSigner, agent: Address, frozen: boolean): Promise<Instruction> {
  const config = await configAddress(agent);
  return {
    programAddress: PROGRAM_ID!,
    accounts: [
      { address: config, role: 1 },
      { address: owner.address, role: 2, signer: owner },
    ],
    data: Buffer.concat([discriminator("set_frozen"), Buffer.from([frozen ? 1 : 0])]),
  } as Instruction;
}

export async function updatePolicyInstruction(owner: TransactionSigner, agent: Address, policyHash: string): Promise<Instruction> {
  const config = await configAddress(agent);
  return {
    programAddress: PROGRAM_ID!,
    accounts: [
      { address: config, role: 1 },
      { address: owner.address, role: 2, signer: owner },
    ],
    data: Buffer.concat([discriminator("update_policy"), hex32(policyHash)]),
  } as Instruction;
}

export async function recordDecisionInstruction(
  attestor: TransactionSigner,
  agent: Address,
  recordHash: string,
  verdict: number,
): Promise<Instruction> {
  const config = await configAddress(agent);
  return {
    programAddress: PROGRAM_ID!,
    accounts: [
      { address: config, role: 1 },
      { address: attestor.address, role: 2, signer: attestor },
    ],
    data: Buffer.concat([discriminator("record_decision"), hex32(recordHash), Buffer.from([verdict])]),
  } as Instruction;
}
