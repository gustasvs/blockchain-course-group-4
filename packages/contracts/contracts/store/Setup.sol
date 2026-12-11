// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFreelanceMarketplace} from "../interfaces/IFreelanceMarketplace.sol";
import {Constants} from "./Constants.sol";

abstract contract Setup is IFreelanceMarketplace {
    bytes32 public immutable deploymentId;
    address public immutable treasury;
    uint16 public immutable feeBasisPoints;
    uint16 public immutable complaintDepositBasisPoints;
    bytes32 public immutable exclusiveTemplateHash;
    bytes32 public immutable nonExclusiveTemplateHash;

    mapping(address account => bool approved) public isApprovedArbitrator;
    address[] internal arbitraitorList;

    error IsEmptyHash();
    error IsEmptyAddress();

    constructor(Config memory config, address[] memory arbitrators) {
        if (config.deploymentId == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (config.treasury == address(0)) {
            revert IsEmptyAddress();
        }

        if (config.feeBps >= Constants.BASIS_POINTS_DENOMINATOR) {
            revert InvalidConfig();
        }

        if (config.disputeDepositBps >= Constants.BASIS_POINTS_DENOMINATOR) {
            revert InvalidConfig();
        }

        if (config.exclusiveTemplateHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (config.nonExclusiveTemplateHash == bytes32(0)) {
            revert IsEmptyHash();
        }

        if (config.exclusiveTemplateHash == config.nonExclusiveTemplateHash) {
            revert InvalidConfig();
        }

        if (arbitrators.length == 0) {
            revert InvalidArbitratorList();
        }

        deploymentId = config.deploymentId;
        treasury = config.treasury;
        feeBasisPoints = config.feeBps;
        complaintDepositBasisPoints = config.disputeDepositBps;
        exclusiveTemplateHash = config.exclusiveTemplateHash;
        nonExclusiveTemplateHash = config.nonExclusiveTemplateHash;

        for (uint256 i = 0; i < arbitrators.length; ++i) {
            address arbitrator = arbitrators[i];

            if (arbitrator == address(0)) {
                revert IsEmptyAddress();
            }

            isApprovedArbitrator[arbitrator] = true;
            arbitraitorList.push(arbitrator);
        }
    }
}
