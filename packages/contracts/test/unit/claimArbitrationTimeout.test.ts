import { expect } from "chai";
import { disputeDepositOf } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { MODE, OUTCOME, STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { disputedOrder, submittedOrder, type OrderHandle } from "../helpers/order-states.ts";
import { expectSettlement } from "../helpers/settlement.ts";
import { BOUNDARY, atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("claimArbitrationTimeout", function () {
  let fx: Fixture;
  let order: OrderHandle;

  beforeEach(async function () {
    fx = await loadMarketplace();
    order = await disputedOrder(fx, { licenceMode: MODE.RESALE_PERMITTED });
  });

  async function arbitrationDeadline(): Promise<bigint> {
    return (await fx.marketplace.getOrder(order.orderKey)).arbitrationDeadline;
  }

  for (const { label, offset } of BOUNDARY) {
    it(`${offset > 0n ? "allows" : "rejects"} the fallback at ${label}`, async function () {
      await atTimestamp((await arbitrationDeadline()) + offset);
      const tx = fx.marketplace.connect(fx.stranger).refundBuyerAfterArbitratorMissedDeadline(order.orderKey);
      if (offset > 0n) {
        await expect(tx).not.to.revert(ethers);
      } else {
        await expect(tx).to.be.revertedWithCustomError(fx.marketplace, "DeadlineNotPassed");
      }
    });
  }

  it("refunds the price and returns the deposit to the buyer, with no licence", async function () {
    const price = order.terms.priceWei;
    const deposit = disputeDepositOf(price);
    const settledAt = (await arbitrationDeadline()) + 1n;
    const accounts = [fx.buyer, fx.seller, fx.admin, fx.arbitrator2].map((s) => s.address);
    const changes = await creditChanges(fx, accounts, async () => {
      await atTimestamp(settledAt);
      await expectSettlement(
        fx,
        order,
        fx.marketplace.connect(fx.stranger).refundBuyerAfterArbitratorMissedDeadline(order.orderKey),
        {
          outcome: OUTCOME.ARBITRATION_TIMEOUT,
          buyerRefundWei: price,
          licenceGranted: false,
          settledAt,
          depositRecipient: fx.buyer.address,
          depositWei: deposit,
        },
      );
    });
    expect(changes).to.deep.equal([price + deposit, 0n, 0n, 0n]);
    expect(await fx.marketplace.totalDepositsHeld()).to.equal(0n);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
  });

  it("after the fallback the arbitrator can no longer resolve", async function () {
    await atTimestamp((await arbitrationDeadline()) + 1n);
    await fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(order.orderKey);
    await expect(
      fx.marketplace.connect(fx.arbitrator2).arbitratorDecides(order.orderKey, 0n, true, randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SETTLED);
    await expect(fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(order.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SETTLED);
  });

  it("after a timely resolution the fallback reverts", async function () {
    await fx.marketplace
      .connect(fx.arbitrator2)
      .arbitratorDecides(order.orderKey, 0n, true, randomHash());
    await atTimestamp((await arbitrationDeadline()) + 1n);
    await expect(fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(order.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SETTLED);
  });

  it("rejects an undisputed order and an unfunded key", async function () {
    const submitted = await submittedOrder(fx);
    await expect(fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(submitted.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SUBMITTED);
    await expect(fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(randomHash()))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.NONE);
  });
});
