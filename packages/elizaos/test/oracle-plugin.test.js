// Added by Blockchain IQ. Offline except the opt-in live read (BIQ_LIVE=1); synthetic payer key, never funded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { privateKeyToAccount } from 'viem/accounts';
import { createBlockchainIqOraclePlugin, createSdkPaymentAdapter, ORACLE, POLICY, SIGNED_PRICE_ACTION, VERIFY_REPORT_ACTION, verifyReport, baseReader } from '../src/index.js';
import { paid } from './fixtures.js';

const KEY = '0x' + '11'.repeat(32); // Public synthetic fixture only. Never fund this account.
const account = privateKeyToAccount(KEY);
const adapter = () => createSdkPaymentAdapter({ address: account.address, signTypedData: data => account.signTypedData(data) });
const OWNER = '00000000-0000-4000-8000-000000000001';
const BASE = 'https://www.blockchainiq.co/api/x402/v1';
const envelope = { source: 'Blockchain IQ', disclaimer: 'Synthetic fixture.', terms: 'https://www.blockchainiq.co/terms' };
const CATALOG = { ...envelope, data: [{ id: 'oracle-price', method: 'GET', path: '/api/x402/v1/oracle/price/{symbol}', price: '$0.03', title: 'BIQ Signed Oracle price' }] };
// A real report bought through x402 on 12/03/2026 (cbBTC, signed for BIQVerifier on Base mainnet).
const REPORT = {
  feedId: '0xdcb1cb501922ffe272dca25dc579e39bc34dd3cddc04739d685d80f8376678f8',
  value: '5911883999000', decimals: 8, observedAt: '1796259003', expiresAt: '1796388603',
  metaHash: '0x16e0d719630e22238ddd422cb78cb984a4bd1589a9fcb9e5680eb72f1d1155a6',
};
const SIG = '0x0d8b55446989135f28b17e2bf10ba92282be198181dc2a71b9490ff5e7f1fc841e5c653f2696b226cb8e06c2e0f3aa48a4d6e817a7aa67a8ee056d0eaf0fe4bb1b';
const BEFORE_EXPIRY = 1796300000 * 1000;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function transport(report = REPORT) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === BASE) return json(CATALOG);
    if (init.headers['PAYMENT-SIGNATURE']) return paid({ receipt: { payer: account.address }, content: { ...envelope, data: { symbol: 'cbBTC', priceUsd: '59118.83999', report, signature: SIG } } });
    return json({}, 402, { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader({ x402Version: 2, resource: { url, mimeType: 'application/json' }, accepts: [
      { scheme: 'exact', network: POLICY.network, amount: '30000', asset: POLICY.asset, payTo: POLICY.payTo, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' } }] }) });
  };
  return { calls, fetchImpl };
}
const plugin = (t, extra = {}) => createBlockchainIqOraclePlugin({ allowPayment: true, ownerEntityId: OWNER, paymentAdapter: adapter(), fetchImpl: t.fetchImpl, ...extra });
const action = (p, name) => p.actions.find(a => a.name === name);

test('verifyReport: the real report recovers to the pinned signer; a changed value does not', async () => {
  assert.equal((await verifyReport(REPORT, SIG, { now: BEFORE_EXPIRY })).signerMatches, true);
  assert.equal((await verifyReport({ ...REPORT, value: '1' }, SIG, { now: BEFORE_EXPIRY })).signerMatches, false);
});

test('signed price: owner-only, pays once, lowercases the symbol, checks on-chain, result goes to the private consumer', async () => {
  const t = transport();
  const reads = [];
  let delivered;
  const p = plugin(t, { onResult: r => { delivered = r; }, readContract: async a => { reads.push(a); return true; } });
  const a = action(p, SIGNED_PRICE_ACTION);
  const stranger = await a.handler(null, { entityId: '00000000-0000-4000-8000-000000000002', content: { symbol: 'cbBTC' } });
  assert.equal(stranger.data.code, 'OWNER_AUTHORIZATION_REQUIRED');
  const out = await a.handler(null, { entityId: OWNER, content: { symbol: 'cbBTC' } });
  assert.ok(t.calls.some(c => c.url === `${BASE}/oracle/price/cbbtc`));
  assert.equal(reads[0].address, ORACLE.verifier);
  assert.equal(delivered.checks.signerMatches, true);
  assert.equal(delivered.data.priceUsd, '59118.83999');
  assert.equal(out.data.receipt.payer, account.address);
  assert.equal(JSON.stringify(out).includes('59118'), false, 'the price stays out of the ActionResult');
});

test('signed price: a verifier rejection is reported as not verified', async () => {
  const p = plugin(transport(), { onResult: () => {}, readContract: async () => false });
  const out = await action(p, SIGNED_PRICE_ACTION).handler(null, { entityId: OWNER, content: { symbol: 'weth' } });
  assert.equal(out.success, false);
  assert.equal(out.data.verified, false);
});

test('signed price: a bad symbol stops before any request', async () => {
  const t = transport();
  const p = plugin(t, { onResult: () => {}, readContract: async () => true });
  const out = await action(p, SIGNED_PRICE_ACTION).handler(null, { entityId: OWNER, content: { symbol: '../x' } });
  assert.equal(out.data.code, 'INVALID_SYMBOL');
  assert.equal(t.calls.length, 0);
});

test('payment must be owner-enabled with a private consumer', () => {
  assert.throws(() => createBlockchainIqOraclePlugin({ allowPayment: true, ownerEntityId: OWNER, paymentAdapter: adapter() }), /INVALID_PRIVATE_CONSUMER/);
});

test('verify report: free, anyone, signs nothing', async () => {
  const t = transport();
  const p = plugin(t, { onResult: () => {}, readContract: async () => true });
  const out = await action(p, VERIFY_REPORT_ACTION).handler(null, { entityId: 'x', content: { report: REPORT, signature: SIG } });
  assert.equal(out.success, true);
  assert.equal(out.data.signerMatches, true);
  assert.equal(out.data.onChainValid, true);
  assert.equal(t.calls.length, 0);
  const bad = await action(p, VERIFY_REPORT_ACTION).handler(null, { content: { report: { ...REPORT, feedId: '0x1' }, signature: SIG } });
  assert.equal(bad.data.code, 'INVALID_REPORT');
});

test('live, read-only: BIQVerifier on Base mainnet accepts the real report (BIQ_LIVE=1)', { skip: process.env.BIQ_LIVE !== '1' }, async () => {
  const out = await verifyReport(REPORT, SIG, { readContract: baseReader(), now: BEFORE_EXPIRY });
  assert.equal(out.onChainValid, true);
});
