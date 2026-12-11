/**
 * No second settlement: after every terminal outcome each order transition reverts with
 * WrongOrderState, before and after all deadlines, and neither the record nor any credit changes.
 */
import { expect } from "chai";
import type { ContractTransactionResponse } from "ethers";
import { networkHelpers } from "../helpers/connection.ts";
import { MODE, STATE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { SETTLERS, type OrderHandle } from "../helpers/order-states.ts";
import { creditsOf } from "../helpers/time-and-credit.ts";

type Transition = [
  string,
  bigint,
  (fx: Fixture, o: OrderHandle) => Promise<ContractTransactionResponse>,
];

const TRANSITIONS: Transition[] = [
  [
    "submitDelivery",
    STATE.FUNDED,
    (fx, o) =>
      fx.marketplace.connect(fx.seller).submitDelivery(o.orderKey, randomHash(), randomHash()),
  ],
  ["claimNonDelivery", STATE.FUNDED, (fx, o) => fx.marketplace.refundBuyerAfterMissedDeadline(o.orderKey)],
  [
    "acceptDelivery",
    STATE.SUBMITTED,
    (fx, o) => fx.marketplace.connect(fx.buyer).acceptDelivery(o.orderKey),
  ],
  [
    "openDispute",
    STATE.SUBMITTED,
    (fx, o) =>
      fx.marketplace.connect(fx.buyer).openComplaint(o.orderKey, randomHash(), { value: 0n }),
  ],
  ["settleAfterReview", STATE.SUBMITTED, (fx, o) => fx.marketplace.autoAcceptAfterReviewDeadline(o.orderKey)],
  [
    "resolveDispute",
    STATE.DISPUTED,
    (fx, o) =>
      fx.marketplace.connect(o.arbitrator).arbitratorDecides(o.orderKey, 0n, true, randomHash()),
  ],
  [
    "claimArbitrationTimeout",
    STATE.DISPUTED,
    (fx, o) => fx.marketplace.refundBuyerAfterArbitratorMissedDeadline(o.orderKey),
  ],
];

const FORTY_DAYS = 40 * 24 * 60 * 60;

describe("settlement finality", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  for (const [outcome, settle] of Object.entries(SETTLERS)) {
    it(`after ${outcome} every further transition reverts with WrongOrderState`, async function () {
      const order = await settle(fx, { licenceMode: MODE.RESALE_PERMITTED });
      const record = await fx.marketplace.getOrder(order.orderKey);
      expect(record.state).to.equal(STATE.SETTLED);
      const accounts = fx.actors.map((a) => a.address);
      const credits = await creditsOf(fx, accounts);

      for (const jump of [0, FORTY_DAYS]) {
        if (jump > 0) await networkHelpers.time.increase(jump);
        for (const [name, expectedState, send] of TRANSITIONS) {
          await expect(send(fx, order), name)
            .to.be.revertedWithCustomError(fx.marketplace, "WrongOrderState")
            .withArgs(expectedState, STATE.SETTLED);
        }
      }
      expect(await fx.marketplace.getOrder(order.orderKey)).to.deep.equal(record);
      expect(await creditsOf(fx, accounts)).to.deep.equal(credits);
    });
  }
});
