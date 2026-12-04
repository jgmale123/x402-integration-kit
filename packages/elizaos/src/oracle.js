// Added by Blockchain IQ (see CHANGES.md): the BIQ Signed Oracle (SOTO).
// A signed BIQ Price report is checked two ways before it is returned to the agent:
//   1. locally: the EIP-712 signature must recover to Blockchain IQ's pinned signer address;
//   2. on-chain (when the wallet provider can read contracts): BIQVerifier.isValid on Base mainnet.
// Verification never signs, pays or sends a transaction.
import { recoverTypedDataAddress } from "viem";

export const ORACLE = Object.freeze({
  resource: "oracle-price",
  chainId: 8453,
  verifier: "0x1ab62916a7978d7d700930bc9176533ce16bd330",
  signer: "0x92AACe6225d11efCa7eCc47e247C588C8B4Ef681",
  keysUrl: "https://www.blockchainiq.co/api/x402/v1/oracle/keys",
  logUrl: "https://www.blockchainiq.co/api/x402/v1/oracle/log/",
});

const REPORT_TYPES = {
  Report: [
    { name: "feedId", type: "bytes32" },
    { name: "value", type: "int256" },
    { name: "decimals", type: "uint8" },
    { name: "observedAt", type: "uint64" },
    { name: "expiresAt", type: "uint64" },
    { name: "metaHash", type: "bytes32" },
  ],
};
const REPORT_TUPLE = { name: "r", type: "tuple", components: REPORT_TYPES.Report };
export const VERIFIER_ABI = [
  { type: "function", name: "isValid", stateMutability: "view", inputs: [REPORT_TUPLE, { name: "signature", type: "bytes" }], outputs: [{ name: "", type: "bool" }] },
];

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const DEC = /^-?\d{1,78}$/;

/** Turns a report as returned by the API (decimal strings) into typed values; throws on anything malformed. */
export function toReport(r) {
  if (!r || !HEX32.test(r.feedId) || !HEX32.test(r.metaHash) || !DEC.test(String(r.value)) || !DEC.test(String(r.observedAt)) ||
      !DEC.test(String(r.expiresAt)) || !Number.isInteger(r.decimals) || r.decimals < 0 || r.decimals > 36) {
    throw new Error("malformed report");
  }
  return { feedId: r.feedId, value: BigInt(r.value), decimals: r.decimals, observedAt: BigInt(r.observedAt), expiresAt: BigInt(r.expiresAt), metaHash: r.metaHash };
}

/**
 * Checks a report and signature. Returns { signerMatches, onChainValid, expired, observedAt, expiresAt }.
 * onChainValid is null when no readContract is given (local check only).
 */
export async function verifyReport(report, signature, { readContract, now = Date.now() } = {}) {
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error("malformed signature");
  const r = toReport(report);
  const recovered = await recoverTypedDataAddress({
    domain: { name: "BIQ Oracle", version: "1", chainId: ORACLE.chainId, verifyingContract: ORACLE.verifier },
    types: REPORT_TYPES, primaryType: "Report", message: r, signature,
  }).catch(() => null);
  let onChainValid = null;
  if (typeof readContract === "function") {
    onChainValid = await readContract({ address: ORACLE.verifier, abi: VERIFIER_ABI, functionName: "isValid", args: [r, signature] })
      .then((v) => v === true)
      .catch(() => false);
  }
  return {
    signerMatches: !!recovered && recovered.toLowerCase() === ORACLE.signer.toLowerCase(),
    onChainValid,
    expired: Number(r.expiresAt) * 1000 <= now,
    observedAt: new Date(Number(r.observedAt) * 1000).toISOString(),
    expiresAt: new Date(Number(r.expiresAt) * 1000).toISOString(),
  };
}
