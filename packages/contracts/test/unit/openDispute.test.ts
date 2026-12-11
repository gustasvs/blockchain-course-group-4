import { expect } from "chai";
import { ZERO_HASH, disputeDepositOf } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  acceptedOrder,
  disputedOrder,
  fundedOrder,
  submittedOrder,
  type OrderHandle,
} from "../helpers/order-states.ts";
import { BOUNDARY, atTimestamp } from "../helpers/time-and-credit.ts";

describe("openDispute", function () {
  let fx: Fixture;
  let order: OrderHandle;
  let deposit: bigint;

  beforeEach(async function () {
    fx = await loadMarketplace();
    order = await submittedOrder(fx);
    deposit = disputeDepositOf(order.terms.priceWei);
  });

  function disputeAs(
    role: "buyer" | "seller" | "stranger" | "arbitrator2",
    value: bigint = deposit,
    key: string = order.orderKey,
  ) {
    return fx.marketplace.connect(fx[role]).openComplaint(key, order.reasonHash, { value });
  }

  it("holds the deposit, starts the arbitration clock, and emits DisputeOpened", async function () {
    const { reviewDeadline } = await fx.marketplace.getOrder(order.orderKey);
    const openedAt = reviewDeadline - 5n;
    await atTimestamp(openedAt);
    const tx = disputeAs("buyer");
    await expect(tx)
      .to.emit(fx.marketplace, "DisputeOpened")
      .withArgs(
        order.orderKey,
        fx.buyer.address,
        fx.arbitrator2.address,
        order.reasonHash,
        deposit,
        openedAt,
        openedAt + order.terms.arbitrationDuration,
      );
    await expect(tx).to.changeEtherBalances(
      ethers,
      [fx.buyer, fx.marketplace],
      [-deposit, deposit],
    );
    await expect(tx).not.to.emit(fx.marketplace, "OrderSettled");

    const record = await fx.marketplace.getOrder(order.orderKey);
    expect(record.state).to.equal(STATE.DISPUTED);
    expect(record.reasonHash).to.equal(order.reasonHash);
    expect(record.disputeDepositWei).to.equal(deposit);
    expect(record.arbitrationDeadline).to.equal(openedAt + order.terms.arbitrationDuration);
    expect(await fx.marketplace.totalDepositsHeld()).to.equal(deposit);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(order.terms.priceWei);
    expect(await fx.marketplace.totalCredits()).to.equal(0n);
  });

  it("charges floor(price * 50 / 10000) as the deposit", async function () {
    expect(deposit).to.equal(order.terms.priceWei / 200n);
    expect(await fx.marketplace.complaintDepositFor(order.orderKey)).to.equal(deposit);
  });

  describe("wrong deposit", function () {
    const cases: Array<[string, (d: bigint) => bigint]> = [
      ["missing", () => 0n],
      ["too low", (d) => d - 1n],
      ["too high", (d) => d + 1n],
      ["equal to the price", () => 10n ** 18n],
    ];
    for (const [name, valueOf] of cases) {
      it(`rejects a ${name} deposit with WrongValue`, async function () {
        await expect(disputeAs("buyer", valueOf(deposit)))
          .to.be.revertedWithCustomError(fx.marketplace, "WrongValue")
          .withArgs(deposit, valueOf(deposit));
        expect((await fx.marketplace.getOrder(order.orderKey)).state).to.equal(STATE.SUBMITTED);
      });
    }
  });

  describe("rounded deposits", function () {
    const cases: Array<[bigint, bigint]> = [
      [1n, 0n],
      [199n, 0n],
      [200n, 1n],
      [10_001n, 50n],
    ];
    for (const [price, expected] of cases) {
      it(`price ${price} wei needs a deposit of exactly ${expected} wei`, async function () {
        const small = await submittedOrder(fx, { priceWei: price });
        expect(await fx.marketplace.complaintDepositFor(small.orderKey)).to.equal(expected);
        await expect(disputeAs("buyer", expected + 1n, small.orderKey))
          .to.be.revertedWithCustomError(fx.marketplace, "WrongValue")
          .withArgs(expected, expected + 1n);
        await expect(disputeAs("buyer", expected, small.orderKey)).not.to.revert(ethers);
        expect((await fx.marketplace.getOrder(small.orderKey)).disputeDepositWei).to.equal(
          expected,
        );
      });
    }
  });

  it("rejects a zero reason hash", async function () {
    await expect(
      fx.marketplace.connect(fx.buyer).openComplaint(order.orderKey, ZERO_HASH, { value: deposit }),
    ).to.be.revertedWithCustomError(fx.marketplace, "IsEmptyHash");
  });

  for (const role of ["seller", "stranger", "arbitrator2"] as const) {
    it(`rejects the ${role} with NotBuyer`, async function () {
      await expect(disputeAs(role)).to.be.revertedWithCustomError(fx.marketplace, "NotBuyer");
    });
  }

  it("rejects a funded, an already disputed, a settled, and an unfunded order", async function () {
    const funded = await fundedOrder(fx);
    await expect(disputeAs("buyer", deposit, funded.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.FUNDED);
    const disputed = await disputedOrder(fx);
    await expect(disputeAs("buyer", deposit, disputed.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.DISPUTED);
    const settled = await acceptedOrder(fx);
    await expect(disputeAs("buyer", deposit, settled.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.SETTLED);
    await expect(disputeAs("buyer", 0n, randomHash()))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.NONE);
  });

  describe("review deadline", function () {
    for (const { label, offset } of BOUNDARY) {
      it(`${offset > 0n ? "rejects" : "allows"} a dispute at ${label}`, async function () {
        const { reviewDeadline } = await fx.marketplace.getOrder(order.orderKey);
        await atTimestamp(reviewDeadline + offset);
        if (offset > 0n) {
          await expect(disputeAs("buyer")).to.be.revertedWithCustomError(
            fx.marketplace,
            "DeadlinePassed",
          );
        } else {
          await expect(disputeAs("buyer")).not.to.revert(ethers);
        }
      });
    }
  });
});
