// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Products} from "./Products.sol";
import {Fees} from "../libraries/Fees.sol";

abstract contract Sales is Products {
    mapping(bytes32 productKey => mapping(address wallet => bool licensed)) private licenses;

    function walletHasLicenceForProduct(bytes32 productKey, address wallet) external view returns (bool) {
        if (productKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (wallet == address(0)) {
            revert IsEmptyAddress();
        }

        return licenses[productKey][wallet];
    }

    function buyProduct(bytes32 productKey, uint256 expectedPriceWei) external payable {
        if (productKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (expectedPriceWei == 0) {
            revert InvalidPrice();
        }
        if (licenses[productKey][msg.sender]) {
            revert AlreadyLicensed();
        }

        Product storage product = products[productKey];

        if (product.creator == address(0)) {
            revert ProductNotFound();
        }
        if (!product.active) {
            revert ProductInactive();
        }

        uint256 price = product.priceWei;

        if (expectedPriceWei != price) {
            revert PriceMismatch(price, expectedPriceWei);
        }
        if (msg.value != price) {
            revert WrongValue(price, msg.value);
        }
        if (msg.sender == product.creator) {
            revert SelfPurchase();
        }
        if (isTreasuryOrArbitrator(msg.sender)) {
            revert ReservedAccount();
        }

        uint256 fee = Fees.portion(price, feeBasisPoints);
        uint64 currentTime = uint64(block.timestamp);

        licenses[productKey][msg.sender] = true;
        addPendingPayout(product.creator, price - fee);
        addPendingPayout(treasury, fee);

        emit ProductPurchased(productKey, msg.sender, price, price - fee, fee, currentTime);
        emit LicenceGranted(
            productKey,
            msg.sender,
            LicenceKind.PRODUCT,
            product.licenceTemplateHash,
            currentTime
        );
    }
}
