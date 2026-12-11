import { expect } from "chai";
import { DURATION_LIMITS, NON_EXCLUSIVE_TEMPLATE, ZERO_HASH } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { MODE, STATE, ZERO_ADDRESS } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  buildOrderTerms,
  orderKeyOf,
  sendFund,
  signByParties,
  type OrderTerms,
} from "../helpers/order-terms.ts";
import { BOUNDARY, atTimestamp } from "../helpers/time-and-credit.ts";

const MIN = BigInt(DURATION_LIMITS.minSeconds);
const MAX_DELIVERY = BigInt(DURATION_LIMITS.maxDeliverySeconds);
const MAX_REVIEW = BigInt(DURATION_LIMITS.maxReviewSeconds);
const MAX_ARBITRATION = BigInt(DURATION_LIMITS.maxArbitrationSeconds);
const MAX_WINDOW = BigInt(DURATION_LIMITS.maxFundingWindowSeconds);
const MAX_UINT128 = (1n << 128n) - 1n;

describe("fundOrder", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  async function fundWith(overrides: Partial<OrderTerms>, value?: bigint) {
    const terms = await buildOrderTerms(fx, overrides);
    const signed = await signByParties(fx, terms);
    return sendFund(fx, signed, fx.buyer, value ?? terms.priceWei);
  }

  it("locks the exact price, records the order, and emits OrderFunded", async function () {
    const terms = await buildOrderTerms(fx, { licenceMode: MODE.RESALE_PERMITTED });
    const signed = await signByParties(fx, terms);
    const fundedAt = terms.offerCreatedAt + 10n;
    await atTimestamp(fundedAt);
    const tx = sendFund(fx, signed);
    await expect(tx)
      .to.emit(fx.marketplace, "OrderFunded")
      .withArgs(
        orderKeyOf(terms),
        terms.requestId,
        terms.buyer,
        terms.seller,
        terms.arbitrator,
        MODE.RESALE_PERMITTED,
        terms.priceWei,
        terms.briefHash,
        terms.partyDetailsHash,
        NON_EXCLUSIVE_TEMPLATE.hash,
        fundedAt,
        fundedAt + terms.deliveryDuration,
        terms.reviewDuration,
        terms.arbitrationDuration,
      );
    await expect(tx).to.changeEtherBalances(
      ethers,
      [fx.buyer, fx.marketplace],
      [-terms.priceWei, terms.priceWei],
    );

    const order = await fx.marketplace.getOrder(orderKeyOf(terms));
    expect(order.state).to.equal(STATE.FUNDED);
    expect(order.buyer).to.equal(terms.buyer);
    expect(order.seller).to.equal(terms.seller);
    expect(order.arbitrator).to.equal(terms.arbitrator);
    expect(order.priceWei).to.equal(terms.priceWei);
    expect(order.fundedAt).to.equal(fundedAt);
    expect(order.deliveryDeadline).to.equal(fundedAt + terms.deliveryDuration);
    expect(order.reviewDuration).to.equal(terms.reviewDuration);
    expect(order.arbitrationDuration).to.equal(terms.arbitrationDuration);
    expect(await fx.marketplace.totalLockedAmount()).to.equal(terms.priceWei);
    expect(await fx.marketplace.totalCredits()).to.equal(0n);
  });

  describe("permissions", function () {
    for (const role of ["seller", "stranger", "admin", "arbitrator2"] as const) {
      it(`rejects the ${role} sending the buyer's signed offer`, async function () {
        const signed = await signByParties(fx, await buildOrderTerms(fx));
        await expect(sendFund(fx, signed, fx[role])).to.be.revertedWithCustomError(
          fx.marketplace,
          "NotBuyer",
        );
      });
    }

    it("rejects an arbitrator that is not approved", async function () {
      await expect(fundWith({ arbitrator: fx.stranger.address })).to.be.revertedWithCustomError(
        fx.marketplace,
        "ArbitratorNotApproved",
      );
    });

    it("accepts either approved arbitrator, including the treasury", async function () {
      await expect(fundWith({ arbitrator: fx.admin.address })).not.to.revert(ethers);
      await expect(fundWith({ arbitrator: fx.arbitrator2.address })).not.to.revert(ethers);
    });

    for (const role of ["admin", "arbitrator2"] as const) {
      it(`rejects the reserved ${role} as seller`, async function () {
        const terms = await buildOrderTerms(fx, { seller: fx[role].address });
        const signed = await signByParties(fx, terms, fx.buyer, fx[role]);
        await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
          fx.marketplace,
          "ReservedAccount",
        );
      });

      it(`rejects the reserved ${role} as buyer`, async function () {
        const terms = await buildOrderTerms(fx, { buyer: fx[role].address });
        const signed = await signByParties(fx, terms, fx[role], fx.seller);
        await expect(sendFund(fx, signed, fx[role])).to.be.revertedWithCustomError(
          fx.marketplace,
          "ReservedAccount",
        );
      });
    }
  });

  describe("value", function () {
    for (const [name, delta] of [
      ["too low", -1n],
      ["too high", 1n],
    ] as const) {
      it(`rejects msg.value ${name} with WrongValue`, async function () {
        const price = 10n ** 18n;
        await expect(fundWith({ priceWei: price }, price + delta))
          .to.be.revertedWithCustomError(fx.marketplace, "WrongValue")
          .withArgs(price, price + delta);
      });
    }

    it("rejects a missing msg.value", async function () {
      await expect(fundWith({}, 0n))
        .to.be.revertedWithCustomError(fx.marketplace, "WrongValue")
        .withArgs(10n ** 18n, 0n);
    });
  });

  describe("terms validation", function () {
    const cases: Array<[string, (fx: Fixture) => Partial<OrderTerms>, string]> = [
      ["another treasury", (f) => ({ treasury: f.stranger.address }), "TermsConfigMismatch"],
      ["another fee rate", () => ({ feeBps: 99n }), "TermsConfigMismatch"],
      ["another deposit rate", () => ({ disputeDepositBps: 51n }), "TermsConfigMismatch"],
      [
        "an exclusive mode with the non-exclusive template",
        () => ({ licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash }),
        "LicenceTemplateMismatch",
      ],
      ["a zero request id", () => ({ requestId: ZERO_HASH }), "IsEmptyHash"],
      ["a zero brief hash", () => ({ briefHash: ZERO_HASH }), "IsEmptyHash"],
      ["a zero party-details hash", () => ({ partyDetailsHash: ZERO_HASH }), "IsEmptyHash"],
      ["a zero price", () => ({ priceWei: 0n }), "InvalidPrice"],
      ["a price above uint128", () => ({ priceWei: MAX_UINT128 + 1n }), "InvalidPrice"],
      ["buyer equal to seller", (f) => ({ seller: f.buyer.address }), "InvalidParties"],
      ["a zero seller", () => ({ seller: ZERO_ADDRESS }), "IsEmptyAddress"],
      ["delivery below minimum", () => ({ deliveryDuration: MIN - 1n }), "DurationOutOfRange"],
      [
        "delivery above maximum",
        () => ({ deliveryDuration: MAX_DELIVERY + 1n }),
        "DurationOutOfRange",
      ],
      ["review below minimum", () => ({ reviewDuration: MIN - 1n }), "DurationOutOfRange"],
      ["review above maximum", () => ({ reviewDuration: MAX_REVIEW + 1n }), "DurationOutOfRange"],
      [
        "arbitration below minimum",
        () => ({ arbitrationDuration: MIN - 1n }),
        "DurationOutOfRange",
      ],
      [
        "arbitration above maximum",
        () => ({ arbitrationDuration: MAX_ARBITRATION + 1n }),
        "DurationOutOfRange",
      ],
    ];
    for (const [name, change, error] of cases) {
      it(`rejects ${name} with ${error}`, async function () {
        const overrides = change(fx);
        const value = overrides.priceWei === MAX_UINT128 + 1n ? 0n : undefined;
        await expect(fundWith(overrides, value)).to.be.revertedWithCustomError(
          fx.marketplace,
          error,
        );
      });
    }

    it("accepts every duration at its minimum and at its maximum", async function () {
      await expect(
        fundWith({ deliveryDuration: MIN, reviewDuration: MIN, arbitrationDuration: MIN }),
      ).not.to.revert(ethers);
      await expect(
        fundWith({
          deliveryDuration: MAX_DELIVERY,
          reviewDuration: MAX_REVIEW,
          arbitrationDuration: MAX_ARBITRATION,
        }),
      ).not.to.revert(ethers);
    });

    it("rejects an expiry equal to creation and one beyond seven days", async function () {
      const now = (await buildOrderTerms(fx)).offerCreatedAt;
      await expect(
        fundWith({ offerCreatedAt: now, fundingExpiry: now }),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidFundingWindow");
      await expect(
        fundWith({ offerCreatedAt: now, fundingExpiry: now + MAX_WINDOW + 1n }),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidFundingWindow");
      await expect(
        fundWith({ offerCreatedAt: now, fundingExpiry: now + MAX_WINDOW }),
      ).not.to.revert(ethers);
    });
  });

  describe("time boundaries", function () {
    for (const { label, offset } of BOUNDARY) {
      it(`funding expiry at ${label}`, async function () {
        const terms = await buildOrderTerms(fx);
        const signed = await signByParties(fx, terms);
        await atTimestamp(terms.fundingExpiry + offset);
        if (offset > 0n) {
          await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
            fx.marketplace,
            "OfferExpired",
          );
        } else {
          await expect(sendFund(fx, signed)).not.to.revert(ethers);
        }
      });
    }

    it("rejects an offer created in the future until its creation time", async function () {
      const now = (await buildOrderTerms(fx)).offerCreatedAt;
      const terms = await buildOrderTerms(fx, { offerCreatedAt: now + 100n });
      const signed = await signByParties(fx, terms);
      await atTimestamp(now + 99n);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "OfferNotYetValid",
      );
      await atTimestamp(now + 100n);
      await expect(sendFund(fx, signed)).not.to.revert(ethers);
    });
  });

  describe("replay of the order key", function () {
    it("rejects funding the same key twice", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      await sendFund(fx, signed);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "OrderAlreadyFunded",
      );
    });

    it("rejects an invalidated key", async function () {
      const terms = await buildOrderTerms(fx);
      const signed = await signByParties(fx, terms);
      await fx.marketplace
        .connect(fx.seller)
        .cancelUnpaidOffer(terms.requestId, terms.buyer, terms.seller);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "OrderIsInvalidated",
      );
    });
  });
});
