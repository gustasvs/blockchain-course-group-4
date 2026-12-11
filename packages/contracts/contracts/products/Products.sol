// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Orders} from "../orders/Orders.sol";

abstract contract Products is Orders {
    mapping(bytes32 productKey => Product product) internal products;

    function calculateProductKey(address sender, bytes32 productId) public pure returns (bytes32) {
        if (sender == address(0)) {
            revert IsEmptyAddress();
        }
        if (productId == bytes32(0)) {
            revert IsEmptyHash();
        }

        return keccak256(abi.encode(sender, productId));
    }

    function getProduct(bytes32 productKey) external view returns (Product memory) {
        if (productKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        Product memory product = products[productKey];

        if (product.creator == address(0)) {
            revert ProductNotFound();
        }

        return product;
    }

    function publishReadyProduct(ProductTerms calldata terms) external {
        if (terms.sourceOrderKey != bytes32(0)) {
            revert SourceOrderNotAllowed();
        }

        validateProductTerms(terms);
        publish(terms);
    }

    function publishCommissionedResellableProduct(
        bytes32 orderKey,
        ProductTerms calldata terms
    ) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        //jo visur šeit validācija ir viena un tā pati priekš terms
        validateProductTerms(terms);

        Order storage order = orders[orderKey];

        if (msg.sender != order.seller) {
            revert NotSeller();
        }

        if (
            order.state != OrderState.SETTLED ||
            order.licenceMode != LicenceMode.RESALE_PERMITTED ||
            !order.licenceGranted
        ) {
            revert SourceNotEligible();
        }

        if (order.productPublished) {
            revert SourceAlreadyPublished();
        }

        if (
            terms.sourceOrderKey != orderKey ||
            terms.contentHash != order.contentHash ||
            terms.manifestHash != order.manifestHash
        ) {
            revert SourceHashMismatch();
        }

        order.productPublished = true;
        publish(terms);
    }

    function setProductPrice(bytes32 productKey, uint256 newPrice) external {
        if (productKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (newPrice == 0) {
            revert InvalidPrice();
        }

        Product storage product = ownedProduct(productKey);

        uint256 oldPrice = product.priceWei;
        product.priceWei = uint128(newPrice);

        emit ProductPriceChanged(productKey, oldPrice, newPrice);
    }

    function setProductActive(bytes32 productKey, bool active) external {
        if (productKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (products[productKey].active == active) {
            return;
        }
        Product storage product = ownedProduct(productKey);

        product.active = active;

        emit ProductActiveChanged(productKey, active);
    }

    function publish(ProductTerms calldata terms) internal {
        validateProductTerms(terms);

        bytes32 key = calculateProductKey(terms.creator, terms.productId);

        if (products[key].creator != address(0)) {
            revert ProductAlreadyExists();
        }

        beforePublish(terms.contentHash);

        products[key] = Product({
            creator: terms.creator,
            active: true,
            priceWei: uint128(terms.priceWei),
            contentHash: terms.contentHash,
            previewHash: bytes32(0),
            manifestHash: terms.manifestHash,
            metadataHash: terms.metadataHash,
            sourceOrderKey: terms.sourceOrderKey,
            licenceTemplateHash: terms.licenceTemplateHash
        });

        emit ProductPublished(
            key,
            terms.productId,
            terms.creator,
            terms.sourceOrderKey,
            terms.contentHash,
            terms.previewHash,
            terms.manifestHash,
            terms.metadataHash,
            terms.licenceTemplateHash,
            terms.priceWei
        );
    }

    function ownedProduct(bytes32 productKey) internal view returns (Product storage product) {
        product = products[productKey];
        if (product.creator == address(0)) {
            revert ProductNotFound();
        }

        if (product.creator != msg.sender) {
            revert NotCreator();
        }
    }
}
