import { expect } from "chai";
import { feeOf } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { ZERO_ADDRESS } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { acceptedOrder } from "../helpers/order-states.ts";
import { buildProductTerms, productKeyOf, publishedProduct } from "../helpers/product-terms.ts";
import type { ReentrancyAttacker, RejectingReceiver } from "../../types/ethers-contracts/index.ts";

describe("withdrawTo", function () {
  let fx: Fixture;
  let credit: bigint;
  let fee: bigint;

  beforeEach(async function () {
    fx = await loadMarketplace();
    const { terms, productKey } = await publishedProduct(fx);
    await fx.marketplace
      .connect(fx.buyer)
      .buyProduct(productKey, terms.priceWei, { value: terms.priceWei });
    fee = feeOf(terms.priceWei);
    credit = terms.priceWei - fee;
  });

  /** A contract creator earns credit by selling one product to the fixture buyer. */
  async function earnAsContract(creator: ReentrancyAttacker | RejectingReceiver): Promise<bigint> {
    const terms = buildProductTerms(await creator.getAddress());
    await creator.publish(terms);
    const key = productKeyOf(fx, terms);
    await fx.marketplace
      .connect(fx.buyer)
      .buyProduct(key, terms.priceWei, { value: terms.priceWei });
    return terms.priceWei - feeOf(terms.priceWei);
  }

  it("moves the caller's whole credit to itself and emits Withdrawal", async function () {
    const tx = fx.marketplace.connect(fx.seller).withdrawTo(fx.seller.address);
    await expect(tx)
      .to.emit(fx.marketplace, "Withdrawal")
      .withArgs(fx.seller.address, fx.seller.address, credit);
    await expect(tx).to.changeEtherBalances(ethers, [fx.seller, fx.marketplace], [credit, -credit]);
    expect(await fx.marketplace.creditOf(fx.seller.address)).to.equal(0n);
    expect(await fx.marketplace.totalCredits()).to.equal(fee);
  });

  it("can pay another recipient", async function () {
    await expect(
      fx.marketplace.connect(fx.seller).withdrawTo(fx.stranger.address),
    ).to.changeEtherBalances(ethers, [fx.stranger, fx.seller], [credit, 0n]);
  });

  it("pays the treasury and the arbitrator their own credits", async function () {
    expect(await fx.marketplace.creditOf(fx.admin.address)).to.equal(fee);
    await expect(fx.marketplace.connect(fx.admin).withdrawTo(fx.admin.address))
      .to.emit(fx.marketplace, "Withdrawal")
      .withArgs(fx.admin.address, fx.admin.address, fee);
    expect(await fx.marketplace.totalCredits()).to.equal(credit);
  });

  it("rejects a zero recipient with IsEmptyAddress", async function () {
    await expect(
      fx.marketplace.connect(fx.seller).withdrawTo(ZERO_ADDRESS),
    ).to.be.revertedWithCustomError(fx.marketplace, "IsEmptyAddress");
  });

  it("rejects a repeated withdrawal with NothingToWithdraw", async function () {
    await fx.marketplace.connect(fx.seller).withdrawTo(fx.seller.address);
    await expect(
      fx.marketplace.connect(fx.seller).withdrawTo(fx.seller.address),
    ).to.be.revertedWithCustomError(fx.marketplace, "NothingToWithdraw");
  });

  it("nobody can withdraw another account's credit", async function () {
    for (const thief of [fx.stranger, fx.buyer, fx.arbitrator2]) {
      await expect(
        fx.marketplace.connect(thief).withdrawTo(thief.address),
      ).to.be.revertedWithCustomError(fx.marketplace, "NothingToWithdraw");
    }
    expect(await fx.marketplace.creditOf(fx.seller.address)).to.equal(credit);
  });

  it("withdraws settlement credit after an accepted commission", async function () {
    const order = await acceptedOrder(fx);
    const orderCredit = order.terms.priceWei - feeOf(order.terms.priceWei);
    await expect(
      fx.marketplace.connect(fx.seller).withdrawTo(fx.seller.address),
    ).to.changeEtherBalance(ethers, fx.seller, credit + orderCredit);
  });

  describe("failing recipient", function () {
    let receiver: RejectingReceiver;
    let earned: bigint;

    beforeEach(async function () {
      // Generic Contract from deployContract; the artifact deployed is RejectingReceiver.
      receiver = (await ethers.deployContract("RejectingReceiver", [
        fx.address,
      ])) as unknown as RejectingReceiver;
      earned = await earnAsContract(receiver);
    });

    it("passes on the recipient's own error and keeps the credit", async function () {
      await expect(receiver.withdrawToSelf()).to.be.revertedWithCustomError(
        receiver,
        "EthNotAccepted",
      );
      expect(await fx.marketplace.creditOf(await receiver.getAddress())).to.equal(earned);
    });

    it("the kept credit can then be withdrawn to another address", async function () {
      await expect(receiver.withdrawToSelf()).to.be.revertedWithCustomError(
        receiver,
        "EthNotAccepted",
      );
      await expect(receiver.withdrawTo(fx.stranger.address)).to.changeEtherBalances(
        ethers,
        [fx.stranger, fx.marketplace],
        [earned, -earned],
      );
      expect(await fx.marketplace.creditOf(await receiver.getAddress())).to.equal(0n);
    });
  });

  it("a re-entering recipient cannot withdraw twice", async function () {
    // Generic Contract from deployContract; the artifact deployed is ReentrancyAttacker.
    const attacker = (await ethers.deployContract("ReentrancyAttacker", [
      fx.address,
    ])) as unknown as ReentrancyAttacker;
    const earned = await earnAsContract(attacker);
    const totalBefore = await fx.marketplace.totalCredits();

    await expect(attacker.attack()).to.changeEtherBalances(
      ethers,
      [attacker, fx.marketplace],
      [earned, -earned],
    );
    expect(await attacker.reentered()).to.equal(true);
    expect(await attacker.reentryFailed()).to.equal(true);
    expect(await fx.marketplace.creditOf(await attacker.getAddress())).to.equal(0n);
    expect(await fx.marketplace.totalCredits()).to.equal(totalBefore - earned);
  });
});
