// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Orders} from "./Orders.sol";
import {Fees} from "../libraries/Fees.sol";

abstract contract Complaints is Orders {
    function complaintDepositFor(bytes32 orderKey) public view returns (uint256) {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        return Fees.portion(orders[orderKey].priceWei, complaintDepositBasisPoints);
    }

    function openComplaint(bytes32 orderKey, bytes32 reasonHash) external payable {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }
        if (reasonHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        //sūdzēties var tikai un vinīgi šajā stadijā
        if (order.state != OrderState.SUBMITTED) {
            revert WrongOrderState(OrderState.SUBMITTED, order.state);
        }

        if (msg.sender != order.buyer) {
            revert NotBuyer();
        }
        if (block.timestamp > order.reviewDeadline) {
            revert DeadlinePassed();
        }

        uint256 deposit = complaintDepositFor(orderKey);

        if (msg.value != deposit) {
            revert WrongValue(deposit, msg.value);
        }

        uint64 currentTime = uint64(block.timestamp);

        order.state = OrderState.DISPUTED;
        order.reasonHash = reasonHash;
        order.disputeDepositWei = uint128(deposit);
        order.arbitrationDeadline = currentTime + order.arbitrationDuration;

        totalDepositsHeld += deposit;

        emit DisputeOpened(
            orderKey,
            order.buyer,
            order.arbitrator,
            reasonHash,
            deposit,
            currentTime,
            order.arbitrationDeadline
        );
    }

    function arbitratorDecides(
        bytes32 orderKey,
        uint256 buyerRefund,
        bool isLicenceGranted,
        bytes32 decisionHash
    ) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (decisionHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.DISPUTED) {
            revert WrongOrderState(OrderState.DISPUTED, order.state);
        }

        if (msg.sender != order.arbitrator) {
            revert NotArbitrator();
        }

        if (block.timestamp > order.arbitrationDeadline) {
            revert DeadlinePassed();
        }

        if (buyerRefund > order.priceWei) {
            revert InvalidAllocation();
        }

        if (isLicenceGranted && buyerRefund == order.priceWei) {
            revert InvalidAllocation();
        }

        finishOrderAndSplitPayment(
            orderKey,
            order,
            Outcome.ARBITRATED,
            buyerRefund,
            isLicenceGranted,
            decisionHash,
            order.arbitrator
        );
    }

    function refundBuyerAfterArbitratorMissedDeadline(bytes32 orderKey) external {
        if (orderKey == bytes32(0)) {
            revert IsEmptyHash();
        }

        Order storage order = orders[orderKey];

        if (order.state != OrderState.DISPUTED) {
            revert WrongOrderState(OrderState.DISPUTED, order.state);
        }

        if (block.timestamp <= order.arbitrationDeadline) {
            revert DeadlineNotPassed();
        }

        finishOrderAndSplitPayment(
            orderKey,
            order,
            Outcome.ARBITRATION_TIMEOUT,
            order.priceWei,
            false,
            bytes32(0),
            order.buyer
        );
    }
}
