// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Setup} from "./store/Setup.sol";
import {Complaints} from "./orders/Complaints.sol";
import {Sales} from "./products/Sales.sol";

// no owner, not upgradeable; forced ETH is unrecoverable
contract FreelanceMarketplace is Complaints, Sales {
    string private constant EIP712_NAME = "FreelanceMarketplace";
    string private constant EIP712_VERSION = "1";

    constructor(
        Config memory config,
        address[] memory arbitrators
    ) Setup(config, arbitrators) EIP712(EIP712_NAME, EIP712_VERSION) {}
}
