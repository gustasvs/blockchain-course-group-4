// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Setup} from "./store/Setup.sol";

abstract contract Helpers is Setup {
    function approvedArbitrators() external view returns (address[] memory) {
        return arbitraitorList;
    }

    function getConfig() external view returns (Config memory) {
        return
            Config({
                deploymentId: deploymentId,
                treasury: treasury,
                feeBps: feeBasisPoints,
                disputeDepositBps: complaintDepositBasisPoints,
                exclusiveTemplateHash: exclusiveTemplateHash,
                nonExclusiveTemplateHash: nonExclusiveTemplateHash
            });
    }

    function isTreasuryOrArbitrator(address account) public view returns (bool) {
        if (account == address(0)) {
            revert IsEmptyAddress();
        }

        return account == treasury || isApprovedArbitrator[account];
    }

    function templateFor(LicenceMode mode) internal view returns (bytes32) {
        if (mode == LicenceMode.EXCLUSIVE) {
            return exclusiveTemplateHash;
        }

        return nonExclusiveTemplateHash;
    }

    function validateOrderTerms(OrderTerms calldata terms) internal pure {
        if (terms.buyer == address(0)) {
            revert IsEmptyAddress();
        }
        if (terms.seller == address(0)) {
            revert IsEmptyAddress();
        }
        if (terms.buyer == terms.seller) {
            revert InvalidParties();
        }
        if (terms.requestId == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.briefHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.partyDetailsHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.priceWei == 0) {
            revert InvalidPrice();
        }
    }

    function validateProductTerms(ProductTerms calldata terms) internal view {
        if (terms.creator == address(0)) {
            revert IsEmptyAddress();
        }

        if (terms.creator != msg.sender) {
            revert NotCreator();
        }

        if (terms.productId == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.contentHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.manifestHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.metadataHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (terms.priceWei == 0) {
            revert InvalidPrice();
        }

        if (terms.licenceTemplateHash != nonExclusiveTemplateHash) {
            revert LicenceTemplateMismatch();
        }
    }
}
