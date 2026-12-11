// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ProductRegistry} from "../products/ProductRegistry.sol";
import {OrderTermsHash} from "../libraries/OrderTermsHash.sol";
import {Fees} from "../libraries/Fees.sol";
import {Constants} from "../store/Constants.sol";

abstract contract Orders is ProductRegistry, EIP712 {
    mapping(bytes32 orderKey => Order order) internal orders;
    mapping(bytes32 orderKey => bool invalidated) public isInvalidated;

    uint256 public totalLockedAmount;
    uint256 public totalDepositsHeld;

    function buildOrderKeyFromParticipants(
        address buyer,
        address seller,
        bytes32 requestId
    ) public view returns (bytes32) {
        if (buyer == address(0)) {
            revert IsEmptyAddress();
        }

        if (seller == address(0)) {
            revert IsEmptyAddress();
        }

        if (requestId == bytes32(0)) {
            revert IsEmptyHash();
        }

        return keccak256(abi.encode(deploymentId, buyer, seller, requestId));
    }

    //Tikai hash aprēķināšanai
    function calculateOrderTermsHashForSigning(
        OrderTerms calldata terms
    ) public view returns (bytes32) {
        validateOrderTerms(terms);

        return _hashTypedDataV4(OrderTermsHash.structHash(terms));
    }

    function getOrder(bytes32 orderKey) external view returns (Order memory) {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        return orders[orderKey];
    }

    function walletHasLicenceForOrder(
        bytes32 orderKey,
        address wallet
    ) external view returns (bool) {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (wallet == address(0)) {
            revert IsEmptyAddress();
        }

        Order storage order = orders[orderKey];

        if (!order.licenceGranted) {
            return false;
        }

        return order.buyer == wallet;
    }

    function cancelUnpaidOffer(bytes32 requestId, address buyer, address seller) external {
        if (requestId == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (buyer == address(0)) {
            revert IsEmptyAddress();
        }
        if (seller == address(0)) {
            revert IsEmptyAddress();
        }
        if (msg.sender != buyer && msg.sender != seller) {
            revert NotOrderParty();
        }

        bytes32 orderKey = buildOrderKeyFromParticipants(buyer, seller, requestId);

        if (orders[orderKey].state != OrderState.NONE) {
            revert OrderAlreadyFunded();
        }

        if (isInvalidated[orderKey]) {
            return;
        }

        isInvalidated[orderKey] = true;

        emit OrderInvalidated(orderKey, requestId, buyer, seller, msg.sender);
    }

    function payIntoEscrowAndStartOrder(
        OrderTerms calldata tems,
        bytes calldata buyerSignature,
        bytes calldata sellerSignature
    ) external payable {
        if (msg.sender != tems.buyer) {
            revert NotBuyer();
        }
        validateOrderTerms(tems);
        checkOrderTermsMatchStore(tems);

        bytes32 key = buildOrderKeyFromParticipants(tems.buyer, tems.seller, tems.requestId);

        if (isInvalidated[key]) {
            revert OrderIsInvalidated();
        }

        Order storage order = orders[key];

        if (order.state != OrderState.NONE) {
            revert OrderAlreadyFunded();
        }

        if (msg.value != tems.priceWei) {
            revert WrongValue(tems.priceWei, msg.value);
        }

        bytes32 termsHash = calculateOrderTermsHashForSigning(tems);

        if (!isSignedBy(termsHash, buyerSignature, tems.buyer)) {
            revert InvalidBuyerSignature();
        }

        if (!isSignedBy(termsHash, sellerSignature, tems.seller)) {
            revert InvalidSellerSignature();
        }

        uint64 currentTime = uint64(block.timestamp);

        order.buyer = tems.buyer;
        order.seller = tems.seller;
        order.arbitrator = tems.arbitrator;
        order.licenceMode = tems.licenceMode;
        order.state = OrderState.FUNDED;
        order.priceWei = uint128(tems.priceWei);
        order.fundedAt = currentTime;
        order.deliveryDeadline = currentTime + tems.deliveryDuration;
        order.reviewDuration = tems.reviewDuration;
        order.arbitrationDuration = tems.arbitrationDuration;

        totalLockedAmount += tems.priceWei;

        emit OrderFunded(
            key,
            tems.requestId,
            tems.buyer,
            tems.seller,
            tems.arbitrator,
            tems.licenceMode,
            tems.priceWei,
            tems.briefHash,
            tems.partyDetailsHash,
            tems.licenceTemplateHash,
            currentTime,
            order.deliveryDeadline,
            tems.reviewDuration,
            tems.arbitrationDuration
        );
    }

    function isSignedBy(
        bytes32 termsHash,
        bytes calldata signature,
        address expectedSigner
    ) internal pure returns (bool) {
        return ECDSA.recover(termsHash, signature) == expectedSigner;
    }

    function submitDelivery(bytes32 orderKey, bytes32 contentHash, bytes32 manifestHash) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (contentHash == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (manifestHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.FUNDED) {
            revert WrongOrderState(OrderState.FUNDED, order.state);
        }

        if (msg.sender != order.seller) {
            revert NotSeller();
        }

        if (block.timestamp > order.deliveryDeadline) {
            revert DeadlinePassed();
        }

        uint64 currentTime = uint64(block.timestamp);

        order.state = OrderState.SUBMITTED;
        order.contentHash = contentHash;
        order.manifestHash = manifestHash;
        order.reviewDeadline = currentTime + order.reviewDuration;

        afterDelivery(orderKey, order);

        emit DeliverySubmitted(
            orderKey,
            contentHash,
            manifestHash,
            currentTime,
            order.reviewDeadline
        );
    }

    function refundBuyerAfterMissedDeadline(bytes32 orderKey) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.FUNDED) {
            revert WrongOrderState(OrderState.FUNDED, order.state);
        }

        if (block.timestamp <= order.deliveryDeadline) {
            revert DeadlineNotPassed();
        }

        finishOrderAndSplitPayment(
            orderKey,
            order,
            Outcome.NON_DELIVERY_REFUND,
            order.priceWei,
            false,
            bytes32(0),
            address(0)
        );
    }

    function acceptDelivery(bytes32 orderKey) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.SUBMITTED) {
            revert WrongOrderState(OrderState.SUBMITTED, order.state);
        }
        if (msg.sender != order.buyer) {
            revert NotBuyer();
        }
        if (block.timestamp > order.reviewDeadline) {
            revert DeadlinePassed();
        }

        finishOrderAndSplitPayment(
            orderKey,
            order,
            Outcome.ACCEPTED,
            0,
            true,
            bytes32(0),
            address(0)
        );
    }

    function autoAcceptAfterReviewDeadline(bytes32 orderKey) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.SUBMITTED) {
            revert WrongOrderState(OrderState.SUBMITTED, order.state);
        }
        if (block.timestamp <= order.reviewDeadline) {
            revert DeadlineNotPassed();
        }

        finishOrderAndSplitPayment(
            orderKey,
            order,
            Outcome.REVIEW_TIMEOUT,
            0,
            true,
            bytes32(0),
            address(0)
        );
    }

    function finishOrderAndSplitPayment(
        bytes32 orderKey,
        Order storage order,
        Outcome outcome,
        uint256 buyerRefund,
        bool isLicenceGranted,
        bytes32 decisionHash,
        address depositRecipient
    ) internal {
        uint256 price = order.priceWei;

        if (buyerRefund > price) {
            revert InvalidAllocation();
        }

        uint256 amountForSeller = price - buyerRefund;
        uint256 fee = Fees.portion(amountForSeller, feeBasisPoints);
        uint256 sellerPayout = amountForSeller - fee;
        uint256 complaintDeposit = 0;

        if (depositRecipient != address(0)) {
            complaintDeposit = order.disputeDepositWei;
        }

        uint64 currentTime = uint64(block.timestamp);

        order.state = OrderState.SETTLED;
        order.outcome = outcome;
        order.buyerRefundWei = uint128(buyerRefund);
        order.licenceGranted = isLicenceGranted;
        order.resolutionHash = decisionHash;
        order.settledAt = currentTime;

        afterSettlement(orderKey, order, isLicenceGranted);

        totalLockedAmount -= price;

        addPendingPayout(order.buyer, buyerRefund);
        addPendingPayout(order.seller, sellerPayout);
        addPendingPayout(treasury, fee);

        if (depositRecipient != address(0)) {
            totalDepositsHeld -= complaintDeposit;
            addPendingPayout(depositRecipient, complaintDeposit);
        }

        emit OrderSettled(
            orderKey,
            outcome,
            buyerRefund,
            sellerPayout,
            fee,
            isLicenceGranted,
            decisionHash,
            depositRecipient,
            complaintDeposit,
            currentTime
        );

        if (isLicenceGranted) {
            emit LicenceGranted(
                orderKey,
                order.buyer,
                LicenceKind.ORDER,
                templateFor(order.licenceMode),
                currentTime
            );
        }
    }

    function checkOrderTermsMatchStore(OrderTerms calldata terms) internal view {
        if (terms.deploymentId != deploymentId) {
            revert DeploymentMismatch();
        }

        if (terms.treasury != treasury) {
            revert TermsConfigMismatch();
        }

        if (terms.feeBps != feeBasisPoints) {
            revert TermsConfigMismatch();
        }

        if (terms.disputeDepositBps != complaintDepositBasisPoints) {
            revert TermsConfigMismatch();
        }

        if (!isApprovedArbitrator[terms.arbitrator]) {
            revert ArbitratorNotApproved();
        }

        if (terms.licenceTemplateHash != templateFor(terms.licenceMode)) {
            revert LicenceTemplateMismatch();
        }

        if (terms.priceWei > type(uint128).max) {
            revert InvalidPrice();
        }

        if (isTreasuryOrArbitrator(terms.buyer)) {
            revert ReservedAccount();
        }

        if (isTreasuryOrArbitrator(terms.seller)) {
            revert ReservedAccount();
        }

        if (terms.deliveryDuration < Constants.MINIMUM_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.deliveryDuration > Constants.MAXIMUM_DELIVERY_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.reviewDuration < Constants.MINIMUM_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.reviewDuration > Constants.MAXIMUM_REVIEW_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.arbitrationDuration < Constants.MINIMUM_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.arbitrationDuration > Constants.MAXIMUM_ARBITRATION_DURATION) {
            revert DurationOutOfRange();
        }

        if (terms.fundingExpiry <= terms.offerCreatedAt) {
            revert InvalidFundingWindow();
        }

        if (terms.fundingExpiry > terms.offerCreatedAt + Constants.MAXIMUM_FUNDING_WINDOW) {
            revert InvalidFundingWindow();
        }

        if (block.timestamp < terms.offerCreatedAt) {
            revert OfferNotYetValid();
        }

        if (block.timestamp > terms.fundingExpiry) {
            revert OfferExpired();
        }
    }
}
