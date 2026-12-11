import { Contract } from "ethers";
import type { JsonRpcProvider } from "ethers";
import { CHAIN_ORDER_STATES, LICENCE_MODES, SETTLEMENT_OUTCOMES } from "@group4/shared";
import type { ChainOrderState, LicenceMode, SettlementOutcome } from "@group4/shared";
import { MARKETPLACE_ABI } from "@group4/shared/abi/marketplace-abi";
import type { FreelanceMarketplace } from "@group4/shared/abi/FreelanceMarketplace";
import type { DeploymentManifest } from "../config/manifest.ts";
import { errors } from "../http/errors.ts";

export interface ChainHead {
  number: number;
  hash: string;
  timestamp: number;
}

export interface ChainOrder {
  buyer: string;
  seller: string;
  arbitrator: string;
  licenceMode: LicenceMode;
  state: ChainOrderState;
  outcome: SettlementOutcome;
  licenceGranted: boolean;
  productPublished: boolean;
  priceWei: bigint;
  disputeDepositWei: bigint;
  buyerRefundWei: bigint;
  fundedAt: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  arbitrationDeadline: number;
  settledAt: number;
  contentHash: string;
  manifestHash: string;
  reasonHash: string;
  resolutionHash: string;
}

function pick<T>(list: readonly T[], index: bigint): T {
  const value = list[Number(index)];
  if (value === undefined) throw new Error("Enum value out of range");
  return value;
}

// read-only, no key; failures are 503, never projection fallback
export class ChainReader {
  readonly provider: JsonRpcProvider;
  readonly contract: FreelanceMarketplace;
  private readonly manifest: DeploymentManifest;

  constructor(provider: JsonRpcProvider, manifest: DeploymentManifest) {
    this.provider = provider;
    this.manifest = manifest;
    // methods built from ABI at runtime
    this.contract = new Contract(
      manifest.contractAddress,
      MARKETPLACE_ABI,
      provider
    ) as unknown as FreelanceMarketplace;
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      throw errors.unavailable("The blockchain node cannot be reached right now");
    }
  }

  head(): Promise<ChainHead> {
    return this.guard(async () => {
      const block = await this.provider.getBlock("latest");
      if (block === null || block.hash === null) throw new Error("no head block");
      return { number: block.number, hash: block.hash, timestamp: block.timestamp };
    });
  }

  blockAt(number: number): Promise<ChainHead | null> {
    return this.guard(async () => {
      const block = await this.provider.getBlock(number);
      if (block === null || block.hash === null) return null;
      return { number: block.number, hash: block.hash, timestamp: block.timestamp };
    });
  }

  order(orderKey: string): Promise<ChainOrder> {
    return this.guard(async () => {
      const o = await this.contract.getOrder(orderKey);
      return {
        buyer: o.buyer.toLowerCase(),
        seller: o.seller.toLowerCase(),
        arbitrator: o.arbitrator.toLowerCase(),
        licenceMode: pick(LICENCE_MODES, o.licenceMode),
        state: pick(CHAIN_ORDER_STATES, o.state),
        outcome: pick(SETTLEMENT_OUTCOMES, o.outcome),
        licenceGranted: o.licenceGranted,
        productPublished: o.productPublished,
        priceWei: o.priceWei,
        disputeDepositWei: o.disputeDepositWei,
        buyerRefundWei: o.buyerRefundWei,
        fundedAt: Number(o.fundedAt),
        deliveryDeadline: Number(o.deliveryDeadline),
        reviewDeadline: Number(o.reviewDeadline),
        arbitrationDeadline: Number(o.arbitrationDeadline),
        settledAt: Number(o.settledAt),
        contentHash: o.contentHash,
        manifestHash: o.manifestHash,
        reasonHash: o.reasonHash,
        resolutionHash: o.resolutionHash,
      };
    });
  }

  hasOrderLicence(orderKey: string, wallet: string): Promise<boolean> {
    return this.guard(() => this.contract.walletHasLicenceForOrder(orderKey, wallet));
  }

  hasProductLicence(productKey: string, wallet: string): Promise<boolean> {
    return this.guard(() => this.contract.walletHasLicenceForProduct(productKey, wallet));
  }

  creditOf(wallet: string): Promise<bigint> {
    return this.guard(() => this.contract.creditOf(wallet));
  }

  isInvalidated(orderKey: string): Promise<boolean> {
    return this.guard(() => this.contract.isInvalidated(orderKey));
  }

  // null when node matches manifest
  async identityProblem(): Promise<string | null> {
    return this.guard(async () => {
      const genesis = await this.provider.getBlock(0);
      if (genesis === null || genesis.hash !== this.manifest.genesisBlockHash) {
        return "The node's genesis block differs from the deployment manifest";
      }
      const code = await this.provider.getCode(this.manifest.contractAddress);
      if (code === "0x") return "No contract code at the deployment address: the chain was restarted";
      const deploymentId = await this.contract.deploymentId();
      if (deploymentId.toLowerCase() !== this.manifest.deploymentId) {
        return "The contract's deployment ID differs from the manifest";
      }
      const deployBlock = await this.provider.getBlock(this.manifest.deploymentBlock);
      if (deployBlock === null || deployBlock.hash !== this.manifest.deploymentBlockHash) {
        return "The deployment block differs from the manifest";
      }
      return null;
    });
  }
}
