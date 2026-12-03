import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { BlockchainIQActionProvider, ORACLE, verifyReport } from "../src/index.js";
import { req, testSigner } from "./testlib.js";

// A real report bought through x402 on 12/03/2026 (cbBTC, signed for BIQVerifier on Base mainnet).
const REPORT = {
  feedId: "0xdcb1cb501922ffe272dca25dc579e39bc34dd3cddc04739d685d80f8376678f8",
  value: "5911883999000", decimals: 8, observedAt: "1796259003", expiresAt: "1796388603",
  metaHash: "0x16e0d719630e22238ddd422cb78cb984a4bd1589a9fcb9e5680eb72f1d1155a6",
};
const SIG = "0x0d8b55446989135f28b17e2bf10ba92282be198181dc2a71b9490ff5e7f1fc841e5c653f2696b226cb8e06c2e0f3aa48a4d6e817a7aa67a8ee056d0eaf0fe4bb1b";
const BEFORE_EXPIRY = 1796300000 * 1000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

const CATALOG = {
  source: "Blockchain IQ", terms: "https://www.blockchainiq.co/terms",
  data: [{ id: "oracle-price", method: "GET", path: "/api/x402/v1/oracle/price/{symbol}", price: "$0.03" }],
};
function oracleServer(calls = []) {
  return async (input, init) => {
    const r = input instanceof Request ? input : new Request(input, init);
    calls.push(r.url);
    if (r.url === "https://www.blockchainiq.co/api/x402/v1") return new Response(JSON.stringify(CATALOG), { status: 200 });
    const paid = r.headers.get("payment-signature") || r.headers.get("x-payment");
    if (!paid) return new Response("{}", { status: 402, headers: { "payment-required": b64(req(30000)) } });
    return new Response(JSON.stringify({ data: { symbol: "cbBTC", priceUsd: "59118.83999", feed: "BIQ_PRICE_BASE:cbBTC/USD", report: REPORT, signature: SIG,
      digest: "0xa1b8e49f8478a4a999dd37d5fb0cf3af533e021d93242920c824ac88d647613c", pq: { scheme: "biq-oracle-hybrid-v1", signatures: [{ alg: "ML-DSA-65" }, { alg: "SLH-DSA-SHA2-128f" }] } } }),
      { status: 200, headers: { "payment-response": b64({ success: true, transaction: "0xabc", network: "eip155:8453", payer: "0x1" }) } });
  };
}
const wp = (s, readContract) => ({ getAddress: () => s.address, signTypedData: (td) => s.signTypedData(td), ...(readContract ? { readContract } : {}) });

test("a real report recovers to the pinned signer; a changed value does not", async () => {
  const ok = await verifyReport(REPORT, SIG, { now: BEFORE_EXPIRY });
  assert.equal(ok.signerMatches, true);
  assert.equal(ok.onChainValid, null);
  assert.equal(ok.expired, false);
  const bad = await verifyReport({ ...REPORT, value: "5911883999001" }, SIG, { now: BEFORE_EXPIRY });
  assert.equal(bad.signerMatches, false);
  assert.equal((await verifyReport(REPORT, SIG, { now: 1796388603 * 1000 })).expired, true);
});

test("malformed input is refused before any check", async () => {
  await assert.rejects(verifyReport({ ...REPORT, feedId: "0x12" }, SIG), /malformed report/);
  await assert.rejects(verifyReport(REPORT, "0x1234"), /malformed signature/);
});

test("get_signed_price pays $0.03 once, lowercases the symbol, and checks the report on-chain", async () => {
  const s = await testSigner();
  const calls = [];
  const reads = [];
  const read = async (a) => { reads.push(a); return true; };
  const acts = new BlockchainIQActionProvider({ fetchImpl: oracleServer(calls) }).getActions(wp(s, read));
  const act = acts.find((a) => a.name === "BlockchainIQActionProvider_get_signed_price");
  const out = JSON.parse(await act.invoke({ symbol: "cbBTC" }));
  assert.equal(s.signed, 1);
  assert.ok(calls.includes("https://www.blockchainiq.co/api/x402/v1/oracle/price/cbbtc"));
  assert.equal(out.checks.signerMatches, true);
  assert.equal(out.checks.onChainValid, true);
  assert.equal(reads[0].address, ORACLE.verifier);
  assert.equal(reads[0].functionName, "isValid");
  assert.equal(out.price, 0.03);
  assert.deepEqual(out.postQuantum.algorithms, ["ML-DSA-65", "SLH-DSA-SHA2-128f"]);
  assert.equal(out.settlement.transaction, "0xabc");
});

test("a verifier that rejects the report marks it unverified", async () => {
  const s = await testSigner();
  const acts = new BlockchainIQActionProvider({ fetchImpl: oracleServer() }).getActions(wp(s, async () => false));
  const out = JSON.parse(await acts.find((a) => a.name === "BlockchainIQActionProvider_get_signed_price").invoke({ symbol: "weth" }));
  assert.equal(out.verified, false);
  assert.equal(out.checks.onChainValid, false);
});

test("the per-call limit refuses the oracle before signing when set below $0.03", async () => {
  const s = await testSigner();
  const acts = new BlockchainIQActionProvider({ maxPerCall: 0.02, fetchImpl: oracleServer() }).getActions(wp(s));
  const out = await acts.find((a) => a.name === "BlockchainIQActionProvider_get_signed_price").invoke({ symbol: "cbbtc" });
  assert.match(out, /above the \$0\.02 per-call limit/);
  assert.equal(s.signed, 0);
});

test("verify_signed_report is free and signs nothing", async () => {
  const s = await testSigner();
  const acts = new BlockchainIQActionProvider({ fetchImpl: oracleServer() }).getActions(wp(s, async () => true));
  const out = JSON.parse(await acts.find((a) => a.name === "BlockchainIQActionProvider_verify_signed_report").invoke({ report: REPORT, signature: SIG }));
  assert.equal(out.signerMatches, true);
  assert.equal(out.onChainValid, true);
  assert.equal(s.signed, 0);
});

test("live, read-only: BIQVerifier on Base mainnet accepts the real report (set BIQ_LIVE=1)", { skip: process.env.BIQ_LIVE !== "1" }, async () => {
  const client = createPublicClient({ chain: base, transport: http("https://mainnet.base.org") });
  const out = await verifyReport(REPORT, SIG, { readContract: (a) => client.readContract(a), now: BEFORE_EXPIRY });
  assert.equal(out.onChainValid, true);
  assert.equal(out.signerMatches, true);
});
