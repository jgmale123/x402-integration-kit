# Changes from source commit 10d2884d5165986847babf812d0c87956189b543

No file under `src/` or `examples/` was changed. `package.json` and `package-lock.json` are unchanged (lockfile versions kept; installed with `npm ci --ignore-scripts`).

1. `README.md` replaced with a Blockchain IQ kit README. The original is kept as `UPSTREAM-README.md`. Reason: the original says "Not affiliated with Blockchain IQ", which is no longer accurate for this kit, and it lacked the as-is statement and the environment-variable run command.
2. `test/testlib.js`: `testSigner()` no longer generates a private key (it used viem `generatePrivateKey`). It is now a stub with a fixed public dummy address and a dummy signature, so no key is created anywhere in the tests. Added helpers `mockFetchPaid` and `mockFetch402Only`. Existing mock server unchanged.
3. `test/provider.test.js`: the 3 original tests are unchanged; 5 tests appended (402 challenge flow and URL, unsatisfied 402, HTTP 500 after payment, malformed non-JSON body, event-risk query). No test calls the network.
4. Added `NOTICE.md`, `CHANGES.md`, `TESTS.md`, `UPSTREAM-README.md`.

Not changed (observed in code): `getActions` is overridden to return plain `{name, description, schema, invoke}` objects, not built with AgentKit's `@CreateAction` decorator (see README "Known limitation"). `package.json` `repository.url` (astratc) differs from the clone's origin (astra-tc); left as is.

## Version 1.1.0 (11/24/2026): every catalogue resource

These changes do alter files under `src/`. Each is marked in the code with "Added by Blockchain IQ".

1. `src/catalog.js` (new). Why: to offer every resource, not only the brief and event risk. Reads the free catalogue and builds one URL on the fixed origin from a resource id and its listed parameters.
2. `src/core.js`: added `loadCatalog` and `callResource`. A resource priced above `maxPerCall` is refused before anything is signed.
3. `src/index.js`: added the actions `list_resources` and `get_resource` and the option `maxTotal`; `maxPerCall` may not exceed 25. The two original actions are unchanged and listed first.
4. `test/catalog.test.js` (new), including a two-rail (Base and Solana) quote; one line of `test/provider.test.js` changed for the new action count. 16 tests pass in total.
5. `examples/get-resource.js` (new) and the npm scripts `catalog` and `get`.
6. `README.md`, `TESTS.md`, `package.json` (version 1.1.0, scripts).

Not verified: whether the published 1.0.0 paid correctly against a two-rail quote. It registered the Base scheme only; no paid call was made with it on or after 11/24/2026.

## Version 1.2.0 (12/03/2026): BIQ Signed Oracle (SOTO)

Marked in the code with "Added by Blockchain IQ".

1. `src/oracle.js` (new): the verifier address, chain and Blockchain IQ's signer address are pinned; `verifyReport` recovers the EIP-712 signer locally and, when the wallet provider can read contracts, calls `BIQVerifier.isValid` on Base mainnet. It never signs, pays or sends a transaction.
2. `src/index.js`: two actions added after the existing four. `get_signed_price` buys one BIQ Price ($0.03) through the existing paid path and limits, then checks the report before returning it. `verify_signed_report` is free and checks a report the agent already holds.
3. `test/oracle.test.js` (new): uses a real report bought on 12/03/2026; one live read-only test against Base mainnet runs with `BIQ_LIVE=1`. One line of `test/catalog.test.js` changed for the new action count. 23 tests pass.

## Version 1.2.1 (12/31/2026): latest signed price

Text only; no change to how the package buys or checks a report. Since 12/30/2026 the API signs the latest BIQ Price for most coins (feed `BIQ_PRICE:{SYMBOL}/USD`, valid 2 hours). WETH and cbBTC keep their daily feeds (`BIQ_PRICE_BASE:{SYMBOL}/USD`, valid 36 hours). The action descriptions and package text now say so.
