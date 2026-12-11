import { expect } from "chai";
import { ZERO_HASH } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { OUTCOME, STATE, ZERO_ADDRESS, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { fundedOrder, submittedOrder, type OrderHandle } from "../helpers/order-states.ts";
import { BOUNDARY, atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("claimNonDelivery", function () {
  let fx: Fixture;
  let order: OrderHandle;

  beforeEach(async function () {
    fx = await loadMarketplace();
    order = await fundedOrder(fx);
  });

  async function deliveryDeadline(): Promise<bigint> {
    return (await fx.marketplace.getOrder(order.orderKey)).deliveryDeadline;
  }

  for (const { label, offset } of BOUNDARY) {
    it(`${offset > 0n ? "allows" : "rejects"} the claim at ${label}`, async function () {
      await atTimestamp((await deliveryDeadline()) + offset);
      const claim = fx.marketplace.connect(fx.stranger).refundBuyerAfterMissedDeadline(order.orderKey);
      if (offset > 0n) {
        await expect(claim).not.to.revert(ethers);
      } else {
        await expect(claim).to.be.revertedWithCustomError(fx.marketplace, "DeadlineNotPassed");
      }
    });
  }

  it("refunds the full price to the buyer with no fee and no licence", async function () {
    const settledAt = (await deliveryDeadline()) + 1n;
    const price = order.terms.priceWei;
    const accounts = [fx.buyer.address, fx.seller.address, fx.admin.address, fx.stranger.address];
    const changes = await creditChanges(fx, accounts, async () => {
      await atTimestamp(settledAt);
      const tx = fx.marketplace.connect(fx.stranger).refundBuyerAfterMissedDeadline(order.orderKey);
      await expect(tx).not.to.emit(fx.marketplace, "LicenceGranted");
      await expect(tx)
        .to.emit(fx.marketplace, "OrderSettled")
        .withArgs(
          order.orderKey,
          OUTCOME.NON_DELIVERY_REFUND,
          price,
          0n,
          0n,
          false,
          ZERO_HASH,
          ZERO_ADDRESS,
          0n,
          settledAt,
        );
    });
    expect(changes).to.deep.equal([price, 0n, 0n, 0n]);

    const record = await fx.marketplace.getOrder(order.orderKey);
    expect(record.state).to.equal(STATE.SETTLED);
    expect(record.outcome).to.equal(OUTCOME.NON_DELIVERY_REFUND);
    expect(record.buyerRefundWei).to.equal(price);
    expect(record.licenceGranted).to.equal(false);
    expect(record.settledAt).to.equal(settledAt);
    expect(await fx.marketplace.walletHasLicenceForOrder(order.orderKey, fx.buyer.address)).to.equal(false);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
    expect(await fx.marketplace.totalCredits()).to.equal(price);
  });

  it("the buyer can be the caller too", async function () {
    await atTimestamp((await deliveryDeadline()) + 1n);
    await expect(fx.marketplace.connect(fx.buyer).refundBuyerAfterMissedDeadline(order.orderKey)).not.to.revert(
      ethers,
    );
  });

  it("rejects a claim once a delivery was submitted, even after the delivery deadline", async function () {
    const submitted = await submittedOrder(fx);
    const record = await fx.marketplace.getOrder(submitted.orderKey);
    await atTimestamp(record.deliveryDeadline + 1n);
    await expect(fx.marketplace.refundBuyerAfterMissedDeadline(submitted.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.SUBMITTED);
  });

  it("rejects a second claim with WrongOrderState", async function () {
    await atTimestamp((await deliveryDeadline()) + 1n);
    await fx.marketplace.refundBuyerAfterMissedDeadline(order.orderKey);
    await expect(fx.marketplace.refundBuyerAfterMissedDeadline(order.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.SETTLED);
    expect(await fx.marketplace.creditOf(fx.buyer.address)).to.equal(order.terms.priceWei);
  });

  it("rejects an unfunded key", async function () {
    await expect(fx.marketplace.refundBuyerAfterMissedDeadline(randomHash()))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.NONE);
  });
});
