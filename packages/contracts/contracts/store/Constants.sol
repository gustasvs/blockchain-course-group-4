// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

library Constants {
    uint256 internal constant BASIS_POINTS_DENOMINATOR = 10_000;
    uint64 internal constant MINIMUM_DURATION = 5 minutes;
    uint64 internal constant MAXIMUM_DELIVERY_DURATION = 30 days;
    uint64 internal constant MAXIMUM_REVIEW_DURATION = 7 days;
    uint64 internal constant MAXIMUM_ARBITRATION_DURATION = 7 days;
    uint64 internal constant MAXIMUM_FUNDING_WINDOW = 7 days;
}
