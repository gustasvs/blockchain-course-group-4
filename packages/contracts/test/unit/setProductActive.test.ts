import { expect } from "chai";
import { ethers } from "../helpers/connection.ts";
import { randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { publishedProduct, type ProductTerms } from "../helpers/product-terms.ts";

describe("setProductActive", function () {
  let fx: Fixture;
  let terms: ProductTerms;
  let productKey: string;

  beforeEach(async function () {
    fx = await loadMarketplace();
    ({ terms, productKey } = await publishedProduct(fx));
  });

  function buyAs(role: "buyer" | "buyer2") {
    return fx.marketplace
      .connect(fx[role])
      .buyProduct(productKey, terms.priceWei, { value: terms.priceWei });
  }

  it("deactivation blocks new sales and keeps existing licences", async function () {
    await buyAs("buyer");
    await expect(fx.marketplace.connect(fx.seller).setProductActive(productKey, false))
      .to.emit(fx.marketplace, "ProductActiveChanged")
      .withArgs(productKey, false);
    expect((await fx.marketplace.getProduct(productKey)).active).to.equal(false);
    await expect(buyAs("buyer2")).to.be.revertedWithCustomError(fx.marketplace, "ProductInactive");
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer.address)).to.equal(true);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer2.address)).to.equal(false);
  });

  it("reactivation allows sales again", async function () {
    await fx.marketplace.connect(fx.seller).setProductActive(productKey, false);
    await expect(fx.marketplace.connect(fx.seller).setProductActive(productKey, true))
      .to.emit(fx.marketplace, "ProductActiveChanged")
      .withArgs(productKey, true);
    await expect(buyAs("buyer2")).not.to.revert(ethers);
    expect(await fx.marketplace.walletHasLicenceForProduct(productKey, fx.buyer2.address)).to.equal(true);
  });

  it("leaves price, files, and provenance unchanged", async function () {
    const before = await fx.marketplace.getProduct(productKey);
    await fx.marketplace.connect(fx.seller).setProductActive(productKey, false);
    const after = await fx.marketplace.getProduct(productKey);
    const fixedFields = (p: typeof before) => [
      p.creator,
      p.priceWei,
      p.contentHash,
      p.previewHash,
      p.manifestHash,
      p.metadataHash,
      p.sourceOrderKey,
      p.licenceTemplateHash,
    ];
    expect(after.active).to.equal(false);
    expect(fixedFields(after)).to.deep.equal(fixedFields(before));
  });

  for (const role of ["buyer", "stranger", "admin"] as const) {
    it(`rejects the ${role} with NotCreator`, async function () {
      await expect(
        fx.marketplace.connect(fx[role]).setProductActive(productKey, false),
      ).to.be.revertedWithCustomError(fx.marketplace, "NotCreator");
    });
  }

  it("rejects an unknown product with ProductNotFound", async function () {
    await expect(
      fx.marketplace.connect(fx.seller).setProductActive(randomHash(), false),
    ).to.be.revertedWithCustomError(fx.marketplace, "ProductNotFound");
  });
});
