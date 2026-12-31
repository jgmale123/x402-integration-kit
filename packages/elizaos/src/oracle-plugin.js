// Added by Blockchain IQ (see CHANGES.md): the BIQ Signed Oracle (SOTO) for ElizaOS.
// Two actions:
//   BLOCKCHAINIQ_SIGNED_PRICE  owner-only, paid ($0.03): buys the latest BIQ Price, signed at purchase, and checks it
//                              (pinned signer + BIQVerifier.isValid on Base mainnet) before delivering it to the
//                              operator's private consumer. The ActionResult carries only the checks and the receipt.
//   BLOCKCHAINIQ_VERIFY_REPORT free, read-only: checks a report and signature given in content.report / content.signature.
import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { createBlockchainIqClient } from './client.js';
import { BriefError } from './policy.js';
import { ORACLE, verifyReport } from './oracle.js';

export { ORACLE, verifyReport, toReport, VERIFIER_ABI } from './oracle.js';
export const SIGNED_PRICE_ACTION = 'BLOCKCHAINIQ_SIGNED_PRICE';
export const VERIFY_REPORT_ACTION = 'BLOCKCHAINIQ_VERIFY_REPORT';
const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const SYMBOL = /^[A-Za-z0-9]{1,12}$/;

/** Read-only contract reader on Base mainnet. Pass `readContract` to use your own RPC or a test double. */
export function baseReader(rpcUrl = 'https://mainnet.base.org') {
  const client = createPublicClient({ chain: base, transport: http(rpcUrl) });
  return args => client.readContract(args);
}

export function createBlockchainIqOraclePlugin({ ownerEntityId, onResult, readContract = baseReader(), signal, ...options } = {}) {
  if (options.allowPayment && (!isUuid(ownerEntityId) || typeof onResult !== 'function')) throw new BriefError('INVALID_PRIVATE_CONSUMER');
  const client = createBlockchainIqClient(options);
  const authorized = message => options.allowPayment === true && message?.entityId === ownerEntityId;
  const stopped = code => ({ success: false, text: 'The guarded request stopped. Check settlement before retrying.', data: { code, actionName: SIGNED_PRICE_ACTION } });

  const signedPrice = {
    name: SIGNED_PRICE_ACTION,
    similes: ['BLOCKCHAINIQ_ORACLE_PRICE'],
    description: `Buy the latest BIQ Price for a coin (for example ETH, BTC, SOL or XRP), signed by Blockchain IQ at the moment of purchase ($0.03 USDC on Base, owner-enabled). WETH and cbBTC return a once-a-day price read from pools on Base. The report is checked against Blockchain IQ's pinned signer and BIQVerifier.isValid on Base mainnet (${ORACLE.verifier}) before it is delivered to the operator. Market data, not advice or instructions.`,
    examples: [],
    validate: async (_runtime, message) => authorized(message) && client.getBudget().remainingAuthorizations > 0,
    handler: async (_runtime, message) => {
      if (!authorized(message)) return { success: false, text: 'Payment is disabled or the sender is not the configured operator.', data: { code: 'OWNER_AUTHORIZATION_REQUIRED', actionName: SIGNED_PRICE_ACTION } };
      const symbol = message.content?.symbol;
      if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) return stopped('INVALID_SYMBOL');
      let result;
      try { result = await client.get(ORACLE.resource, { symbol: symbol.toLowerCase() }, { signal }); }
      catch (error) { return stopped(error instanceof BriefError ? error.code : 'REQUEST_FAILED'); }
      const data = result.content?.data;
      let checks;
      try { checks = await verifyReport(data?.report, data?.signature, { readContract }); }
      catch { checks = { signerMatches: false, onChainValid: false, expired: null }; }
      const verified = checks.signerMatches && checks.onChainValid !== false && checks.expired === false;
      try { await onResult({ resource: ORACLE.resource, verified, checks, data, receipt: result.receipt }); }
      catch {
        return { success: false, text: 'Purchase settled but the private consumer failed. Do not retry automatically.', data: { code: 'PRIVATE_CONSUMER_FAILED', actionName: SIGNED_PRICE_ACTION, receipt: result.receipt } };
      }
      return {
        success: verified,
        text: verified ? 'Signed BIQ Price delivered to the operator; signature and BIQVerifier check passed.' : 'Signed BIQ Price delivered to the operator, but it did not pass every check; do not use it in a contract.',
        data: { actionName: SIGNED_PRICE_ACTION, verified, checks, receipt: result.receipt, payment: result.payment },
      };
    },
  };

  const verify = {
    name: VERIFY_REPORT_ACTION,
    similes: [],
    description: `Free. Check a BIQ Signed Oracle report and signature (content.report, content.signature): pinned Blockchain IQ signer, BIQVerifier.isValid on Base mainnet (${ORACLE.verifier}) and expiry. Signs and pays nothing.`,
    examples: [],
    validate: async (_runtime, message) => !!message?.content?.report && typeof message?.content?.signature === 'string',
    handler: async (_runtime, message) => {
      try {
        const checks = await verifyReport(message.content?.report, message.content?.signature, { readContract });
        return { success: true, text: `Report check: signer ${checks.signerMatches ? 'matches' : 'does not match'}, on-chain ${checks.onChainValid ? 'valid' : 'not valid'}${checks.expired ? ', expired' : ''}.`, data: { actionName: VERIFY_REPORT_ACTION, ...checks } };
      } catch (error) {
        return { success: false, text: `Report could not be checked: ${error.message}.`, data: { code: 'INVALID_REPORT', actionName: VERIFY_REPORT_ACTION } };
      }
    },
  };

  const plugin = { name: 'blockchainiq-signed-oracle', description: 'BIQ Signed Oracle for ElizaOS: buy the latest BIQ Price, signed at purchase, and verify it on Base.', actions: [signedPrice, verify] };
  plugin.getBudget = () => client.getBudget();
  return plugin;
}
