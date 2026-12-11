import { randomBytes } from "node:crypto";
import { parseEther } from "ethers";
import type {
  FinalizeProductDto,
  ProductArtifactsDto,
  ProductDto,
  ProductSourceType,
} from "@group4/shared";
import { fileForm } from "./client.ts";
import type { TestUser } from "./client.ts";
import { randomPng } from "./flows.ts";

export interface ProductDraftOptions {
  sourceType?: ProductSourceType;
  title?: string;
  description?: string;
  priceWei?: bigint;
  sourceOrderId?: string;
}

/** POST /products: an unpublished draft. */
export async function createProductDraft(
  creator: TestUser,
  options: ProductDraftOptions = {},
): Promise<ProductDto> {
  const sourceType =
    options.sourceType ?? (options.sourceOrderId === undefined ? "READY" : "COMMISSION");
  return creator.call<ProductDto>(
    "POST",
    "products",
    {},
    {
      expect: 201,
      body: {
        sourceType,
        title: options.title ?? `Test product ${randomBytes(3).toString("hex")}`,
        description: options.description ?? "A product created by the integration tests.",
        priceWei: (options.priceWei ?? parseEther("0.1")).toString(),
        ...(options.sourceOrderId === undefined ? {} : { sourceOrderId: options.sourceOrderId }),
      },
    },
  );
}

export interface ArtifactOptions {
  final?: Uint8Array;
  finalName?: string;
  withPreview?: boolean;
}

/** POST /products/:id/artifacts for a ready-made draft. */
export async function uploadProductArtifacts(
  creator: TestUser,
  productId: string,
  options: ArtifactOptions = {},
) {
  const bytes = options.final ?? (await randomPng());
  const parts: Parameters<typeof fileForm>[0] = {
    final: { bytes, name: options.finalName ?? "artwork.png", type: "image/png" },
  };
  if (options.withPreview ?? true)
    parts["preview"] = { bytes: await randomPng(), name: "preview.png", type: "image/png" };
  const artifacts = await creator.call<ProductArtifactsDto>(
    "POST",
    "productArtifacts",
    { id: productId },
    {
      form: fileForm(parts),
      expect: 201,
    },
  );
  return { artifacts, bytes };
}

export function finalizeProduct(creator: TestUser, productId: string): Promise<FinalizeProductDto> {
  return creator.call<FinalizeProductDto>(
    "POST",
    "productFinalize",
    { id: productId },
    { body: {}, expect: 200 },
  );
}

/** Send the publish call with the finalized terms, as the creator's wallet would. */
export async function publishFinalized(
  creator: TestUser,
  productId: string,
  finalized: FinalizeProductDto,
): Promise<ProductDto> {
  if (finalized.sourceOrderKey === null)
    await creator.send(creator.contract.publishReadyProduct(finalized.terms));
  else
    await creator.send(
      creator.contract.publishCommissionedResellableProduct(finalized.sourceOrderKey, finalized.terms),
    );
  return creator.get<ProductDto>("product", { id: productId });
}

/** Draft, artifacts, finalize, publish: a ready-made product on sale. */
export async function publishedReadyProduct(
  creator: TestUser,
  options: ProductDraftOptions & ArtifactOptions = {},
) {
  const draft = await createProductDraft(creator, { ...options, sourceType: "READY" });
  const { artifacts, bytes } = await uploadProductArtifacts(creator, draft.id, options);
  const finalized = await finalizeProduct(creator, draft.id);
  const product = await publishFinalized(creator, draft.id, finalized);
  return { product, artifacts, finalized, bytes };
}

/** buyProduct at the product's live price, then the purchaser's view of it. */
export async function buyProduct(purchaser: TestUser, product: ProductDto): Promise<ProductDto> {
  if (product.productKey === null) throw new Error("The product is not published");
  const price = BigInt(product.priceWei);
  await purchaser.send(purchaser.contract.buyProduct(product.productKey, price, { value: price }));
  return purchaser.get<ProductDto>("product", { id: product.id });
}
