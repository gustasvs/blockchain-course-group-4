import { NON_EXCLUSIVE_TEMPLATE, ZERO_HASH, calculateProductKey } from "@group4/shared";
import { randomHash } from "./constants.ts";
import type { Fixture } from "./fixture.ts";
import type { OrderHandle } from "./order-states.ts";

/** ProductTerms with native types, accepted by the contract call. */
export interface ProductTerms {
  productId: string;
  creator: string;
  contentHash: string;
  previewHash: string;
  manifestHash: string;
  metadataHash: string;
  sourceOrderKey: string;
  priceWei: bigint;
  licenceTemplateHash: string;
}

export const DEFAULT_PRODUCT_PRICE = 10n ** 17n;

/** Valid ready-made product terms for a creator address. */
export function buildProductTerms(
  creator: string,
  overrides: Partial<ProductTerms> = {},
): ProductTerms {
  return {
    productId: randomHash(),
    creator,
    contentHash: randomHash(),
    previewHash: randomHash(),
    manifestHash: randomHash(),
    metadataHash: randomHash(),
    sourceOrderKey: ZERO_HASH,
    priceWei: DEFAULT_PRODUCT_PRICE,
    licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash,
    ...overrides,
  };
}

/** Product terms that carry a settled order's delivery, for publishCommissionedResellableProduct. */
export function commissionProductTerms(
  order: OrderHandle,
  overrides: Partial<ProductTerms> = {},
): ProductTerms {
  return buildProductTerms(order.terms.seller, {
    contentHash: order.contentHash,
    manifestHash: order.manifestHash,
    sourceOrderKey: order.orderKey,
    ...overrides,
  });
}

export function productKeyOf(fx: Fixture, terms: ProductTerms): string {
  return calculateProductKey(terms.creator, terms.productId);
}

/** The seller publishes a ready-made product and returns its terms and key. */
export async function publishedProduct(
  fx: Fixture,
  overrides: Partial<ProductTerms> = {},
): Promise<{ terms: ProductTerms; productKey: string }> {
  const terms = buildProductTerms(fx.seller.address, overrides);
  await fx.marketplace.connect(fx.seller).publishReadyProduct(terms);
  return { terms, productKey: productKeyOf(fx, terms) };
}
