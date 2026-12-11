import { expect } from "chai";
import { ethers } from "../helpers/connection.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { fundedOrder } from "../helpers/order-states.ts";
import { buildOrderTerms, orderKeyOf, type OrderTerms } from "../helpers/order-terms.ts";

describe("invalidateOrder", function () {
  let fx: Fixture;
  let terms: OrderTerms;

  beforeEach(async function () {
    fx = await loadMarketplace();
    terms = await buildOrderTerms(fx);
  });

  for (const role of ["buyer", "seller"] as const) {
    it(`lets the ${role} invalidate an unfunded key and emits OrderInvalidated`, async function () {
      await expect(
        fx.marketplace
          .connect(fx[role])
          .cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller),
      )
        .to.emit(fx.marketplace, "OrderInvalidated")
        .withArgs(orderKeyOf(terms), terms.requestId, terms.buyer, terms.seller, fx[role].address);
      expect(await fx.marketplace.isInvalidated(orderKeyOf(terms))).to.equal(true);
    });
  }

  for (const role of ["stranger", "buyer2", "admin", "arbitrator2"] as const) {
    it(`rejects the ${role}, who is not a party, with NotOrderParty`, async function () {
      await expect(
        fx.marketplace
          .connect(fx[role])
          .cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller),
      ).to.be.revertedWithCustomError(fx.marketplace, "NotOrderParty");
      expect(await fx.marketplace.isInvalidated(orderKeyOf(terms))).to.equal(false);
    });
  }

  it("a third party naming itself as a party reaches only a different key", async function () {
    await fx.marketplace
      .connect(fx.stranger)
      .cancelUnpaidOffer(terms.requestId, fx.stranger.address, terms.seller);
    expect(await fx.marketplace.isInvalidated(orderKeyOf(terms))).to.equal(false);
    const strangerKey = await fx.marketplace.buildOrderKeyFromParticipants(
      fx.stranger.address,
      terms.seller,
      terms.requestId,
    );
    expect(await fx.marketplace.isInvalidated(strangerKey)).to.equal(true);
  });

  it("is idempotent: a second call succeeds without another event", async function () {
    await fx.marketplace
      .connect(fx.buyer)
      .cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller);
    await expect(
      fx.marketplace.connect(fx.seller).cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller),
    ).not.to.emit(fx.marketplace, "OrderInvalidated");
    expect(await fx.marketplace.isInvalidated(orderKeyOf(terms))).to.equal(true);
  });

  it("rejects a funded key with OrderAlreadyFunded", async function () {
    const order = await fundedOrder(fx);
    for (const party of [fx.buyer, fx.seller]) {
      await expect(
        fx.marketplace
          .connect(party)
          .cancelUnpaidOffer(order.terms.requestId, order.terms.buyer, order.terms.seller),
      ).to.be.revertedWithCustomError(fx.marketplace, "OrderAlreadyFunded");
    }
    expect(await fx.marketplace.isInvalidated(order.orderKey)).to.equal(false);
  });

  it("moves no ETH and creates no credit", async function () {
    await expect(
      fx.marketplace.connect(fx.buyer).cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller),
    ).to.changeEtherBalances(ethers, [fx.marketplace], [0n]);
    expect(await fx.marketplace.totalCredits()).to.equal(0n);
  });
});
