# BIQCollateralCheck: a reference DeFi use of the BIQ Signed Oracle

`BIQCollateralCheck` values a collateral position with a price signed by Blockchain IQ and says whether a loan against it is inside a loan-to-value (LTV) limit. It is view-only and holds no funds: your lending, vault or settlement contract calls `check` with the report and signature your user bought over x402, then acts on the result.

Market data and analysis, not investment advice. MIT licence. Provided as is, as a starting point: audit it before you put money behind it.

## How it fits together

1. Your user (or agent) buys a signed price for $0.03 in USDC on Base: `GET https://www.blockchainiq.co/api/x402/v1/oracle/price/cbbtc` (or `weth`). Agents can use `blockchainiq-x402-agentkit` (Coinbase AgentKit), `plugin-blockchainiq` (ElizaOS), the Bankr skill, or the `get_signed_value` tool at `https://www.blockchainiq.co/api/mcp`.
2. The response holds `report` (feedId, value, decimals, observedAt, expiresAt, metaHash) and `signature`.
3. Your contract calls `check(report, signature, collateralAmount, debtUsd6)`.
4. `check` refuses a report for another feed, a signature BIQVerifier does not accept (wrong key, changed value, expired), a non-positive price, and a price older than `maxAge`. Otherwise it returns the collateral value in USD (6 decimals), the largest debt the limit allows, the LTV in basis points, `healthy`, the observation time and the signer.

## Addresses

| Network | Contract | Address |
| --- | --- | --- |
| Base mainnet | BIQVerifier (use this when you deploy) | `0x1ab62916a7978d7d700930bc9176533ce16bd330` |
| Base mainnet | BIQCollateralCheck reference deployment v2 (cbBTC, 8 decimals, maxAge 26 h, 70% LTV; LTV rounded up, 12/20/2026) | [`0xc406b49f7cd2ab578e5def54ce3f877057e3d933`](https://basescan.org/address/0xc406b49f7cd2ab578e5def54ce3f877057e3d933) (source verified on [Sourcify](https://repo.sourcify.dev/8453/0xc406b49f7cd2ab578e5def54ce3f877057e3d933)) |
| Base mainnet | BIQCollateralCheck v1, superseded (rounded the LTV down, so a debt a fraction above the limit could read healthy) | [`0x5f7eaa03b13b8ce9331796c3b0ae7f4a2d99f47f`](https://basescan.org/address/0x5f7eaa03b13b8ce9331796c3b0ae7f4a2d99f47f) |
| Base Sepolia | BIQVerifier (testnet) | `0x748856b53370e7bf83931853029d32d84b06c42b` |
| Base Sepolia | BIQCollateralCheck demo v2 (LTV rounded up) | [`0x4ac20cc85ccb0c99c319dece32e38b124d926a10`](https://sepolia.basescan.org/address/0x4ac20cc85ccb0c99c319dece32e38b124d926a10) |
| Base Sepolia | BIQCollateralCheck demo v1, superseded | [`0x0c7263571a2494ba67fff881ffa8c14e0ff1771f`](https://base-sepolia.blockscout.com/address/0x0c7263571a2494ba67fff881ffa8c14e0ff1771f?tab=contract) (source verified) |

Feed ids are `keccak256` of the feed name. The daily Base feeds are `BIQ_PRICE_BASE:cbBTC/USD` and `BIQ_PRICE_BASE:WETH/USD` (valid 36 hours). Every other coin is a latest-price feed, `BIQ_PRICE:{SYMBOL}/USD`, for example `BIQ_PRICE:ETH/USD` (updated about once a minute, valid 2 hours). The reference deployment accepts the daily cbBTC feed only. Prices have 8 decimals.

## Deploy your own (Base mainnet)

Constructor: `(verifier, feedId, collateralDecimals, maxAge, maxLtvBps)`. For cbBTC with a 70% limit and prices up to 26 hours old:

```
verifier           0x1ab62916a7978d7d700930bc9176533ce16bd330
feedId             keccak256("BIQ_PRICE_BASE:cbBTC/USD")
collateralDecimals 8
maxAge             93600
maxLtvBps          7000
```

`contracts/` holds `BIQCollateralCheck.sol` and the `BIQVerifier.sol` it calls (Solidity 0.8.34, OpenZeppelin Contracts 5 for the verifier's imports). With Foundry: `forge create contracts/BIQCollateralCheck.sol:BIQCollateralCheck --constructor-args ...`; with Hardhat, add both files to `contracts/` and deploy as usual.

## Example

0.5 cbBTC (`50000000`) at a signed price of $60,000 is worth $30,000. A $20,000 debt (`20000000000`) is 66.66% LTV: `healthy = true`. A $22,000 debt is 73.33%: `healthy = false`. The same report with its value changed is refused by BIQVerifier.

## Tested

Seven tests in Blockchain IQ's oracle repository (Hardhat, on a local chain): the two cases above, a report for another feed, a tampered price, an unregistered key, a price older than `maxAge`, 18-decimal collateral (WETH) and bad constructor values. On Base Sepolia the deployed demo returned the same results with a report signed by the live testnet oracle key (12/04/2026). The Base mainnet reference deployment (12/07/2026) reads the live BIQVerifier and refuses a report signed by an unknown key.

Public keys and post-quantum co-signatures: https://www.blockchainiq.co/api/x402/v1/oracle/keys. Daily signed log: https://www.blockchainiq.co/api/x402/v1/oracle/log/YYYY-MM-DD.

Blockchain IQ is operated by GJL Digital Investments, LLC. Contact: partnerships@blockchainiq.co.
