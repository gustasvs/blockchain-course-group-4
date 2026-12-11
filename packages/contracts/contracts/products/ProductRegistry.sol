// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Payouts} from "../orders/Payouts.sol";

// To determne onwership of content
abstract contract ProductRegistry is Payouts {
    struct ProductRecord {
        bytes32 orderKey; //If empty, product available for purchase
        bool isPublished;
        bool isResellable;
    }

    mapping(bytes32 productHash => ProductRecord record) public ProductRecords;

    error IsReserved(bytes32 orderKey);
    error IsAlreadyPublished();
    error IsResellable();

    event ProductReleased(bytes32 indexed productHash, bytes32 indexed orderKey);

    function afterDelivery(bytes32 orderKey, Order storage order) internal {
        if (order.contentHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        ProductRecord storage record = ProductRecords[order.contentHash];

        if (order.licenceMode == LicenceMode.EXCLUSIVE) {
            if (record.orderKey != bytes32(0)) {
                revert IsReserved(record.orderKey);
            }
            if (record.isResellable) {
                revert IsResellable();
            }
            if (record.isPublished) {
                revert IsAlreadyPublished();
            }

            record.orderKey = orderKey;
        }

        if (order.licenceMode == LicenceMode.RESALE_PERMITTED) {
            if (record.orderKey != bytes32(0)) {
                revert IsReserved(record.orderKey);
            }

            record.isResellable = true;
        }
    }

    function afterSettlement(
        bytes32 orderKey,
        Order storage order,
        bool isLicenceGranted
    ) internal {
        if (order.licenceMode != LicenceMode.EXCLUSIVE) {
            return;
        }
        if (isLicenceGranted) {
            return;
        }
        if (order.contentHash == bytes32(0)) {
            return;
        }

        ProductRecord storage record = ProductRecords[order.contentHash];

        if (record.orderKey != orderKey) {
            return;
        }

        record.orderKey = bytes32(0);

        emit ProductReleased(order.contentHash, orderKey);
    }

    function beforePublish(bytes32 productHash) internal {
        if (productHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        ProductRecord storage record = ProductRecords[productHash];

        if (record.orderKey != bytes32(0)) {
            revert IsReserved(record.orderKey);
        }

        if (record.isPublished) {
            revert IsAlreadyPublished();
        }

        record.isPublished = true;
    }
}
