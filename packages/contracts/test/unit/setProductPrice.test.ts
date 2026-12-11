import { expect } from "chai";
import { randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { publishedProduct, type ProductTerms } from "../helpers/product-terms.ts";

const MAX_UINT128 = (1n << 128n) - 1n;

describe("setProductPrice", function () {
  let fx: Fixture;
  let terms: ProductTerms;
  let productKey: string;

  beforeEach(async function () {
    fx = await loadMarketplace();
    ({ terms, productKey } = await publishedProduct(fx));
  });

  it("changes only the price and emits ProductPriceChanged", async function () {
    const before = await fx.marketplace.getProduct(productKey);
    const newPrice = terms.priceWei * 3n;
    await expect(fx.marketplace.connect(fx.seller).setProductPrice(productKey, newPrice))
      .to.emit(fx.marketplace, "ProductPriceChanged")
      .withArgs(productKey, terms.priceWei, newPrice);
    const after = await fx.marketplace.getProduct(productKey);
    expect(after.priceWei).to.equal(newPrice);
    expect(after.creator).to.equal(before.creator);
    expect(after.active).to.equal(before.active);
    expect(after.contentHash).to.equal(before.contentHash);
    expect(after.previewHash).to.equal(before.previewHash);
    expect(after.manifestHash).to.equal(before.manifestHash);
    expect(after.metadataHash).to.equal(before.metadataHash);
    expect(after.sourceOrderKey).to.equal(before.sourceOrderKey);
    expect(after.licenceTemplateHash).to.equal(before.licenceTemplateHash);
  });

  it("keeps an existing licence after a price change", async function () {
    await fx.marketplace.connect(fx.buyer).buyProduct(productKey, terms.priceWei, {
      value: terms.priceWei,
    });
    await fx.marketplace.connect(fx.seller).setProductPrice(productKey, 1n);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer.address)).to.equal(true);
  });

  for (const role of ["buyer", "stranger", "admin"] as const) {
    it(`rejects the ${role} with NotCreator`, async function () {
      await expect(
        fx.marketplace.connect(fx[role]).setProductPrice(productKey, 5n),
      ).to.be.revertedWithCustomError(fx.marketplace, "NotCreator");
    });
  }

  it("rejects an unknown product with ProductNotFound", async function () {
    await expect(
      fx.marketplace.connect(fx.seller).setProductPrice(randomHash(), 5n),
    ).to.be.revertedWithCustomError(fx.marketplace, "ProductNotFound");
  });

  it("rejects a zero price and a price above uint128 with InvalidPrice", async function () {
    for (const price of [0n, MAX_UINT128 + 1n]) {
      await expect(
        fx.marketplace.connect(fx.seller).setProductPrice(productKey, price),
      ).to.be.revertedWithCustomError(fx.marketplace, "InvalidPrice");
    }
    expect((await fx.marketplace.getProduct(productKey)).priceWei).to.equal(terms.priceWei);
  });
});
