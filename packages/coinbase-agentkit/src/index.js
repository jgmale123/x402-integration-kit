import { ActionProvider } from "@coinbase/agentkit";
import { z } from "zod";
import { createPayFetch, callBlockchainIQ, callResource, listResources, loadCatalog, DEFAULT_MAX_PER_CALL } from "./core.js";
export * from "./core.js";
import { ORACLE, verifyReport } from "./oracle.js";
export * from "./oracle.js";

export const ListSchema = z.object({}).describe("No input; returns the list of Blockchain IQ resources with prices");
export const ResourceSchema = z.object({
  resource: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).describe("Resource id from list_resources, e.g. brief, event-risk, research, analyst-pack"),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
    .describe("The resource's parameters by name, e.g. { coin: \"bitcoin\" } for research or { days: 30 } for event-risk"),
}).strict();

export const SignedPriceSchema = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9]{1,12}$/).describe("Coin symbol, e.g. ETH, BTC, SOL or XRP (latest price). WETH and cbBTC return a once-a-day price read from pools on Base."),
}).strict();
export const VerifyReportSchema = z.object({
  report: z.object({
    feedId: z.string(), value: z.string(), decimals: z.number().int(), observedAt: z.string(), expiresAt: z.string(), metaHash: z.string(),
  }).describe("The report object exactly as returned by get_signed_price"),
  signature: z.string().describe("The 65-byte EIP-712 signature (0x...) returned with the report"),
}).strict();

export const BriefSchema = z.object({}).describe("No input; returns the Blockchain IQ market brief");
export const EventRiskSchema = z.object({
  days: z.number().int().min(1).max(30).optional().describe("Days ahead to cover (default 7)"),
});

/** Adapt an AgentKit EvmWalletProvider to the x402 client signer interface. */
export function walletProviderToSigner(walletProvider) {
  return {
    address: walletProvider.getAddress(),
    signTypedData: (td) => walletProvider.signTypedData(td),
  };
}

/**
 * AgentKit action provider for Blockchain IQ's x402 crypto data API.
 * Pays in USDC on Base from the agent's EvmWalletProvider (gasless EIP-3009 authorization).
 */
export class BlockchainIQActionProvider extends ActionProvider {
  /**
   * maxPerCall: most one call may cost, in USD (default 0.05). Raise it on purpose to buy dollar-priced resources.
   * maxTotal: optional, most the get_resource action may spend over the provider's life, in USD.
   */
  constructor({ maxPerCall = DEFAULT_MAX_PER_CALL, maxTotal = null, fetchImpl, onSettlement } = {}) {
    super("blockchainiq", []);
    if (!(Number(maxPerCall) > 0) || Number(maxPerCall) > 25 || (maxTotal != null && !(Number(maxTotal) > 0))) {
      throw new Error("maxPerCall must be above 0 and at most 25 (USD); maxTotal, when set, must be above 0");
    }
    this.budget = { maxTotal: maxTotal == null ? null : Number(maxTotal), spent: 0 };
    this.maxPerCall = maxPerCall;
    this.fetchImpl = fetchImpl;
    this.onSettlement = onSettlement;
  }

  supportsNetwork(network) {
    return network?.protocolFamily === "evm" && (network.networkId === "base-mainnet" || network.chainId === "8453");
  }

  getActions(walletProvider) {
    const pf = createPayFetch(walletProviderToSigner(walletProvider), {
      maxPerCall: this.maxPerCall,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    const run = async (resource, opts) => {
      try {
        const { data, settlement } = await callBlockchainIQ(pf, resource, opts);
        if (settlement && this.onSettlement) this.onSettlement(settlement);
        return JSON.stringify({ data, settlement });
      } catch (e) {
        return `Error calling Blockchain IQ ${resource}: ${e.message}`;
      }
    };
    // Added by Blockchain IQ: the whole catalogue through two more actions. The catalogue is read once per provider.
    const plainFetch = this.fetchImpl ?? fetch;
    const catalog = () => (this.catalogPromise ??= loadCatalog(plainFetch).catch((e) => { this.catalogPromise = undefined; throw e; }));
    const runResource = async (resource, params) => {
      try {
        const { data, settlement, price } = await callResource(pf, await catalog(), resource, params ?? {},
          { maxPerCall: this.maxPerCall, budget: this.budget, fetchImpl: plainFetch });
        if (settlement && this.onSettlement) this.onSettlement(settlement);
        return JSON.stringify({ resource, price, data, settlement });
      } catch (e) {
        return `Error calling Blockchain IQ ${resource}: ${e.message}`;
      }
    };
    const limit = `at most $${Number(this.maxPerCall).toFixed(2)} per call${this.budget.maxTotal != null ? ` and $${Number(this.budget.maxTotal).toFixed(2)} in total` : ""}`;
    const added = [
      {
        name: "BlockchainIQActionProvider_list_resources",
        description: "List every Blockchain IQ data resource available over x402 with its id, price in USDC, what it returns and its parameters. Free; signs nothing.",
        schema: ListSchema,
        invoke: async () => {
          try { return JSON.stringify(listResources(await catalog())); }
          catch (e) { return `Error calling Blockchain IQ catalogue: ${e.message}`; }
        },
      },
      {
        name: "BlockchainIQActionProvider_get_resource",
        description: `Buy one Blockchain IQ resource by the id shown in list_resources (USDC on Base via x402, ${limit}). A resource priced above the per-call limit is refused before anything is signed.`,
        schema: ResourceSchema,
        invoke: (args) => runResource(args?.resource, args?.params),
      },
    ];
    // Added by Blockchain IQ: the BIQ Signed Oracle (SOTO). Every report is checked before it is returned.
    const readContract = typeof walletProvider?.readContract === "function" ? (a) => walletProvider.readContract(a) : undefined;
    const oracle = [
      {
        name: "BlockchainIQActionProvider_get_signed_price",
        description: `Buy the latest BIQ Price for a coin (for example ETH, BTC, SOL or XRP), signed by Blockchain IQ at the moment of purchase ($0.03 USDC on Base via x402, ${limit}). WETH and cbBTC return a once-a-day price read from pools on Base. ` +
          `The signature is checked against Blockchain IQ's pinned signer and, on Base mainnet, with BIQVerifier.isValid at ${ORACLE.verifier}; ` +
          "the result says whether both checks passed. Pass report and signature to a contract that calls BIQVerifier. A value that fails Blockchain IQ's pre-signing checks is never signed or charged.",
        schema: SignedPriceSchema,
        invoke: async (args) => {
          try {
            const { data, settlement, price } = await callResource(pf, await catalog(), ORACLE.resource, { symbol: String(args?.symbol ?? "").toLowerCase() },
              { maxPerCall: this.maxPerCall, budget: this.budget, fetchImpl: plainFetch });
            if (settlement && this.onSettlement) this.onSettlement(settlement);
            const checks = await verifyReport(data?.report, data?.signature, { readContract });
            return JSON.stringify({
              priceUsd: data.priceUsd, symbol: data.symbol, feed: data.feed, checks,
              verified: checks.signerMatches && checks.onChainValid !== false && !checks.expired,
              report: data.report, signature: data.signature, verifier: ORACLE.verifier, chainId: ORACLE.chainId,
              digest: data.digest ?? null,
              postQuantum: data.pq ? { scheme: data.pq.scheme, algorithms: data.pq.signatures?.map((s) => s.alg), keys: ORACLE.keysUrl } : null,
              price, settlement,
            });
          } catch (e) {
            return `Error getting a signed price from Blockchain IQ: ${e.message}`;
          }
        },
      },
      {
        name: "BlockchainIQActionProvider_verify_signed_report",
        description: `Free. Check a BIQ Signed Oracle report and signature: whether it was signed by Blockchain IQ's pinned signer, whether BIQVerifier.isValid accepts it on Base mainnet (${ORACLE.verifier}), and whether it has expired. Signs and pays nothing.`,
        schema: VerifyReportSchema,
        invoke: async (args) => {
          try { return JSON.stringify(await verifyReport(args?.report, args?.signature, { readContract })); }
          catch (e) { return `Error verifying the report: ${e.message}`; }
        },
      },
    ];
    return [
      {
        name: "BlockchainIQActionProvider_get_market_brief",
        description: "Buy Blockchain IQ's crypto market brief ($0.01 USDC on Base via x402): BTC/ETH/SOL/XRP prices and moves, events in the next 48h, short risk flags.",
        schema: BriefSchema,
        invoke: () => run("brief"),
      },
      {
        name: "BlockchainIQActionProvider_get_event_risk",
        description: "Buy Blockchain IQ's event-risk calendar ($0.05 USDC on Base via x402): US data releases, central bank decisions, Treasury auctions, crypto/regulatory milestones, with official sources.",
        schema: EventRiskSchema,
        invoke: (args) => run("event-risk", { days: args?.days }),
      },
      ...added,
      ...oracle,
    ];
  }
}

export const blockchainIQActionProvider = (opts) => new BlockchainIQActionProvider(opts);
