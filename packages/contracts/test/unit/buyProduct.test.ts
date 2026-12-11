import { expect } from "chai";
import { NON_EXCLUSIVE_TEMPLATE, feeOf } from "@group4/shared";
import { ethers, networkHelpers } from "../helpers/connection.ts";
import { LICENCE_KIND, MODE, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { acceptedOrder } from "../helpers/order-states.ts";
import {
  commissionProductTerms,
  productKeyOf,
  publishedProduct,
  type ProductTerms,
} from "../helpers/product-terms.ts";
import { atTimestamp, creditChanges } from "../helpers/time-and-credit.ts";

describe("buyProduct", function () {
  let fx: Fixture;
  let terms: ProductTerms;
  let productKey: string;

  beforeEach(async function () {
    fx = await loadMarketplace();
    ({ terms, productKey } = await publishedProduct(fx));
  });

  function buyAs(
    role: "buyer" | "buyer2" | "seller" | "stranger" | "admin" | "arbitrator2",
    expected: bigint = terms.priceWei,
    value: bigint = expected,
    key: string = productKey,
  ) {
    return fx.marketplace.connect(fx[role]).buyProduct(key, expected, { value });
  }

  it("credits seller and treasury, grants the licence, and emits both events", async function () {
    const price = terms.priceWei;
    const fee = feeOf(price);
    const purchasedAt = BigInt(await networkHelpers.time.latest()) + 50n;
    const accounts = [fx.buyer, fx.seller, fx.admin].map((s) => s.address);
    const changes = await creditChanges(fx, accounts, async () => {
      await atTimestamp(purchasedAt);
      const tx = buyAs("buyer");
      await expect(tx)
        .to.emit(fx.marketplace, "ProductPurchased")
        .withArgs(productKey, fx.buyer.address, price, price - fee, fee, purchasedAt);
      await expect(tx)
        .to.emit(fx.marketplace, "LicenceGranted")
        .withArgs(
          productKey,
          fx.buyer.address,
          LICENCE_KIND.PRODUCT,
          NON_EXCLUSIVE_TEMPLATE.hash,
          purchasedAt,
        );
      await expect(tx).to.changeEtherBalances(ethers, [fx.buyer, fx.marketplace], [-price, price]);
    });
    expect(changes).to.deep.equal([0n, price - fee, fee]);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer.address)).to.equal(true);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer2.address)).to.equal(false);
  });

  for (const [price, fee] of [
    [1n, 0n],
    [199n, 1n],
    [10_001n, 100n],
  ] as const) {
    it(`rounds a ${price} wei sale: fee ${fee}, remainder to the creator`, async function () {
      await fx.marketplace.connect(fx.seller).setProductPrice(productKey, price);
      const changes = await creditChanges(fx, [fx.seller.address, fx.admin.address], () =>
        buyAs("buyer", price),
      );
      expect(changes).to.deep.equal([price - fee, fee]);
    });
  }

  it("sells a commissioned product to a new purchaser", async function () {
    const order = await acceptedOrder(fx, { licenceMode: MODE.RESALE_PERMITTED });
    const commissioned = commissionProductTerms(order);
    await fx.marketplace.connect(fx.seller).publishCommissionedResellableProduct(order.orderKey, commissioned);
    const key = productKeyOf(fx, commissioned);
    const price = commissioned.priceWei;
    const changes = await creditChanges(fx, [fx.seller.address, fx.admin.address], () =>
      buyAs("buyer2", price, price, key),
    );
    expect(changes).to.deep.equal([price - feeOf(price), feeOf(price)]);
    expect(await fx.marketplace.walletHasLicenceForProduct(key, fx.buyer2.address)).to.equal(true);
  });

  it("rejects a stale expected price after a price change with PriceMismatch", async function () {
    const newPrice = terms.priceWei + 1n;
    await fx.marketplace.connect(fx.seller).setProductPrice(productKey, newPrice);
    await expect(buyAs("buyer", terms.priceWei, newPrice))
      .to.be.revertedWithCustomError(fx.marketplace, "PriceMismatch")
      .withArgs(newPrice, terms.priceWei);
    await expect(buyAs("buyer", newPrice)).not.to.revert(ethers);
  });

  it("rejects a value different from the price with WrongValue", async function () {
    for (const value of [0n, terms.priceWei - 1n, terms.priceWei + 1n]) {
      await expect(buyAs("buyer", terms.priceWei, value))
        .to.be.revertedWithCustomError(fx.marketplace, "WrongValue")
        .withArgs(terms.priceWei, value);
    }
  });

  it("rejects self-purchase with SelfPurchase", async function () {
    await expect(buyAs("seller")).to.be.revertedWithCustomError(fx.marketplace, "SelfPurchase");
  });

  for (const role of ["admin", "arbitrator2"] as const) {
    it(`rejects the reserved ${role} with ReservedAccount`, async function () {
      await expect(buyAs(role)).to.be.revertedWithCustomError(fx.marketplace, "ReservedAccount");
    });
  }

  it("rejects a duplicate purchase with AlreadyLicensed", async function () {
    await buyAs("buyer");
    await expect(buyAs("buyer")).to.be.revertedWithCustomError(fx.marketplace, "AlreadyLicensed");
  });

  it("rejects an unknown product and an inactive product", async function () {
    await expect(
      buyAs("buyer", terms.priceWei, terms.priceWei, randomHash()),
    ).to.be.revertedWithCustomError(fx.marketplace, "ProductNotFound");
    await fx.marketplace.connect(fx.seller).setProductActive(productKey, false);
    await expect(buyAs("buyer")).to.be.revertedWithCustomError(fx.marketplace, "ProductInactive");
  });

  it("licence persists after a price change and deactivation; seller withdraws the sale", async function () {
    await buyAs("buyer");
    await fx.marketplace.connect(fx.seller).setProductPrice(productKey, terms.priceWei * 2n);
    await fx.marketplace.connect(fx.seller).setProductActive(productKey, false);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer.address)).to.equal(true);

    const credit = terms.priceWei - feeOf(terms.priceWei);
    await expect(
      fx.marketplace.connect(fx.seller).withdrawTo(fx.seller.address),
    ).to.changeEtherBalances(ethers, [fx.seller, fx.marketplace], [credit, -credit]);
  });
});
