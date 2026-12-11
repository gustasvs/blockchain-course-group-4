import { calculateProductKey, hashCanonicalText, NON_EXCLUSIVE_TEMPLATE } from "@group4/shared";
import type { FinalizeProductDto, ProductDto, ProductSourceType } from "@group4/shared";

export type ProductState = "DRAFT" | "HIDDEN" | "ACTIVE" | "INACTIVE";

// hidden wins, shoppers cannot see it
export function productState(product: ProductDto): ProductState {
  if (product.status === "DRAFT") return "DRAFT";
  if (product.hidden) return "HIDDEN";
  return product.active ? "ACTIVE" : "INACTIVE";
}

export const SOURCE_LABELS: Record<ProductSourceType, string> = {
  READY: "Ready-made work",
  COMMISSION: "Commissioned work, resold by its creator",
};

// ignores case and 0x prefix
export function sameHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const clean = (value: string) => value.toLowerCase().replace(/^0x/, "");
  return clean(a) === clean(b);
}

// empty list means terms check out
export function checkFinalizedTerms(
  finalized: FinalizeProductDto,
  deploymentId: string,
  creator: string
): string[] {
  const { terms } = finalized;
  const problems: string[] = [];
  if (hashCanonicalText(finalized.metadataCanonical) !== terms.metadataHash)
    problems.push("The metadata hash does not match the stored metadata.");
  if (hashCanonicalText(finalized.manifestCanonical) !== terms.manifestHash)
    problems.push("The manifest hash does not match the stored manifest.");
  if (calculateProductKey(terms.creator, terms.productId) !== finalized.productKey)
    problems.push("The product key does not match the terms.");
  if (terms.creator.toLowerCase() !== creator.toLowerCase())
    problems.push("The terms name another creator than your account.");
  if (terms.licenceTemplateHash !== NON_EXCLUSIVE_TEMPLATE.hash)
    problems.push("The licence template is not the non-exclusive template.");
  return problems;
}
