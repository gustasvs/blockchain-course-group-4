import { z } from "zod";
import { PRODUCT_SOURCE_TYPES, TEXT_LIMITS } from "../constants-and-enums.ts";
import type { ProductSourceType, ProductStatus } from "../enums/index.ts";
import type { ProductTermsJson } from "../typed-data/order-terms.ts";
import type { CheckResultDto, FileRefDto } from "./files.ts";
import {
  addressSchema,
  boundedText,
  paginationQuerySchema,
  positiveWeiSchema,
  uuidSchema,
} from "./primitives.ts";

export const createProductSchema = z
  .object({
    sourceType: z.enum(PRODUCT_SOURCE_TYPES),
    title: boundedText(3, TEXT_LIMITS.productTitle),
    description: boundedText(1, TEXT_LIMITS.productDescription),
    priceWei: positiveWeiSchema,
    sourceOrderId: uuidSchema.optional(),
  })
  .refine(
    (value) => (value.sourceType === "COMMISSION") === (value.sourceOrderId !== undefined),
    "A commission product names its source order; a ready-made product has none"
  );
export type CreateProductRequest = z.infer<typeof createProductSchema>;

export const patchProductSchema = z.object({
  title: boundedText(3, TEXT_LIMITS.productTitle),
  description: boundedText(1, TEXT_LIMITS.productDescription),
  priceWei: positiveWeiSchema,
});
export type PatchProductRequest = z.infer<typeof patchProductSchema>;

export const productSearchSchema = paginationQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  creator: addressSchema.optional(),
  sourceType: z.enum(PRODUCT_SOURCE_TYPES).optional(),
});
export type ProductSearch = z.infer<typeof productSearchSchema>;

export interface ProductDto {
  id: string;
  productKey: string | null;
  creatorWallet: string;
  creatorName: string;
  sourceType: ProductSourceType;
  title: string;
  description: string;
  status: ProductStatus;
  // on-chain once published, else draft
  priceWei: string;
  active: boolean;
  hidden: boolean;
  version: number;
  previewFileId: string | null;
  contentHash: string | null;
  licenceTemplateHash: string;
  checks: CheckResultDto[];
  fileAvailable: boolean;
  metadataAvailable: boolean;
  isCreator: boolean;
  // confirmed licence
  owned: boolean;
  // creator or licence holder only
  finalFile: FileRefDto | null;
  // creator only
  sourceOrderId: string | null;
  publishedAt: number | null;
  indexedBlock: number;
}

export interface ProductArtifactsDto {
  contentHash: string;
  finalFile: FileRefDto;
  previewFile: FileRefDto | null;
  checks: CheckResultDto[];
  version: number;
}

export interface FinalizeProductDto {
  productKey: string;
  terms: ProductTermsJson;
  // first arg of publishCommissionedResellableProduct
  sourceOrderKey: string | null;
  metadataCanonical: string;
  manifestCanonical: string;
}

export interface PurchaseDto {
  kind: "PRODUCT" | "COMMISSION";
  // null if metadata unavailable
  resourceId: string | null;
  resourceKey: string;
  title: string;
  priceWei: string | null;
  grantedAt: number;
  txHash: string;
  finalFile: FileRefDto | null;
  downloadAvailable: boolean;
}

export interface BalanceDto {
  wallet: string;
  // null if node unreachable
  creditWei: string | null;
  creditedTotalWei: string;
  withdrawnTotalWei: string;
  indexedBlock: number;
}
