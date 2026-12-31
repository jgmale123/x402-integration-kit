# Blockchain IQ x402 Integration Kit: Coinbase AgentKit

A [Coinbase AgentKit](https://github.com/coinbase/agentkit) action provider for the Blockchain IQ pay-per-call crypto data API. No account or API key. Each call is paid in USDC on Base with [x402](https://x402.org), signed by the agent's own wallet provider (gasless EIP-3009 authorization).

Credit: written by Astra Trading Co for Blockchain IQ's x402 build bounty (MIT). See NOTICE.md.

## What it does

| action | endpoint | price |
|---|---|---|
| `BlockchainIQActionProvider_list_resources` | `https://www.blockchainiq.co/api/x402/v1` (the live catalogue) | free |
| `BlockchainIQActionProvider_get_resource` (`resource`, optional `params`) | any resource in the catalogue, by id | its catalogue price, within your limits |
| `BlockchainIQActionProvider_get_market_brief` | `https://www.blockchainiq.co/api/x402/v1/brief` | $0.01 USDC on Base |
| `BlockchainIQActionProvider_get_event_risk` (optional `days`, 1 to 30) | `https://www.blockchainiq.co/api/x402/v1/event-risk` | $0.05 USDC on Base |

Confirmed from `src/core.js`: base URL `https://www.blockchainiq.co/api/x402/v1`, brief price 0.01, event-risk price 0.05 (these are constants in the code; the live price is whatever the server's 402 challenge says). Only Base mainnet (`eip155:8453`) `exact` payments are registered, and any payment above `maxPerCall` (default $0.05) is refused before anything is signed.

## Any catalogue resource (version 1.1.0)

The catalogue changes as products are added. On 11/24/2026 it listed 49 resources: 6 free and 43 paid, from $0.01 to $19.00 a call. `get_resource` takes a resource id from `list_resources` and that resource's listed parameters, and nothing else: the URL is built in code on the fixed Blockchain IQ origin.

| Option | Meaning | Default |
| --- | --- | --- |
| `maxPerCall` | Most one call may cost, in USD. A resource priced above it is refused before anything is signed. Never above 25. | `0.05` |
| `maxTotal` | Most `get_resource` may spend over the provider's life, in USD | no total limit |

The live quote carries one option per rail (Base and Solana); the provider pays the Base option only.

```bash
npm run catalog                       # free: every resource with price and parameters
npm run get -- research coin=bitcoin  # one real paid call; key from AGENT_PRIVATE_KEY
```

`npm run get` pays at most `BIQ_MAX_PRICE_USD` (default `0.05`).

## Signed prices for contracts

1. `BlockchainIQActionProvider_get_signed_price` buys the latest BIQ Price for a coin (for example ETH, BTC, SOL or XRP) for $0.03, signed by Blockchain IQ at the moment of purchase (EIP-712). Before returning it, the action checks that the signature comes from Blockchain IQ's pinned signer `0x92AACe6225d11efCa7eCc47e247C588C8B4Ef681` and, when the wallet provider can read contracts, that `BIQVerifier.isValid` accepts it on Base mainnet (`0x1ab62916a7978d7d700930bc9176533ce16bd330`). The result has `verified: true` only when both pass and the report has not expired.
2. `BlockchainIQActionProvider_verify_signed_report` is free: it checks a report and signature the agent already holds.
3. There are two kinds of feed. The latest price is named `BIQ_PRICE:{SYMBOL}/USD`, updates about once a minute and is valid for 2 hours. WETH and cbBTC are named `BIQ_PRICE_BASE:{SYMBOL}/USD`, are read from pools on Base once a day and are valid for 36 hours. A contract should check `feedId` and the age of `observedAt` itself.
4. Each report also carries ML-DSA-65 and SLH-DSA post-quantum co-signatures; public keys at https://www.blockchainiq.co/api/x402/v1/oracle/keys and a signed daily log at https://www.blockchainiq.co/api/x402/v1/oracle/log/YYYY-MM-DD.

## Install

Requires Node 20 or newer. In this folder:

```bash
npm ci --ignore-scripts
```

## Run one call (spends real money)

Set your own wallet key in your shell. The kit never stores or prints it. Use a dedicated wallet holding only a small amount of USDC on Base (a call costs $0.01).

PowerShell:
```powershell
$env:AGENT_PRIVATE_KEY = Read-Host "key"   # then:
npm run example
```
bash:
```bash
read -rs AGENT_PRIVATE_KEY && export AGENT_PRIVATE_KEY && npm run example
```

`npm run example` makes one paid call to the brief endpoint (capped at $0.01) and prints the data and the settlement transaction hash.

## Use in your own agent

```js
import { AgentKit, ViemWalletProvider } from "@coinbase/agentkit";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { blockchainIQActionProvider } from "./src/index.js";

const walletProvider = new ViemWalletProvider(createWalletClient({
  account: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY), chain: base, transport: http(),
}));
const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [blockchainIQActionProvider({ maxPerCall: 0.05 })],
});
```

Each action returns a JSON string `{ data, settlement }`, or a string starting with `Error` on failure.

## Tests

`npm test` runs offline against a mocked x402 server and a stub signer (no key, no network). Results: TESTS.md.

## Known limitation

The provider overrides `getActions` and returns plain action objects instead of using AgentKit's `@CreateAction` decorator (verified by reading `src/index.js`; still true). Whether AgentKit lists these actions was not verified (the offline tests call the provider directly, not through AgentKit); Coinbase maintainers may ask for the decorator form if this is proposed upstream. AgentKit's start-up analytics request can raise an unhandled rejection; the example ignores that one error only.

## As is, and maintenance

This code is provided as is, without warranty, under the MIT license. Blockchain IQ has reviewed it statically and ran its tests offline; it has not been audited. It is not investment advice; the data is market information only. Blockchain IQ maintains this kit on a best-effort basis; issues and changes may be slow or not happen.
