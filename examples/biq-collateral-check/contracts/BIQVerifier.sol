// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title BIQVerifier
/// @notice Checks that a data report was signed by a Blockchain IQ oracle key and has not expired.
/// @dev Blockchain IQ signs reports off-chain (EIP-712). Anyone holding a report and its signature
///      can pass both to a consumer contract, which calls `verify` here before using the value.
///      Market data and analysis, not investment advice.
contract BIQVerifier is Ownable2Step, EIP712 {
    struct Report {
        bytes32 feedId; // keccak256 of the feed name, e.g. keccak256("BIQ_PRICE_BASE:cbBTC/USD")
        int256 value; // the value, scaled by 10**decimals
        uint8 decimals;
        uint64 observedAt; // unix seconds: when the value was observed
        uint64 expiresAt; // unix seconds: the report is invalid after this time
        bytes32 metaHash; // keccak256 of the off-chain evidence (grade, flags, pool count, check result)
    }

    bytes32 public constant REPORT_TYPEHASH =
        keccak256(
            "Report(bytes32 feedId,int256 value,uint8 decimals,uint64 observedAt,uint64 expiresAt,bytes32 metaHash)"
        );

    /// @notice The longest validity window (expiresAt - observedAt) a report may carry.
    uint64 public constant MAX_WINDOW = 48 hours;

    /// @notice Addresses whose signatures are accepted. More than one allows key rotation without downtime.
    mapping(address => bool) public isSigner;

    event SignerSet(address indexed signer, bool allowed);

    error ReportExpired(uint64 expiresAt, uint256 nowTs);
    error ReportFromFuture(uint64 observedAt, uint256 nowTs);
    error InvalidWindow();
    error UnknownSigner(address recovered);
    error ZeroSigner();
    error RenounceDisabled();

    constructor(address owner_, address signer_) Ownable(owner_) EIP712("BIQ Oracle", "1") {
        if (signer_ == address(0)) revert ZeroSigner();
        isSigner[signer_] = true;
        emit SignerSet(signer_, true);
    }

    /// @notice Add or remove an oracle signing key (rotation, or revoking a leaked key).
    function setSigner(address signer, bool allowed) external onlyOwner {
        if (signer == address(0)) revert ZeroSigner();
        isSigner[signer] = allowed;
        emit SignerSet(signer, allowed);
    }

    /// @notice Ownership cannot be given up: without an owner a leaked signing key could never be revoked.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice The EIP-712 digest a Blockchain IQ key signs for `r`.
    function hashReport(Report calldata r) public view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(
                    abi.encode(
                        REPORT_TYPEHASH,
                        r.feedId,
                        r.value,
                        r.decimals,
                        r.observedAt,
                        r.expiresAt,
                        r.metaHash
                    )
                )
            );
    }

    /// @dev True when the window is positive and no longer than MAX_WINDOW.
    function _windowOk(Report calldata r) private pure returns (bool) {
        return r.expiresAt > r.observedAt && r.expiresAt - r.observedAt <= MAX_WINDOW;
    }

    /// @notice Reverts unless `r` was signed by an accepted key and is inside its validity window.
    /// @return signer The key that signed the report.
    function verify(Report calldata r, bytes calldata signature) public view returns (address signer) {
        if (!_windowOk(r)) revert InvalidWindow();
        if (block.timestamp > r.expiresAt) revert ReportExpired(r.expiresAt, block.timestamp);
        // 5 minutes of tolerance for clock difference between the signer and the chain
        if (r.observedAt > block.timestamp + 5 minutes) revert ReportFromFuture(r.observedAt, block.timestamp);
        signer = ECDSA.recover(hashReport(r), signature);
        if (!isSigner[signer]) revert UnknownSigner(signer);
    }

    /// @notice Non-reverting form of `verify` for callers that prefer a boolean.
    function isValid(Report calldata r, bytes calldata signature) external view returns (bool) {
        if (!_windowOk(r)) return false;
        if (block.timestamp > r.expiresAt) return false;
        if (r.observedAt > block.timestamp + 5 minutes) return false;
        (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(hashReport(r), signature);
        return err == ECDSA.RecoverError.NoError && isSigner[recovered];
    }
}
