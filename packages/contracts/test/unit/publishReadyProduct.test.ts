import { expect } from "chai";
import { EXCLUSIVE_TEMPLATE, ZERO_HASH } from "@group4/shared";
import { ethers } from "../helpers/connection.ts";
import { randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { acceptedOrder } from "../helpers/order-states.ts";
import { buildProductTerms, productKeyOf, type ProductTerms } from "../helpers/product-terms.ts";

const MAX_UINT128 = (1n << 128n) - 1n;

describe("publishReadyProduct", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  function publishAs(role: "seller" | "buyer" | "stranger", terms: ProductTerms) {
    return fx.marketplace.connect(fx[role]).publishReadyProduct(terms);
  }

  it("stores an active product and emits ProductPublished", async function () {
    const terms = buildProductTerms(fx.seller.address);
    const productKey = productKeyOf(fx, terms);
    await expect(publishAs("seller", terms))
      .to.emit(fx.marketplace, "ProductPublished")
      .withArgs(
        productKey,
        terms.productId,
        terms.creator,
        ZERO_HASH,
        terms.contentHash,
        terms.previewHash,
        terms.manifestHash,
        terms.metadataHash,
        terms.licenceTemplateHash,
        terms.priceWei,
      );
    const product = await fx.marketplace.getProduct(productKey);
    expect(product.creator).to.equal(fx.seller.address);
    expect(product.active).to.equal(true);
    expect(product.priceWei).to.equal(terms.priceWei);
    expect(product.contentHash).to.equal(terms.contentHash);
    // previewHash is kept only in the ProductPublished event, not in storage
    expect(product.previewHash).to.equal(ZERO_HASH);
    expect(product.manifestHash).to.equal(terms.manifestHash);
    expect(product.metadataHash).to.equal(terms.metadataHash);
    expect(product.sourceOrderKey).to.equal(ZERO_HASH);
    expect(product.licenceTemplateHash).to.equal(terms.licenceTemplateHash);
    expect(await fx.marketplace.totalCredits()).to.equal(0n);
  });

  it("rejects terms naming another creator with NotCreator", async function () {
    await expect(
      publishAs("stranger", buildProductTerms(fx.seller.address)),
    ).to.be.revertedWithCustomError(fx.marketplace, "NotCreator");
  });

  it("rejects a nonzero source order with SourceOrderNotAllowed", async function () {
    const order = await acceptedOrder(fx);
    for (const sourceOrderKey of [order.orderKey, randomHash()]) {
      await expect(
        publishAs("seller", buildProductTerms(fx.seller.address, { sourceOrderKey })),
      ).to.be.revertedWithCustomError(fx.marketplace, "SourceOrderNotAllowed");
    }
  });

  for (const role of ["admin", "arbitrator2"] as const) {
    it(`rejects the reserved ${role} with ReservedAccount`, async function () {
      const signer = fx[role];
      await expect(
        fx.marketplace.connect(signer).publishReadyProduct(buildProductTerms(signer.address)),
      ).to.be.revertedWithCustomError(fx.marketplace, "ReservedAccount");
    });
  }

  const invalid: Array<[string, Partial<ProductTerms>, string]> = [
    ["a zero product id", { productId: ZERO_HASH }, "IsEmptyHash"],
    ["a zero content hash", { contentHash: ZERO_HASH }, "IsEmptyHash"],
    ["a zero manifest hash", { manifestHash: ZERO_HASH }, "IsEmptyHash"],
    ["a zero metadata hash", { metadataHash: ZERO_HASH }, "IsEmptyHash"],
    [
      "the exclusive template",
      { licenceTemplateHash: EXCLUSIVE_TEMPLATE.hash },
      "LicenceTemplateMismatch",
    ],
    ["an unknown template", { licenceTemplateHash: randomHash() }, "LicenceTemplateMismatch"],
    ["a zero price", { priceWei: 0n }, "InvalidPrice"],
    ["a price above uint128", { priceWei: MAX_UINT128 + 1n }, "InvalidPrice"],
  ];
  for (const [name, overrides, error] of invalid) {
    it(`rejects ${name} with ${error}`, async function () {
      await expect(
        publishAs("seller", buildProductTerms(fx.seller.address, overrides)),
      ).to.be.revertedWithCustomError(fx.marketplace, error);
    });
  }

  it("accepts the maximum uint128 price", async function () {
    await expect(
      publishAs("seller", buildProductTerms(fx.seller.address, { priceWei: MAX_UINT128 })),
    ).not.to.revert(ethers);
  });

  it("rejects a reused product id for the same creator, allows it for another", async function () {
    const terms = buildProductTerms(fx.seller.address);
    await publishAs("seller", terms);
    await expect(
      publishAs("seller", { ...terms, contentHash: randomHash() }),
    ).to.be.revertedWithCustomError(fx.marketplace, "ProductAlreadyExists");
    await expect(
      publishAs("buyer", buildProductTerms(fx.buyer.address, { productId: terms.productId })),
    ).not.to.revert(ethers);
  });

  it("rejects the content hash of an exclusive delivery with IsReserved", async function () {
    // ProductRegistry reserves the file hash of an exclusive delivery on-chain.
    const exclusive = await acceptedOrder(fx);
    const terms = buildProductTerms(fx.seller.address, {
      contentHash: exclusive.contentHash,
      manifestHash: exclusive.manifestHash,
    });
    await expect(publishAs("seller", terms))
      .to.be.revertedWithCustomError(fx.marketplace, "IsReserved")
      .withArgs(exclusive.orderKey);
  });
});
