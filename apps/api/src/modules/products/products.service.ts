import { randomBytes, randomUUID } from "node:crypto";
import {
  buildArtifactManifest,
  buildProductMetadata,
  CHECK_MESSAGES,
  calculateProductKey,
  NON_EXCLUSIVE_TEMPLATE,
  sha256ToBytes32,
  ZERO_HASH,
} from "@group4/shared";
import type {
  CheckResultDto,
  CreateProductRequest,
  FinalizeProductDto,
  Page,
  PatchProductRequest,
  ProductArtifactsDto,
  ProductDto,
  ProductSearch,
  ProductTermsJson,
} from "@group4/shared";
import type { AppContext } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { deleteRecord } from "../../db/soft-delete.ts";
import type { DeleteOutcome } from "../../db/soft-delete.ts";
import { errors } from "../../http/errors.ts";
import type { AuthContext } from "../../http/middleware/request-context.ts";
import { decodeCursor, toPage } from "../../http/pagination.ts";
import type { PreparedUpload } from "../../storage/artifact-intake.ts";
import {
  confirmedDeliveryOf,
  deliveryFileCount,
  findArtifactManifest,
  insertArtifactManifest,
} from "../deliveries/deliveries.service.ts";
import {
  bytesPresent,
  countUpload,
  fileRows,
  persistPreparedFiles,
  toFileRef,
} from "../files/files.service.ts";
import { findOrderById } from "../orders/orders.service.ts";
import { displayNames, isReservedWallet } from "../profiles/profiles.service.ts";
import * as repo from "./products.repository.ts";
import type { ProductRow } from "./products.repository.ts";
import { toProductDto } from "./products.serializer.ts";

const FILE_MISSING: CheckResultDto = { code: "FILE_MISSING", message: CHECK_MESSAGES.FILE_MISSING };

async function ownProduct(ctx: AppContext, db: Db, auth: AuthContext, id: string): Promise<ProductRow> {
  const row = await repo.findProduct(db, ctx.manifest.deploymentId, id);
  // drafts are private: 404
  if (row === null || (row.creator_wallet !== auth.wallet && row.status === "DRAFT")) throw errors.notFound();
  if (row.creator_wallet !== auth.wallet) throw errors.forbidden("Only the creator can change this product");
  return row;
}

function requireDraft(row: ProductRow): void {
  if (row.status !== "DRAFT") {
    throw errors.conflict(
      "Published content is immutable; change the price or availability on-chain",
      "STATE_CONFLICT"
    );
  }
}

// for a nicer error; contract enforces it
async function eligibleSourceOrder(ctx: AppContext, db: Db, auth: AuthContext, orderId: string) {
  const order = await findOrderById(ctx, db, orderId);
  if (order === null || order.seller_wallet !== auth.wallet) throw errors.notFound("No such order of yours");
  if (order.licence_mode !== "RESALE_PERMITTED") {
    throw errors.unprocessable("An exclusive commission cannot be listed for resale");
  }
  if (order.chain_state !== "SETTLED" || !order.licence_granted) {
    throw errors.unprocessable("Resale needs an order that settled with a licence granted");
  }
  if (order.product_published) throw errors.conflict("This order was already published as a product");
  return order;
}

export async function createProduct(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  input: CreateProductRequest
): Promise<{ id: string }> {
  ctx.sync.assertServing();
  if (isReservedWallet(ctx, auth.wallet)) {
    throw errors.forbidden("Arbitrator and treasury accounts cannot publish products");
  }
  let finalFileId: string | null = null;
  let previewFileId: string | null = null;
  if (input.sourceType === "COMMISSION" && input.sourceOrderId !== undefined) {
    ctx.sync.assertSynced();
    const order = await eligibleSourceOrder(ctx, tx, auth, input.sourceOrderId);
    if (await repo.draftExistsForOrder(tx, ctx.manifest.deploymentId, order.id)) {
      throw errors.conflict("You already have a product draft for this order");
    }
    const delivery = await confirmedDeliveryOf(tx, order.id);
    if (delivery === null) {
      throw errors.conflict(
        "The delivered file of this order is not stored here, so it cannot be offered for resale"
      );
    }
    if ((await deliveryFileCount(tx, delivery)) > 1) {
      throw errors.conflict(
        "This delivery has several files; only single-file deliveries can be offered for resale for now"
      );
    }
    // reuses the delivery's files
    finalFileId = delivery.final_file_id;
    previewFileId = delivery.preview_file_id;
  }
  const id = randomUUID();
  const chainProductId = `0x${randomBytes(32).toString("hex")}`;
  await repo.insertDraft(tx, {
    id,
    deploymentId: ctx.manifest.deploymentId,
    creator: auth.wallet,
    sourceType: input.sourceType,
    sourceOrderId: input.sourceOrderId ?? null,
    title: input.title,
    description: input.description,
    priceWei: input.priceWei,
    finalFileId,
    previewFileId,
    chainProductId,
    productKey: calculateProductKey(auth.wallet, chainProductId),
  });
  return { id };
}

export async function patchProduct(
  ctx: AppContext,
  auth: AuthContext,
  id: string,
  expectedVersion: number,
  input: PatchProductRequest
) {
  const row = await ownProduct(ctx, ctx.db, auth, id);
  requireDraft(row);
  if (!(await repo.updateDraft(ctx.db, id, expectedVersion, input))) {
    throw errors.conflict(
      "This draft changed since you opened it; reload and try again",
      "VERSION_CONFLICT",
      {
        currentVersion: row.version,
      }
    );
  }
  return getProduct(ctx, auth, id);
}

export async function requireArtifactUploadAllowed(
  ctx: AppContext,
  auth: AuthContext,
  id: string
): Promise<ProductRow> {
  const row = await ownProduct(ctx, ctx.db, auth, id);
  requireDraft(row);
  if (row.source_type !== "READY") {
    throw errors.conflict("A commissioned product reuses its source delivery; it takes no upload");
  }
  return row;
}

export async function recordArtifacts(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  product: ProductRow,
  upload: PreparedUpload
): Promise<ProductArtifactsDto> {
  const final = upload.final;
  if (final === null) throw errors.badRequest("The upload has no final file");
  await countUpload(ctx, tx, auth.wallet);
  await persistPreparedFiles(ctx, tx, auth.wallet, [final, upload.preview]);
  await repo.setDraftArtifacts(tx, product.id, final.id, upload.preview?.id ?? null);
  const files = await fileRows(ctx, tx, [final.id, upload.preview?.id ?? null]);
  const finalRow = files.get(final.id);
  const previewRow = upload.preview === null ? undefined : files.get(upload.preview.id);
  if (finalRow === undefined) throw new Error("File missing after insert");
  return {
    contentHash: sha256ToBytes32(final.sha256),
    finalFile: toFileRef(finalRow),
    previewFile: previewRow === undefined ? null : toFileRef(previewRow),
    checks: final.checks,
    version: product.version + 1,
  };
}

// each finalize stores a new snapshot
export async function finalizeProduct(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  id: string
): Promise<FinalizeProductDto> {
  ctx.sync.assertServing();
  const row = await ownProduct(ctx, tx, auth, id);
  requireDraft(row);
  if (row.final_file_id === null) throw errors.conflict("Upload the product file before finalizing");
  const files = await fileRows(ctx, tx, [row.final_file_id, row.preview_file_id]);
  const final = files.get(row.final_file_id);
  const preview = row.preview_file_id === null ? undefined : files.get(row.preview_file_id);
  if (final === undefined || final.ciphertext_sha256 === null)
    throw errors.conflict("The product file is no longer available");

  let sourceOrderKey: string | null = null;
  let manifestHash: string;
  let manifestId: string;
  let manifestCanonical: string;
  let contentHash = sha256ToBytes32(final.plaintext_sha256);

  if (row.source_type === "COMMISSION" && row.source_order_id !== null) {
    const order = await eligibleSourceOrder(ctx, tx, auth, row.source_order_id);
    const delivery = await confirmedDeliveryOf(tx, order.id);
    const manifest = delivery === null ? null : await findArtifactManifest(tx, delivery.manifest_id);
    if (
      delivery === null ||
      manifest === null ||
      order.content_hash === null ||
      order.manifest_hash === null
    ) {
      throw errors.conflict("The delivered file of this order is not stored here");
    }
    // contract checks these against the source order
    sourceOrderKey = order.order_key;
    contentHash = order.content_hash;
    manifestHash = order.manifest_hash;
    manifestId = manifest.id;
    manifestCanonical = manifest.canonical;
  } else {
    const manifest = buildArtifactManifest({
      resourceKey: row.product_key,
      creator: auth.wallet,
      final: {
        fileId: final.id,
        mime: final.mime,
        sizeBytes: final.size_bytes,
        sha256: final.plaintext_sha256,
        ciphertextSha256: final.ciphertext_sha256,
      },
      preview: preview === undefined ? null : { fileId: preview.id, sha256: preview.plaintext_sha256 },
    });
    manifestHash = manifest.hash;
    manifestCanonical = manifest.canonical;
    const existing = await repo.manifestIdByHash(tx, ctx.manifest.deploymentId, manifest.hash);
    manifestId = existing ?? randomUUID();
    if (existing === null) {
      await insertArtifactManifest(tx, {
        id: manifestId,
        deploymentId: ctx.manifest.deploymentId,
        manifestHash: manifest.hash,
        canonical: manifest.canonical,
        finalFileId: final.id,
        previewFileId: preview?.id ?? null,
        resourceKey: row.product_key,
        creator: auth.wallet,
      });
    }
  }

  const metadata = buildProductMetadata({
    title: row.title,
    description: row.description,
    sourceOrderKey: sourceOrderKey ?? ZERO_HASH,
    licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash,
  });
  const terms: ProductTermsJson = {
    productId: row.chain_product_id,
    creator: auth.wallet,
    contentHash,
    previewHash: preview === undefined ? ZERO_HASH : sha256ToBytes32(preview.plaintext_sha256),
    manifestHash,
    metadataHash: metadata.hash,
    sourceOrderKey: sourceOrderKey ?? ZERO_HASH,
    priceWei: row.price_wei,
    licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash,
  };
  await repo.insertSnapshot(tx, {
    id: randomUUID(),
    deploymentId: ctx.manifest.deploymentId,
    productId: row.id,
    title: row.title,
    description: row.description,
    metadataCanonical: metadata.canonical,
    metadataHash: metadata.hash,
    manifestId,
    manifestHash,
    finalFileId: final.id,
    previewFileId: preview?.id ?? null,
    terms,
  });
  return {
    productKey: row.product_key,
    terms,
    sourceOrderKey,
    metadataCanonical: metadata.canonical,
    manifestCanonical,
  };
}

async function toDtos(
  ctx: AppContext,
  rows: ProductRow[],
  viewer: string | null
): Promise<Map<string, ProductDto>> {
  const nameOf = await displayNames(
    ctx,
    rows.map((row) => row.creator_wallet)
  );
  const files = await fileRows(
    ctx,
    ctx.db,
    rows.map((row) => row.final_file_id)
  );
  const result = new Map<string, ProductDto>();
  for (const row of rows) {
    const final = row.final_file_id === null ? undefined : files.get(row.final_file_id);
    const fileAvailable = final !== undefined && bytesPresent(ctx, final);
    const owned =
      viewer !== null && (await repo.hasLicence(ctx.db, ctx.manifest.deploymentId, row.product_key, viewer));
    const checks = row.status === "PUBLISHED" && !fileAvailable ? [FILE_MISSING] : (final?.checks ?? []);
    result.set(
      row.id,
      toProductDto({
        row,
        creatorName: nameOf(row.creator_wallet),
        viewer,
        owned,
        finalFile: final === undefined ? null : toFileRef(final),
        fileAvailable,
        checks,
        indexedBlock: ctx.sync.indexedBlock,
      })
    );
  }
  return result;
}

export async function getProduct(ctx: AppContext, auth: AuthContext | null, id: string): Promise<ProductDto> {
  const row = await repo.findProduct(ctx.db, ctx.manifest.deploymentId, id);
  if (row === null) throw errors.notFound();
  const viewer = auth?.wallet ?? null;
  const dto = (await toDtos(ctx, [row], viewer)).get(row.id);
  if (dto === undefined) throw errors.notFound();
  // licence holders keep hidden ones
  const visible = dto.isCreator || (row.status === "PUBLISHED" && (!row.hidden || dto.owned));
  if (!visible) throw errors.notFound();
  return dto;
}

export async function searchProducts(
  ctx: AppContext,
  auth: AuthContext | null,
  query: ProductSearch
): Promise<Page<ProductDto>> {
  const rows = await repo.searchPublic(
    ctx.db,
    ctx.manifest.deploymentId,
    query,
    decodeCursor(query.cursor),
    query.limit
  );
  const dtos = await toDtos(ctx, rows, auth?.wallet ?? null);
  const page = toPage(rows, query.limit, ctx.sync.indexedBlock, (row) => dtos.get(row.id) ?? null);
  // checked against disk, not only the record
  return {
    ...page,
    items: page.items.filter((item): item is ProductDto => item !== null && item.fileAvailable),
  };
}

export async function listOwnProducts(ctx: AppContext, auth: AuthContext): Promise<ProductDto[]> {
  const rows = await repo.listOwn(ctx.db, ctx.manifest.deploymentId, auth.wallet);
  const dtos = await toDtos(ctx, rows, auth.wallet);
  return rows.map((row) => dtos.get(row.id)).filter((dto): dto is ProductDto => dto !== undefined);
}

export async function deleteDraft(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  id: string
): Promise<DeleteOutcome> {
  const row = await ownProduct(ctx, tx, auth, id);
  if (row.status !== "DRAFT") {
    throw errors.conflict(
      "A published product cannot be deleted; deactivate it on-chain instead",
      "NOT_DELETABLE"
    );
  }
  // commission files belong to the delivery
  const fileIds =
    row.source_type === "READY"
      ? [row.final_file_id, row.preview_file_id].filter((v): v is string => v !== null)
      : [];
  return deleteRecord(tx, ctx.config.useSoftDelete, "products", row.id, fileIds);
}

export async function setProductHidden(
  ctx: AppContext,
  db: Db,
  id: string,
  hidden: boolean
): Promise<string> {
  const row = await repo.findProduct(db, ctx.manifest.deploymentId, id);
  if (row === null) throw errors.notFound("No such product");
  await repo.setHidden(db, ctx.manifest.deploymentId, id, hidden);
  return row.title;
}

export async function productTitles(
  ctx: AppContext,
  ids: string[]
): Promise<Map<string, { title: string; hidden: boolean }>> {
  const result = new Map<string, { title: string; hidden: boolean }>();
  for (const id of new Set(ids)) {
    const row = await repo.findProduct(ctx.db, ctx.manifest.deploymentId, id);
    if (row !== null) result.set(id, { title: row.title, hidden: row.hidden });
  }
  return result;
}

export async function reportableProduct(ctx: AppContext, id: string): Promise<boolean> {
  const row = await repo.findProduct(ctx.db, ctx.manifest.deploymentId, id);
  return row !== null && row.status === "PUBLISHED" && !row.hidden;
}

export function findProductByKey(ctx: AppContext, db: Db, productKey: string): Promise<ProductRow | null> {
  return repo.findProductByKey(db, ctx.manifest.deploymentId, productKey);
}
