// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {BIQVerifier} from "./BIQVerifier.sol";

/// @title BIQCollateralCheck
/// @notice Reference DeFi use of the BIQ Signed Oracle (BI1-T580): values a collateral position with a
///         Blockchain IQ signed price and says whether a loan against it is within a loan-to-value limit.
/// @dev View-only and holds no funds: a lending, vault or settlement contract calls `check` with the report
///      and signature its user bought over x402, and acts on the result. One instance serves one feed
///      (for example BIQ_PRICE_BASE:cbBTC/USD) so a report for another asset can never be passed off as this one.
///      Market data and analysis, not investment advice.
contract BIQCollateralCheck {
    BIQVerifier public immutable verifier;
    /// @notice keccak256 of the only feed this instance accepts.
    bytes32 public immutable feedId;
    /// @notice Decimals of the collateral token (8 for cbBTC, 18 for WETH).
    uint8 public immutable collateralDecimals;
    /// @notice The oldest observation accepted, in seconds; stricter than the report's own expiry.
    uint64 public immutable maxAge;
    /// @notice Loan-to-value limit in basis points (7000 = 70%).
    uint16 public immutable maxLtvBps;

    error WrongFeed(bytes32 expected, bytes32 got);
    error NotPositive(int256 value);
    error TooOld(uint64 observedAt, uint256 nowTs);
    error BadConfig();

    struct Result {
        uint256 collateralUsd6; // collateral value in USD with 6 decimals (USDC units)
        uint256 maxDebtUsd6; // largest debt the limit allows, USD with 6 decimals
        uint256 ltvBps; // debt / collateral value, basis points, rounded up (type(uint256).max when the collateral is worth 0)
        bool healthy; // ltvBps <= maxLtvBps
        uint64 observedAt; // when the price was observed
        address signer; // the Blockchain IQ key that signed it
    }

    constructor(BIQVerifier verifier_, bytes32 feedId_, uint8 collateralDecimals_, uint64 maxAge_, uint16 maxLtvBps_) {
        if (address(verifier_) == address(0) || maxAge_ == 0 || maxLtvBps_ == 0 || maxLtvBps_ > 10_000 || collateralDecimals_ > 36) {
            revert BadConfig();
        }
        verifier = verifier_;
        feedId = feedId_;
        collateralDecimals = collateralDecimals_;
        maxAge = maxAge_;
        maxLtvBps = maxLtvBps_;
    }

    /// @param r the signed report (BIQVerifier.Report)
    /// @param signature its EIP-712 signature
    /// @param collateralAmount collateral in the token's smallest unit
    /// @param debtUsd6 debt in USD with 6 decimals (for example a USDC balance)
    function check(BIQVerifier.Report calldata r, bytes calldata signature, uint256 collateralAmount, uint256 debtUsd6)
        external
        view
        returns (Result memory out)
    {
        if (r.feedId != feedId) revert WrongFeed(feedId, r.feedId);
        out.signer = verifier.verify(r, signature); // reverts on a bad signature, an unknown signer or an expired report
        if (r.value <= 0) revert NotPositive(r.value);
        if (block.timestamp > uint256(r.observedAt) + maxAge) revert TooOld(r.observedAt, block.timestamp);

        // value = price * 10^priceDecimals; collateral = amount * 10^collateralDecimals; result in USD * 10^6.
        uint256 scaledDown = uint256(r.decimals) + uint256(collateralDecimals);
        uint256 product = collateralAmount * uint256(r.value);
        out.collateralUsd6 = scaledDown >= 6 ? product / (10 ** (scaledDown - 6)) : product * (10 ** (6 - scaledDown));
        out.maxDebtUsd6 = (out.collateralUsd6 * maxLtvBps) / 10_000;
        // Rounded UP (ceiling division), so the reported ratio never understates the true one and `healthy`
        // agrees exactly with `maxDebtUsd6`: healthy <=> debtUsd6 <= maxDebtUsd6. Floor division let a debt up to
        // collateralUsd6 / 10_000 above maxDebtUsd6 still read healthy (SINCOR VENOM review F-1, 12/10/2026).
        out.ltvBps = out.collateralUsd6 == 0
            ? type(uint256).max
            : (debtUsd6 * 10_000 + out.collateralUsd6 - 1) / out.collateralUsd6;
        out.healthy = out.ltvBps <= maxLtvBps;
        out.observedAt = r.observedAt;
    }
}
