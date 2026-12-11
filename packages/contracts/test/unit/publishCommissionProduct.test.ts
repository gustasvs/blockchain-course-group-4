import { expect } from "chai";
import { ethers } from "../helpers/connection.ts";
import { MODE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import {
  acceptedOrder,
  arbitratedOrder,
  arbitrationTimeoutOrder,
  disputedOrder,
  fundedOrder,
  nonDeliveryOrder,
  reviewTimeoutOrder,
  submittedOrder,
  type OrderHandle,
} from "../helpers/order-states.ts";
import { DEFAULT_PRICE, type OrderTerms } from "../helpers/order-terms.ts";
import {
  buildProductTerms,
  commissionProductTerms,
  productKeyOf,
  type ProductTerms,
} from "../helpers/product-terms.ts";

const RESALE: Partial<OrderTerms> = { licenceMode: MODE.RESALE_PERMITTED };

describe("publishCommissionedResellableProduct", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  function publish(
    order: OrderHandle,
    terms: ProductTerms,
    role: "seller" | "buyer" | "stranger" = "seller",
  ) {
    return fx.marketplace.connect(fx[role]).publishCommissionedResellableProduct(order.orderKey, terms);
  }

  const eligible: Record<string, (fx: Fixture) => Promise<OrderHandle>> = {
    accepted: (f) => acceptedOrder(f, RESALE),
    "settled after review": (f) => reviewTimeoutOrder(f, RESALE),
    "full award with licence": (f) => arbitratedOrder(f, 0n, true, RESALE),
    "partial award with licence": (f) => arbitratedOrder(f, DEFAULT_PRICE / 2n, true, RESALE),
  };
  for (const [name, settle] of Object.entries(eligible)) {
    it(`publishes a resale-permitted order ${name}, exactly once`, async function () {
      const order = await settle(fx);
      const terms = commissionProductTerms(order);
      const productKey = productKeyOf(fx, terms);
      await expect(publish(order, terms))
        .to.emit(fx.marketplace, "ProductPublished")
        .withArgs(
          productKey,
          terms.productId,
          fx.seller.address,
          order.orderKey,
          order.contentHash,
          terms.previewHash,
          order.manifestHash,
          terms.metadataHash,
          terms.licenceTemplateHash,
          terms.priceWei,
        );
      const product = await fx.marketplace.getProduct(productKey);
      expect(product.sourceOrderKey).to.equal(order.orderKey);
      expect(product.active).to.equal(true);
      expect((await fx.marketplace.getOrder(order.orderKey)).productPublished).to.equal(true);

      await expect(publish(order, commissionProductTerms(order))).to.be.revertedWithCustomError(
        fx.marketplace,
        "SourceAlreadyPublished",
      );
    });
  }

  const ineligible: Record<string, (fx: Fixture) => Promise<OrderHandle>> = {
    "an exclusive accepted order": (f) => acceptedOrder(f),
    "an exclusive full award with licence": (f) => arbitratedOrder(f, 0n, true),
    "a non-delivery refund": (f) => nonDeliveryOrder(f, RESALE),
    "a full arbitration refund": (f) => arbitratedOrder(f, DEFAULT_PRICE, false, RESALE),
    "an arbitration timeout": (f) => arbitrationTimeoutOrder(f, RESALE),
    "compensation without licence": (f) => arbitratedOrder(f, DEFAULT_PRICE / 2n, false, RESALE),
    "full payment without licence": (f) => arbitratedOrder(f, 0n, false, RESALE),
    "a disputed order": (f) => disputedOrder(f, RESALE),
    "a funded order": (f) => fundedOrder(f, RESALE),
    "a submitted order": (f) => submittedOrder(f, RESALE),
  };
  for (const [name, reach] of Object.entries(ineligible)) {
    it(`rejects ${name} with SourceNotEligible`, async function () {
      const order = await reach(fx);
      const terms = commissionProductTerms(order);
      await expect(publish(order, terms)).to.be.revertedWithCustomError(
        fx.marketplace,
        "SourceNotEligible",
      );
    });
  }

  for (const role of ["buyer", "stranger"] as const) {
    it(`rejects the ${role} with NotSeller`, async function () {
      const order = await acceptedOrder(fx, RESALE);
      const terms = commissionProductTerms(order, { creator: fx[role].address });
      await expect(publish(order, terms, role)).to.be.revertedWithCustomError(
        fx.marketplace,
        "NotSeller",
      );
    });
  }

  it("rejects an unknown order key with NotSeller", async function () {
    const terms = buildProductTerms(fx.seller.address, { sourceOrderKey: randomHash() });
    await expect(
      fx.marketplace.connect(fx.seller).publishCommissionedResellableProduct(terms.sourceOrderKey, terms),
    ).to.be.revertedWithCustomError(fx.marketplace, "NotSeller");
  });

  const mismatches: Record<string, (o: OrderHandle) => Partial<ProductTerms>> = {
    "content hash": () => ({ contentHash: randomHash() }),
    "manifest hash": () => ({ manifestHash: randomHash() }),
    "source order key": () => ({ sourceOrderKey: randomHash() }),
  };
  for (const [name, change] of Object.entries(mismatches)) {
    it(`rejects a mismatched ${name} with SourceHashMismatch`, async function () {
      const order = await acceptedOrder(fx, RESALE);
      await expect(
        publish(order, commissionProductTerms(order, change(order))),
      ).to.be.revertedWithCustomError(fx.marketplace, "SourceHashMismatch");
      expect((await fx.marketplace.getOrder(order.orderKey)).productPublished).to.equal(false);
    });
  }

  it("rejects a source key belonging to another eligible order", async function () {
    const first = await acceptedOrder(fx, RESALE);
    const second = await acceptedOrder(fx, RESALE);
    const terms = commissionProductTerms(second);
    await expect(publish(first, terms)).to.be.revertedWithCustomError(
      fx.marketplace,
      "SourceHashMismatch",
    );
  });

  it("rejects terms naming another creator with NotCreator and stays publishable", async function () {
    const order = await acceptedOrder(fx, RESALE);
    await expect(
      publish(order, commissionProductTerms(order, { creator: fx.buyer.address })),
    ).to.be.revertedWithCustomError(fx.marketplace, "NotCreator");
    await expect(publish(order, commissionProductTerms(order))).not.to.revert(ethers);
  });

  it("the commissioning buyer keeps the order licence after publication", async function () {
    const order = await acceptedOrder(fx, RESALE);
    await publish(order, commissionProductTerms(order));
    expect(await fx.marketplace.walletHasLicenceForOrder(order.orderKey, fx.buyer.address)).to.equal(true);
  });
});
