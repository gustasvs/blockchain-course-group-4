// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Constants} from "../store/Constants.sol";

library Fees {
    // rounded down, remainder stays with payer
    function portion(uint256 amount, uint256 basisPoints) internal pure returns (uint256) {
        return (amount * basisPoints) / Constants.BASIS_POINTS_DENOMINATOR;
    }
}
