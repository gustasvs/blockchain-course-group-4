import { expect } from "chai";
import { ZERO_HASH } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  acceptedOrder,
  disputedOrder,
  fundedOrder,
  type OrderHandle,
} from "../helpers/order-states.ts";
import { BOUNDARY, atTimestamp } from "../helpers/time-and-credit.ts";

describe("submitDelivery", function () {
  let fx: Fixture;
  let order: OrderHandle;

  beforeEach(async function () {
    fx = await loadMarketplace();
    order = await fundedOrder(fx);
  });

  function submitAs(role: "buyer" | "seller" | "stranger" | "admin" | "arbitrator2") {
    return fx.marketplace
      .connect(fx[role])
      .submitDelivery(order.orderKey, order.contentHash, order.manifestHash);
  }

  it("records the hashes, starts the review clock, and emits DeliverySubmitted", async function () {
    const record = await fx.marketplace.getOrder(order.orderKey);
    const submittedAt = record.fundedAt + 100n;
    await atTimestamp(submittedAt);
    await expect(submitAs("seller"))
      .to.emit(fx.marketplace, "DeliverySubmitted")
      .withArgs(
        order.orderKey,
        order.contentHash,
        order.manifestHash,
        submittedAt,
        submittedAt + order.terms.reviewDuration,
      );
    const after = await fx.marketplace.getOrder(order.orderKey);
    expect(after.state).to.equal(STATE.SUBMITTED);
    expect(after.contentHash).to.equal(order.contentHash);
    expect(after.manifestHash).to.equal(order.manifestHash);
    expect(after.reviewDeadline).to.equal(submittedAt + order.terms.reviewDuration);
    expect(await fx.marketplace.totalCredits()).to.equal(0n);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(order.terms.priceWei);
  });

  for (const role of ["buyer", "stranger", "admin", "arbitrator2"] as const) {
    it(`rejects the ${role} with NotSeller`, async function () {
      await expect(submitAs(role)).to.be.revertedWithCustomError(fx.marketplace, "NotSeller");
    });
  }

  it("rejects a zero content hash and a zero manifest hash", async function () {
    const seller = fx.marketplace.connect(fx.seller);
    await expect(
      seller.submitDelivery(order.orderKey, ZERO_HASH, order.manifestHash),
    ).to.be.revertedWithCustomError(fx.marketplace, "IsEmptyHash");
    await expect(
      seller.submitDelivery(order.orderKey, order.contentHash, ZERO_HASH),
    ).to.be.revertedWithCustomError(fx.marketplace, "IsEmptyHash");
  });

  it("rejects an unfunded key", async function () {
    await expect(
      fx.marketplace.connect(fx.seller).submitDelivery(randomHash(), randomHash(), randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.NONE);
  });

  it("allows exactly one delivery: a second submission reverts", async function () {
    await submitAs("seller");
    await expect(
      fx.marketplace.connect(fx.seller).submitDelivery(order.orderKey, randomHash(), randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.SUBMITTED);
    expect((await fx.marketplace.getOrder(order.orderKey)).contentHash).to.equal(order.contentHash);
  });

  it("rejects submission on disputed and settled orders", async function () {
    const disputed = await disputedOrder(fx);
    await expect(
      fx.marketplace
        .connect(fx.seller)
        .submitDelivery(disputed.orderKey, randomHash(), randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.DISPUTED);
    const settled = await acceptedOrder(fx);
    await expect(
      fx.marketplace
        .connect(fx.seller)
        .submitDelivery(settled.orderKey, randomHash(), randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.FUNDED, STATE.SETTLED);
  });

  describe("delivery deadline", function () {
    for (const { label, offset } of BOUNDARY) {
      it(`${offset > 0n ? "rejects" : "allows"} submission at ${label}`, async function () {
        const { deliveryDeadline } = await fx.marketplace.getOrder(order.orderKey);
        await atTimestamp(deliveryDeadline + offset);
        if (offset > 0n) {
          await expect(submitAs("seller")).to.be.revertedWithCustomError(
            fx.marketplace,
            "DeadlinePassed",
          );
        } else {
          await expect(submitAs("seller")).not.to.revert(ethers);
          const record = await fx.marketplace.getOrder(order.orderKey);
          expect(record.reviewDeadline).to.equal(
            deliveryDeadline + offset + order.terms.reviewDuration,
          );
        }
      });
    }
  });
});
