import { expect } from "chai";
import { ZERO_HASH, disputeDepositOf } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { MODE, OUTCOME, STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  acceptedOrder,
  disputedOrder,
  submittedOrder,
  type OrderHandle,
} from "../helpers/order-states.ts";
import { DEFAULT_PRICE } from "../helpers/order-terms.ts";
import { expectSettlement, split } from "../helpers/settlement.ts";
import { BOUNDARY, atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("resolveDispute", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  const price = DEFAULT_PRICE;
  const deposit = disputeDepositOf(price);
  const outcomes: Array<[string, bigint, boolean]> = [
    ["full buyer refund", price, false],
    ["full seller award with licence", 0n, true],
    ["full seller payment without licence", 0n, false],
    ["partial award with licence", price / 4n, true],
    ["partial award without licence", price / 4n, false],
  ];

  for (const [name, refund, grant] of outcomes) {
    it(`${name}: exact credits, deposit to the arbitrator`, async function () {
      const order = await disputedOrder(fx, { licenceMode: MODE.RESALE_PERMITTED });
      const { arbitrationDeadline } = await fx.marketplace.getOrder(order.orderKey);
      const resolutionHash = randomHash();
      const { sellerCredit, fee } = split(price, refund);
      const accounts = [fx.buyer, fx.seller, fx.admin, fx.arbitrator2].map((s) => s.address);
      const changes = await creditChanges(fx, accounts, async () => {
        await atTimestamp(arbitrationDeadline);
        const tx = fx.marketplace
          .connect(fx.arbitrator2)
          .arbitratorDecides(order.orderKey, refund, grant, resolutionHash);
        await expectSettlement(fx, order, tx, {
          outcome: OUTCOME.ARBITRATED,
          buyerRefundWei: refund,
          licenceGranted: grant,
          settledAt: arbitrationDeadline,
          resolutionHash,
          depositRecipient: fx.arbitrator2.address,
          depositWei: deposit,
        });
      });
      expect(changes).to.deep.equal([refund, sellerCredit, fee, deposit]);
      expect(await fx.marketplace.totalDepositsHeld()).to.equal(0n);
      expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
      expect((await fx.marketplace.getOrder(order.orderKey)).state).to.equal(STATE.SETTLED);
    });
  }

  it("a treasury that is the named arbitrator receives fee plus deposit", async function () {
    const order = await disputedOrder(fx, { arbitrator: fx.admin.address });
    const refund = price / 2n;
    const { fee } = split(price, refund);
    const [adminChange] = await creditChanges(fx, [fx.admin.address], () =>
      fx.marketplace.connect(fx.admin).arbitratorDecides(order.orderKey, refund, true, randomHash()),
    );
    expect(adminChange).to.equal(fee + deposit);
  });

  it("rounds odd prices: fee floors, remainder to the seller, deposit floors", async function () {
    const order = await disputedOrder(fx, { priceWei: 10_001n });
    const accounts = [fx.buyer, fx.seller, fx.admin, fx.arbitrator2].map((s) => s.address);
    const changes = await creditChanges(fx, accounts, () =>
      fx.marketplace.connect(fx.arbitrator2).arbitratorDecides(order.orderKey, 1n, true, randomHash()),
    );
    expect(changes).to.deep.equal([1n, 9_900n, 100n, 50n]);
  });

  it("a zero deposit is settled without a deposit credit", async function () {
    const order = await disputedOrder(fx, { priceWei: 199n });
    const changes = await creditChanges(fx, [fx.arbitrator2.address, fx.seller.address], () =>
      fx.marketplace.connect(fx.arbitrator2).arbitratorDecides(order.orderKey, 0n, true, randomHash()),
    );
    expect(changes).to.deep.equal([0n, 198n]);
  });

  describe("allocation bounds", function () {
    let order: OrderHandle;
    beforeEach(async function () {
      order = await disputedOrder(fx);
    });

    it("rejects a refund above the price", async function () {
      await expect(
        fx.marketplace
          .connect(fx.arbitrator2)
          .arbitratorDecides(order.orderKey, price + 1n, false, randomHash()),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidAllocation");
    });

    it("rejects a full refund that grants a licence", async function () {
      await expect(
        fx.marketplace
          .connect(fx.arbitrator2)
          .arbitratorDecides(order.orderKey, price, true, randomHash()),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidAllocation");
    });

    it("rejects a zero resolution hash", async function () {
      await expect(
        fx.marketplace.connect(fx.arbitrator2).arbitratorDecides(order.orderKey, 0n, true, ZERO_HASH),
      ).to.be.revertedWithCustomError(fx.marketplace, "IsEmptyHash");
    });
  });

  describe("permissions", function () {
    for (const role of ["admin", "buyer", "seller", "stranger"] as const) {
      it(`rejects the ${role}, who is not the named arbitrator, with NotArbitrator`, async function () {
        const order = await disputedOrder(fx);
        await expect(
          fx.marketplace.connect(fx[role]).arbitratorDecides(order.orderKey, 0n, true, randomHash()),
        ).to.be.revertedWithCustomError(fx.marketplace, "NotArbitrator");
      });
    }

    it("when the admin is named, the other approved arbitrator cannot resolve", async function () {
      const order = await disputedOrder(fx, { arbitrator: fx.admin.address });
      await expect(
        fx.marketplace
          .connect(fx.arbitrator2)
          .arbitratorDecides(order.orderKey, 0n, true, randomHash()),
      ).to.be.revertedWithCustomError(fx.marketplace, "NotArbitrator");
      await expect(
        fx.marketplace.connect(fx.admin).arbitratorDecides(order.orderKey, 0n, true, randomHash()),
      ).not.to.revert(ethers);
    });
  });

  it("rejects an undisputed, a settled, and an unfunded order", async function () {
    const submitted = await submittedOrder(fx);
    await expect(
      fx.marketplace
        .connect(fx.arbitrator2)
        .arbitratorDecides(submitted.orderKey, 0n, true, randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SUBMITTED);
    const settled = await acceptedOrder(fx);
    await expect(
      fx.marketplace
        .connect(fx.arbitrator2)
        .arbitratorDecides(settled.orderKey, 0n, true, randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SETTLED);
    await expect(
      fx.marketplace.connect(fx.arbitrator2).arbitratorDecides(randomHash(), 0n, true, randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.NONE);
  });

  it("a second resolution reverts and changes nothing", async function () {
    const order = await disputedOrder(fx);
    await fx.marketplace
      .connect(fx.arbitrator2)
      .arbitratorDecides(order.orderKey, 0n, true, randomHash());
    const before = await fx.marketplace.getOrder(order.orderKey);
    await expect(
      fx.marketplace
        .connect(fx.arbitrator2)
        .arbitratorDecides(order.orderKey, price, false, randomHash()),
    )
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.DISPUTED, STATE.SETTLED);
    expect(await fx.marketplace.getOrder(order.orderKey)).to.deep.equal(before);
  });

  describe("arbitration deadline", function () {
    for (const { label, offset } of BOUNDARY) {
      it(`${offset > 0n ? "rejects" : "allows"} resolution at ${label}`, async function () {
        const order = await disputedOrder(fx);
        const { arbitrationDeadline } = await fx.marketplace.getOrder(order.orderKey);
        await atTimestamp(arbitrationDeadline + offset);
        const tx = fx.marketplace
          .connect(fx.arbitrator2)
          .arbitratorDecides(order.orderKey, 0n, true, randomHash());
        if (offset > 0n) {
          await expect(tx).to.be.revertedWithCustomError(fx.marketplace, "DeadlinePassed");
        } else {
          await expect(tx).not.to.revert(ethers);
        }
      });
    }
  });
});
