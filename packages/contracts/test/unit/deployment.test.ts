import { expect } from "chai";
import {
  DISPUTE_DEPOSIT_BPS,
  EXCLUSIVE_TEMPLATE,
  FEE_BPS,
  NON_EXCLUSIVE_TEMPLATE,
  ZERO_HASH,
  computeOrderKey,
  calculateProductKey,
  hashOrderTerms,
} from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { ZERO_ADDRESS, randomHash } from "../helpers/constants.ts";
import { defaultConfig, loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { buildOrderTerms } from "../helpers/order-terms.ts";

describe("deployment", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  async function deployWith(
    configChange: Partial<ReturnType<typeof defaultConfig>>,
    arbitrators: string[] = [fx.admin.address],
  ): Promise<unknown> {
    const config = { ...defaultConfig(randomHash(), fx.admin.address), ...configChange };
    return ethers.deployContract("FreelanceMarketplace", [config, arbitrators]);
  }

  describe("constructor validation", function () {
    it("rejects a zero deployment id", async function () {
      await expect(deployWith({ deploymentId: ZERO_HASH })).to.be.revertedWithCustomError(
        fx.marketplace,
        "IsEmptyHash",
      );
    });

    it("rejects a zero treasury", async function () {
      await expect(deployWith({ treasury: ZERO_ADDRESS })).to.be.revertedWithCustomError(
        fx.marketplace,
        "IsEmptyAddress",
      );
    });

    const invalidConfigs: Record<string, Partial<ReturnType<typeof defaultConfig>>> = {
      "fee of 10000 bps": { feeBps: 10_000 },
      "deposit of 10000 bps": { disputeDepositBps: 10_000 },
      "identical templates": { nonExclusiveTemplateHash: EXCLUSIVE_TEMPLATE.hash },
    };
    const emptyTemplates: Record<string, Partial<ReturnType<typeof defaultConfig>>> = {
      "zero exclusive template": { exclusiveTemplateHash: ZERO_HASH },
      "zero non-exclusive template": { nonExclusiveTemplateHash: ZERO_HASH },
    };
    for (const [name, change] of Object.entries(emptyTemplates)) {
      it(`rejects ${name} with IsEmptyHash`, async function () {
        await expect(deployWith(change)).to.be.revertedWithCustomError(
          fx.marketplace,
          "IsEmptyHash",
        );
      });
    }

    for (const [name, change] of Object.entries(invalidConfigs)) {
      it(`rejects ${name} with InvalidConfig`, async function () {
        await expect(deployWith(change)).to.be.revertedWithCustomError(
          fx.marketplace,
          "InvalidConfig",
        );
      });
    }

    it("rejects an empty arbitrator list", async function () {
      await expect(deployWith({}, [])).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidArbitratorList",
      );
    });

    it("accepts ten arbitrators and rejects eleven", async function () {
      const signers = await ethers.getSigners();
      const addresses = signers.slice(0, 11).map((signer) => signer.address);
      await expect(deployWith({}, addresses.slice(0, 10))).not.to.revert(ethers);
      await expect(deployWith({}, addresses)).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidArbitratorList",
      );
    });

    it("rejects a duplicate arbitrator", async function () {
      await expect(
        deployWith({}, [fx.admin.address, fx.arbitrator2.address, fx.admin.address]),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidArbitratorList");
    });

    it("rejects a zero arbitrator", async function () {
      await expect(deployWith({}, [fx.admin.address, ZERO_ADDRESS])).to.be.revertedWithCustomError(
        fx.marketplace,
        "IsEmptyAddress",
      );
    });

    it("allows the treasury to be an approved arbitrator", async function () {
      expect(await fx.marketplace.treasury()).to.equal(fx.admin.address);
      expect(await fx.marketplace.isApprovedArbitrator(fx.admin.address)).to.equal(true);
    });
  });

  describe("views", function () {
    it("exposes the fixed configuration", async function () {
      const config = await fx.marketplace.getConfig();
      expect(config.deploymentId).to.equal(fx.deploymentId);
      expect(config.treasury).to.equal(fx.admin.address);
      expect(config.feeBps).to.equal(BigInt(FEE_BPS));
      expect(config.disputeDepositBps).to.equal(BigInt(DISPUTE_DEPOSIT_BPS));
      expect(config.exclusiveTemplateHash).to.equal(EXCLUSIVE_TEMPLATE.hash);
      expect(config.nonExclusiveTemplateHash).to.equal(NON_EXCLUSIVE_TEMPLATE.hash);
      expect(await fx.marketplace.deploymentId()).to.equal(fx.deploymentId);
      expect(await fx.marketplace.feeBasisPoints()).to.equal(BigInt(FEE_BPS));
      expect(await fx.marketplace.complaintDepositBasisPoints()).to.equal(BigInt(DISPUTE_DEPOSIT_BPS));
    });

    it("lists the approved arbitrators and the reserved accounts", async function () {
      expect(await fx.marketplace.approvedArbitrators()).to.deep.equal([
        fx.admin.address,
        fx.arbitrator2.address,
      ]);
      expect(await fx.marketplace.isApprovedArbitrator(fx.stranger.address)).to.equal(false);
      expect(await fx.marketplace.isTreasuryOrArbitrator(fx.admin.address)).to.equal(true);
      expect(await fx.marketplace.isTreasuryOrArbitrator(fx.arbitrator2.address)).to.equal(true);
      expect(await fx.marketplace.isTreasuryOrArbitrator(fx.buyer.address)).to.equal(false);
    });

    it("computes order and product keys like the shared helpers", async function () {
      const requestId = randomHash();
      expect(
        await fx.marketplace.buildOrderKeyFromParticipants(fx.buyer.address, fx.seller.address, requestId),
      ).to.equal(computeOrderKey(fx.deploymentId, fx.buyer.address, fx.seller.address, requestId));
      const productId = randomHash();
      expect(await fx.marketplace.calculateProductKey(fx.seller.address, productId)).to.equal(
        calculateProductKey(fx.seller.address, productId),
      );
    });

    it("computes the EIP-712 digest like the shared helper", async function () {
      const terms = await buildOrderTerms(fx);
      const json = {
        ...terms,
        licenceMode: Number(terms.licenceMode),
        priceWei: terms.priceWei.toString(),
        deliveryDuration: terms.deliveryDuration.toString(),
        reviewDuration: terms.reviewDuration.toString(),
        arbitrationDuration: terms.arbitrationDuration.toString(),
        offerCreatedAt: terms.offerCreatedAt.toString(),
        fundingExpiry: terms.fundingExpiry.toString(),
        feeBps: Number(terms.feeBps),
        disputeDepositBps: Number(terms.disputeDepositBps),
      };
      expect(await fx.marketplace.calculateOrderTermsHashForSigning(terms)).to.equal(
        hashOrderTerms(fx.domain, json),
      );
    });

    it("starts with no order, product, licence, credit, or locked funds", async function () {
      const key = randomHash();
      expect((await fx.marketplace.getOrder(key)).state).to.equal(0n);
      await expect(fx.marketplace.getProduct(key)).to.be.revertedWithCustomError(
        fx.marketplace,
        "ProductNotFound",
      );
      expect(await fx.marketplace.isInvalidated(key)).to.equal(false);
      expect(await fx.marketplace.walletHasLicenceForOrder(key, fx.buyer.address)).to.equal(false);
      expect(await fx.marketplace.walletHasLicenceForProduct(key, fx.buyer.address)).to.equal(false);
      expect(await fx.marketplace.creditOf(fx.buyer.address)).to.equal(0n);
      expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
      expect(await fx.marketplace.totalDepositsHeld()).to.equal(0n);
      expect(await fx.marketplace.totalCredits()).to.equal(0n);
    });
  });
});
