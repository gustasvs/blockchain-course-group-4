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
import type { OrderTerms } from "../helpers/order-terms.ts";
import { expectSettlement, split } from "../helpers/settlement.ts";
import { BOUNDARY, atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("acceptDelivery", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  async function acceptAt(order: OrderHandle, offset: bigint) {
    const { reviewDeadline } = await fx.marketplace.getOrder(order.orderKey);
    await atTimestamp(reviewDeadline + offset);
    return { tx: fx.marketplace.connect(fx.buyer).acceptDelivery(order.orderKey), reviewDeadline };
  }

  for (const [name, mode] of [
    ["exclusive", MODE.EXCLUSIVE],
    ["resale-permitted", MODE.RESALE_PERMITTED],
  ] as const) {
    it(`settles a ${name} order: seller and fee credited, licence granted`, async function () {
      const order = await submittedOrder(fx, { licenceMode: mode });
      const price = order.terms.priceWei;
      const { sellerCredit, fee } = split(price, 0n);
      const accounts = [fx.buyer, fx.seller, fx.admin, fx.arbitrator2].map((s) => s.address);
      const changes = await creditChanges(fx, accounts, async () => {
        const { tx, reviewDeadline } = await acceptAt(order, -10n);
        await expectSettlement(fx, order, tx, {
          outcome: OUTCOME.ACCEPTED,
          buyerRefundWei: 0n,
          licenceGranted: true,
          settledAt: reviewDeadline - 10n,
        });
      });
      expect(changes).to.deep.equal([0n, sellerCredit, fee, 0n]);
      expect(fee).to.equal(price / 100n);
      expect((await fx.marketplace.getOrder(order.orderKey)).state).to.equal(STATE.SETTLED);
      expect(await fx.marketplace.totalLockedAmount()).to.equal(0n);
      expect(await fx.marketplace.walletHasLicenceForOrder(order.orderKey, fx.stranger.address)).to.equal(
        false,
      );
    });
  }

  describe("rounding", function () {
    const cases: Array<[bigint, bigint]> = [
      [1n, 0n],
      [99n, 0n],
      [100n, 1n],
      [199n, 1n],
      [10_001n, 100n],
    ];
    for (const [price, fee] of cases) {
      it(`price ${price} wei: fee ${fee} wei, remainder to the seller`, async function () {
        const order = await submittedOrder(fx, { priceWei: price } satisfies Partial<OrderTerms>);
        const changes = await creditChanges(fx, [fx.seller.address, fx.admin.address], () =>
          fx.marketplace.connect(fx.buyer).acceptDelivery(order.orderKey),
        );
        expect(changes).to.deep.equal([price - fee, fee]);
      });
    }
  });

  for (const role of ["seller", "stranger", "buyer2", "arbitrator2", "admin"] as const) {
    it(`rejects the ${role} with NotBuyer`, async function () {
      const order = await submittedOrder(fx);
      await expect(
        fx.marketplace.connect(fx[role]).acceptDelivery(order.orderKey),
      ).to.be.revertedWithCustomError(fx.marketplace, "NotBuyer");
    });
  }

  it("rejects an order with no delivery, a disputed order, and a settled order", async function () {
    const funded = await fundedOrder(fx);
    await expect(fx.marketplace.connect(fx.buyer).acceptDelivery(funded.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.FUNDED);
    const disputed = await disputedOrder(fx);
    await expect(fx.marketplace.connect(fx.buyer).acceptDelivery(disputed.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.DISPUTED);
    const submitted = await submittedOrder(fx);
    await fx.marketplace.connect(fx.buyer).acceptDelivery(submitted.orderKey);
    await expect(fx.marketplace.connect(fx.buyer).acceptDelivery(submitted.orderKey))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.SETTLED);
    await expect(fx.marketplace.connect(fx.buyer).acceptDelivery(randomHash()))
      .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
      .withArgs(STATE.SUBMITTED, STATE.NONE);
  });

  describe("review deadline", function () {
    for (const { label, offset } of BOUNDARY) {
      it(`${offset > 0n ? "rejects" : "allows"} acceptance at ${label}`, async function () {
        const order = await submittedOrder(fx);
        const { tx } = await acceptAt(order, offset);
        if (offset > 0n) {
          await expect(tx).to.be.revertedWithCustomError(fx.marketplace, "DeadlinePassed");
        } else {
          await expect(tx).not.to.revert(ethers);
        }
      });
    }
  });
});
