import { expect } from "chai";
import { ethers } from "../helpers/connection.ts";
import { MODE, OUTCOME, STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  disputedOrder,
  fundedOrder,
  submittedOrder,
  type OrderHandle,
} from "../helpers/order-states.ts";
import { expectSettlement, split } from "../helpers/settlement.ts";
import { BOUNDARY, atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("settleAfterReview", function () {
  let fx: Fixture;
  let order: OrderHandle;

  beforeEach(async function () {
    fx = await loadMarketplace();
    order = await submittedOrder(fx, { licenceMode: MODE.RESALE_PERMITTED, priceWei: 10_001n });
  });

  async function reviewDeadlineOf(key: string): Promise<bigint> {
    return (await fx.marketplace.getOrder(key)).reviewDeadline;
  }

  for (const { label, offset } of BOUNDARY) {
    it(`${offset > 0n ? "allows" : "rejects"} settlement at ${label}`, async function () {
      await atTimestamp((await reviewDeadlineOf(order.orderKey)) + offset);
      const tx = fx.marketplace.connect(fx.stranger).autoAcceptAfterReviewDeadline(order.orderKey);
      if (offset > 0n) {
        await expect(tx).not.to.revert(ethers);
      } else {
        await expect(tx).to.be.revertedWithCustomError(fx.marketplace, "DeadlineNotPassed");
      }
    });
  }

  it("pays like an acceptance and grants the licence, callable by anyone", async function () {
    const settledAt = (await reviewDeadlineOf(order.orderKey)) + 1n;
    const { sellerCredit, fee } = split(order.terms.priceWei, 0n);
    expect([sellerCredit, fee]).to.deep.equal([9_901n, 100n]);
    const accounts = [fx.buyer, fx.seller, fx.admin, fx.stranger].map((s) => s.address);
    const changes = await creditChanges(fx, accounts, async () => {
      await atTimestamp(settledAt);
      await expectSettlement(
        fx,
        order,
        fx.marketplace.connect(fx.stranger).autoAcceptAfterReviewDeadline(order.orderKey),
        { outcome: OUTCOME.REVIEW_TIMEOUT, buyerRefundWei: 0n, licenceGranted: true, settledAt },
      );
    });
    expect(changes).to.deep.equal([0n, sellerCredit, fee, 0n]);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
  });

  it("rejects a disputed order even after the review deadline", async function () {
    const disputed = await disputedOrder(fx);
    await atTimestamp((await reviewDeadlineOf(disputed.orderKey)) + 1n);
    await expect(fx.marketplace.autoAcceptAfterReviewDeadline(disputed.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.DISPUTED);
  });

  it("rejects an undelivered order, an unfunded key, and a second settlement", async function () {
    const funded = await fundedOrder(fx);
    await expect(fx.marketplace.autoAcceptAfterReviewDeadline(funded.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.FUNDED);
    await expect(fx.marketplace.autoAcceptAfterReviewDeadline(randomHash()))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.NONE);
    await atTimestamp((await reviewDeadlineOf(order.orderKey)) + 1n);
    await fx.marketplace.autoAcceptAfterReviewDeadline(order.orderKey);
    await expect(fx.marketplace.autoAcceptAfterReviewDeadline(order.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.SETTLED);
  });

  it("after the review deadline the buyer can neither accept nor dispute", async function () {
    await atTimestamp((await reviewDeadlineOf(order.orderKey)) + 1n);
    await expect(
      fx.marketplace.connect(fx.buyer).acceptDelivery(order.orderKey),
    ).to.be.revertedWithCustomError(fx.marketplace, "DeadlinePassed");
    await expect(
      fx.marketplace.connect(fx.buyer).openComplaint(order.orderKey, randomHash(), { value: 50n }),
    ).to.be.revertedWithCustomError(fx.marketplace, "DeadlinePassed");
  });
});
