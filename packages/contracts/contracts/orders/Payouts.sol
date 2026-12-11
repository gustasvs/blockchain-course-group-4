// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {Helpers} from "../Helpers.sol";

abstract contract Payouts is Helpers {
    //amount currency == wei
    mapping(address wallet => uint256 amount) internal credits;

    //Wei
    uint256 public totalCredits;

    function creditOf(address wallet) external view returns (uint256) {
        if (wallet == address(0)) {
            revert IsEmptyAddress();
        }
        return credits[wallet];
    }

    function withdrawTo(address payable recipient) external {
        if (recipient == address(0)) {
            revert IsEmptyAddress();
        }

        uint256 amount = credits[msg.sender];

        if (amount == 0) {
            revert NothingToWithdraw();
        }

        credits[msg.sender] = 0;
        totalCredits -= amount;

        emit Withdrawal(msg.sender, recipient, amount);

        Address.sendValue(recipient, amount);
    }

    function addPendingPayout(address wallet, uint256 amount) internal {
        if (wallet == address(0)) {
            revert IsEmptyAddress();
        }

        if (amount == 0) {
            return;
        }

        credits[wallet] += amount;
        totalCredits += amount;
    }
}
