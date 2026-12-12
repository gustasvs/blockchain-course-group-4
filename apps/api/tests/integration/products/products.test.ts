import { rmSync } from "node:fs";
import { join } from "node:path";
import { parseEther } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiPath,
  feeOf,
  hashCanonicalText,
  NON_EXCLUSIVE_TEMPLATE,
  ZERO_HASH,
} from "@group4/shared";
import type { OrderDto, Page, ProductDto, PurchaseDto, ReportDto } from "@group4/shared";
import { deploymentFilesDir } from "../../../src/config/paths.ts";
import { expectBalanceMatchesChain, expectError, sha256Hex } from "../../helpers/assertions.ts";
import { fileForm, TestUser } from "../../helpers/client.ts";
import { startTestApp } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import { acceptedOrder, fundedOrder, randomPng, uploadDelivery } from "../../helpers/flows.ts";
import { freshBuyer, freshPair, freshSeller } from "../../helpers/members.ts";
import {
  buyProduct,
  createProductDraft,
  finalizeProduct,
  publishedReadyProduct,
  publishFinalized,
  uploadProductArtifacts,
} from "../../helpers/products.ts";

async function publicProducts(
  app: TestApp,
  query: Record<string, string | number> = {},
): Promise<ProductDto[]> {
  const visitor = TestUser.demo(app, "buyer2");
  const page = await visitor.request<Page<ProductDto>>("GET", apiPath("products"), {
    query: { limit: 100, ...query },
  });
  return page.body.items;
}

function patchProduct(
  creator: TestUser,
  product: ProductDto,
  changes: { title?: string; description?: string; priceWei?: string },
  version: number | null,
) {
  return creator.request<ProductDto>("PATCH", apiPath("product", { id: product.id }), {
    body: {
      title: product.title,
      description: product.description,
      priceWei: product.priceWei,
      ...changes,
    },
    headers: version === null ? {} : { "if-match": String(version) },
  });
}

describe("ready-made products", () => {
  let app: TestApp;

  beforeAll(async () => {
    app = await startTestApp();
  });
  afterAll(async () => {
    await app.stop();
  });

  it("keeps a draft private to its creator until it is published", async () => {
    const seller = await freshSeller(app);
    const draft = await createProductDraft(seller, { title: "Private draft product" });
    expect(draft.status).toBe("DRAFT");
    expect(draft.isCreator).toBe(true);
    const { artifacts } = await uploadProductArtifacts(seller, draft.id);
    const visitor = TestUser.demo(app, "buyer1");
    expectError(await visitor.request("GET", apiPath("product", { id: draft.id })), 404);
    expectError(
      await visitor.request("GET", apiPath("filePreview", { id: artifacts.previewFile?.id ?? "" })),
      404,
    );
    const other = await freshBuyer(app);
    expectError(await patchProduct(other, draft, { title: "Not mine" }, draft.version), 404);
    expect(
      (await publicProducts(app, { q: "Private draft product" })).map((p) => p.id),
    ).not.toContain(draft.id);
  });

  it("publishes a product from its finalized terms and projects it from ProductPublished", async () => {
    const seller = await freshSeller(app);
    const price = parseEther("0.05");
    const { product, artifacts, finalized, bytes } = await publishedReadyProduct(seller, {
      title: "Published pixel fox",
      priceWei: price,
    });
    expect(product.status).toBe("PUBLISHED");
    expect(product.productKey).toBe(finalized.productKey);
    expect(product.priceWei).toBe(price.toString());
    expect(product.active).toBe(true);
    expect(product.contentHash).toBe(sha256Hex(bytes));
    expect(product.checks.map((c) => c.code)).toEqual(["NOT_SCANNED"]);
    expect(product.publishedAt).not.toBeNull();
    expect(finalized.terms.sourceOrderKey).toBe(ZERO_HASH);
    expect(finalized.terms.licenceTemplateHash).toBe(NON_EXCLUSIVE_TEMPLATE.hash);
    expect(artifacts.contentHash).toBe(product.contentHash);

    expect((await publicProducts(app, { q: "Published pixel fox" })).map((p) => p.id)).toContain(
      product.id,
    );
    const visitor = TestUser.demo(app, "buyer1");
    const asVisitor = await visitor.request<ProductDto>(
      "GET",
      apiPath("product", { id: product.id }),
    );
    expect(asVisitor.status).toBe(200);
    expect(asVisitor.body.finalFile).toBeNull();
    expect(asVisitor.body.owned).toBe(false);
    expect(asVisitor.body.sourceOrderId).toBeNull();
    const previewResponse = await visitor.request(
      "GET",
      apiPath("filePreview", { id: product.previewFileId ?? "" }),
    );
    expect(previewResponse.status).toBe(200);
    expect(previewResponse.headers.get("cache-control")).toMatch(/^public/);
    expectError(
      await visitor.request("GET", apiPath("fileDownload", { id: product.finalFile?.id ?? "" })),
      404,
    );
  });

  it("lets a purchaser download after the indexed ProductPurchased, credits the creator, and keeps a visitor at the preview", async () => {
    const seller = await freshSeller(app);
    const price = parseEther("0.08");
    const { product, bytes } = await publishedReadyProduct(seller, {
      title: "Purchasable sunset",
      priceWei: price,
    });
    const purchaser = await freshBuyer(app);
    expectError(
      await purchaser.request("GET", apiPath("fileDownload", { id: product.finalFile?.id ?? "" })),
      404,
    );

    const owned = await buyProduct(purchaser, product);
    expect(owned.owned).toBe(true);
    expect(owned.finalFile?.id).toBe(product.finalFile?.id);
    const got = await purchaser.request<Buffer>(
      "GET",
      apiPath("fileDownload", { id: product.finalFile?.id ?? "" }),
    );
    expect(got.status).toBe(200);
    expect(sha256Hex(got.body)).toBe(sha256Hex(bytes));
    // The download is named after the product, never after the creator's original file.
    expect(got.headers.get("content-disposition")).toContain('filename="purchasable-sunset.png"');

    const purchases = await purchaser.get<{ items: PurchaseDto[] }>("myPurchases");
    const entry = purchases.items.find(
      (item) => item.kind === "PRODUCT" && item.resourceId === product.id,
    );
    expect(entry?.priceWei).toBe(price.toString());
    expect(entry?.downloadAvailable).toBe(true);

    const credit = await expectBalanceMatchesChain(seller);
    expect(credit.creditWei).toBe((price - feeOf(price)).toString());
    // Someone who did not buy still gets only the preview.
    const visitor = TestUser.demo(app, "buyer1");
    expectError(
      await visitor.request("GET", apiPath("fileDownload", { id: product.finalFile?.id ?? "" })),
      404,
    );
  });

  it("freezes a finalized snapshot: publishing uses exactly its hashes even after later draft edits", async () => {
    const seller = await freshSeller(app);
    const draft = await createProductDraft(seller, {
      title: "Snapshot title A",
      description: "Description A",
    });
    const { artifacts } = await uploadProductArtifacts(seller, draft.id);
    const first = await finalizeProduct(seller, draft.id);
    expect(hashCanonicalText(first.metadataCanonical)).toBe(first.terms.metadataHash);
    expect(hashCanonicalText(first.manifestCanonical)).toBe(first.terms.manifestHash);
    expect(first.terms.contentHash).toBe(artifacts.contentHash);

    const current = await seller.get<ProductDto>("product", { id: draft.id });
    const edited = await patchProduct(
      seller,
      current,
      { title: "Snapshot title B", description: "Description B" },
      current.version,
    );
    expect(edited.status).toBe(200);
    const second = await finalizeProduct(seller, draft.id);
    expect(second.terms.metadataHash).not.toBe(first.terms.metadataHash);

    // The creator publishes the first terms; the product shows the first snapshot, not the latest draft.
    const published = await publishFinalized(seller, draft.id, first);
    expect(published.title).toBe("Snapshot title A");
    expect(published.description).toBe("Description A");
    expect(published.metadataAvailable).toBe(true);

    // Published content is immutable through the API.
    expectError(
      await patchProduct(seller, published, { title: "Too late" }, published.version),
      409,
      "STATE_CONFLICT",
    );
    const reupload = await seller.request("POST", apiPath("productArtifacts", { id: draft.id }), {
      form: fileForm({ final: { bytes: await randomPng(), name: "new.png" } }),
    });
    expectError(reupload, 409);
    expectError(
      await seller.request("POST", apiPath("productFinalize", { id: draft.id }), { body: {} }),
      409,
    );
    expectError(
      await seller.request("DELETE", apiPath("product", { id: draft.id })),
      409,
      "NOT_DELETABLE",
    );
  });

  it("guards draft edits with If-Match", async () => {
    const seller = await freshSeller(app);
    const draft = await createProductDraft(seller);
    expectError(
      await patchProduct(seller, draft, { title: "No version" }, null),
      400,
      "PRECONDITION_REQUIRED",
    );
    const ok = await patchProduct(seller, draft, { title: "Fresh edit" }, draft.version);
    expect(ok.status).toBe(200);
    expect(ok.body.version).toBe(draft.version + 1);
    const stale = await patchProduct(seller, draft, { title: "Stale edit" }, draft.version);
    expectError(stale, 409, "VERSION_CONFLICT");
    expect((await seller.get<ProductDto>("product", { id: draft.id })).title).toBe("Fresh edit");
  });

  it("projects the creator's on-chain price change and deactivation, and the purchaser keeps the licence", async () => {
    const seller = await freshSeller(app);
    const { product } = await publishedReadyProduct(seller, {
      title: "Repriced lighthouse",
      priceWei: parseEther("0.02"),
    });
    const purchaser = await freshBuyer(app);
    await buyProduct(purchaser, product);
    const key = product.productKey ?? "";

    await seller.send(seller.contract.setProductPrice(key, parseEther("0.03")));
    expect((await seller.get<ProductDto>("product", { id: product.id })).priceWei).toBe(
      parseEther("0.03").toString(),
    );

    await seller.send(seller.contract.setProductActive(key, false));
    const inactive = await seller.get<ProductDto>("product", { id: product.id });
    expect(inactive.active).toBe(false);
    expect(
      (await publicProducts(app, { q: "Repriced lighthouse" })).map((p) => p.id),
    ).not.toContain(product.id);
    const ownedView = await purchaser.get<ProductDto>("product", { id: product.id });
    expect(ownedView.owned).toBe(true);
    expect(
      (await purchaser.request("GET", apiPath("fileDownload", { id: product.finalFile?.id ?? "" })))
        .status,
    ).toBe(200);

    await seller.send(seller.contract.setProductActive(key, true));
    const listed = await publicProducts(app, { q: "Repriced lighthouse" });
    expect(listed.find((p) => p.id === product.id)?.priceWei).toBe(parseEther("0.03").toString());
  });

  it("refuses products from arbitrator and treasury accounts", async () => {
    for (const key of ["admin", "arbitrator"] as const) {
      const reserved = TestUser.demo(app, key);
      await reserved.login();
      const response = await reserved.request("POST", apiPath("products"), {
        body: {
          sourceType: "READY",
          title: "Reserved product",
          description: "No",
          priceWei: "1000",
        },
      });
      expectError(response, 403, "FORBIDDEN");
    }
  });

  it("leaves a product whose file is missing out of public listings and warns about it", async () => {
    const seller = await freshSeller(app);
    const { product } = await publishedReadyProduct(seller, { title: "Vanishing file product" });
    expect((await publicProducts(app, { q: "Vanishing file product" })).map((p) => p.id)).toContain(
      product.id,
    );
    const row = await app.ctx.db.query("SELECT storage_name FROM files WHERE id = $1", [
      product.finalFile?.id,
    ]);
    rmSync(
      join(
        deploymentFilesDir(app.config, app.ctx.manifest.deploymentId),
        "private",
        String(row.rows[0]?.["storage_name"]),
      ),
    );

    expect(
      (await publicProducts(app, { q: "Vanishing file product" })).map((p) => p.id),
    ).not.toContain(product.id);
    const view = await seller.get<ProductDto>("product", { id: product.id });
    expect(view.fileAvailable).toBe(false);
    expect(view.checks.map((c) => c.code)).toEqual(["FILE_MISSING"]);
  });
});

describe("commission resale and the exclusive-copy rule", () => {
  let app: TestApp;
  let moderator: TestUser;

  beforeAll(async () => {
    app = await startTestApp();
    moderator = TestUser.demo(app, "admin");
    await moderator.login();
  });
  afterAll(async () => {
    await app.stop();
  });

  function commissionDraft(user: TestUser, sourceOrderId: string) {
    return user.request<ProductDto>("POST", apiPath("products"), {
      body: {
        sourceType: "COMMISSION",
        title: "Resold commission",
        description: "From an order",
        priceWei: "1000000",
        sourceOrderId,
      },
    });
  }

  it("refuses a resale draft for an exclusive order, an unsettled order, or someone else's order", async () => {
    const { buyer, seller } = await freshPair(app);
    const exclusive = await acceptedOrder(app, buyer, seller, { mode: "EXCLUSIVE" });
    expectError(await commissionDraft(seller, exclusive.order.id), 422);
    const unsettled = await fundedOrder(app, buyer, seller, { mode: "RESALE_PERMITTED" });
    expectError(await commissionDraft(seller, unsettled.id), 422);
    const eligible = await acceptedOrder(app, buyer, seller, { mode: "RESALE_PERMITTED" });
    // The commissioning buyer cannot resell the work.
    expectError(await commissionDraft(buyer, eligible.order.id), 404);
  });

  it("publishes a settled resale-permitted order once, by its seller, with the delivery's own hashes", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order, upload } = await acceptedOrder(app, buyer, seller, { mode: "RESALE_PERMITTED" });
    const created = await commissionDraft(seller, order.id);
    expect(created.status).toBe(201);
    const draft = created.body;
    expect(draft.sourceType).toBe("COMMISSION");
    expect(draft.finalFile?.id).toBe(upload.finalFile.id);
    // A commissioned draft takes no upload and allows only one draft per order.
    expectError(
      await seller.request("POST", apiPath("productArtifacts", { id: draft.id }), {
        form: fileForm({ final: { bytes: await randomPng(), name: "swap.png" } }),
      }),
      409,
    );
    expectError(await commissionDraft(seller, order.id), 409);

    const finalized = await finalizeProduct(seller, draft.id);
    expect(finalized.sourceOrderKey).toBe(order.orderKey);
    expect(finalized.terms.contentHash).toBe(upload.contentHash);
    expect(finalized.terms.manifestHash).toBe(upload.manifestHash);
    const product = await publishFinalized(seller, draft.id, finalized);
    expect(product.status).toBe("PUBLISHED");
    expect(product.sourceOrderId).toBe(order.id);
    const sourceOrder = await seller.get<OrderDto>("order", { id: order.id });
    expect(sourceOrder.chain?.productPublished).toBe(true);
    expect(sourceOrder.allowedActions).not.toContain("PUBLISH_RESALE");
    // Once published, the order cannot be the source of another product.
    expectError(await commissionDraft(seller, order.id), 409);

    const purchaser = await freshBuyer(app);
    await buyProduct(purchaser, product);
    const got = await purchaser.request<Buffer>(
      "GET",
      apiPath("fileDownload", { id: upload.finalFile.id }),
    );
    expect(got.status).toBe(200);
    expect(sha256Hex(got.body)).toBe(upload.contentHash);
    expect(got.headers.get("content-disposition")).toContain('filename="resold-commission.png"');
    expect(got.headers.get("content-disposition")).not.toContain("final-artwork");
  });

  it("cannot publish a ready-made product that repeats an exclusive delivery: the contract reserves the content", async () => {
    const { buyer, seller } = await freshPair(app);
    const exclusiveBytes = await randomPng();
    const funded = await fundedOrder(app, buyer, seller, { mode: "EXCLUSIVE" });
    expect(funded.licenceMode).toBe("EXCLUSIVE");
    const upload = await uploadDelivery(seller, funded.id, exclusiveBytes);
    await seller.send(
      seller.contract.submitDelivery(funded.orderKey, upload.contentHash, upload.manifestHash),
    );
    await buyer.send(buyer.contract.acceptDelivery(funded.orderKey));

    const draft = await createProductDraft(seller, { title: "Suspicious exclusive copy" });
    await uploadProductArtifacts(seller, draft.id, { final: exclusiveBytes });
    const finalized = await finalizeProduct(seller, draft.id);
    const reserved = seller.contract.interface.getError("IsReserved")?.selector ?? "missing";
    await expect(publishFinalized(seller, draft.id, finalized)).rejects.toMatchObject({
      data: expect.stringContaining(reserved) as unknown,
    });

    // Nothing was published: the product stays off sale and out of discovery.
    await app.sync();
    const after = await seller.get<ProductDto>("product", { id: draft.id });
    expect(after.status).not.toBe("PUBLISHED");
    expect(
      (await publicProducts(app, { q: "Suspicious exclusive copy" })).map((p) => p.id),
    ).not.toContain(draft.id);
    const visitor = TestUser.demo(app, "buyer2");
    expectError(await visitor.request("GET", apiPath("product", { id: draft.id })), 404);
  });

  it("hides a ready-made product that repeats a delivery not yet settled and files a system report", async () => {
    const { buyer, seller } = await freshPair(app);
    const deliveredBytes = await randomPng();
    // Submitted but not accepted: no licence exists yet, and the contract reserves nothing for resale-permitted work.
    const funded = await fundedOrder(app, buyer, seller, { mode: "RESALE_PERMITTED" });
    const upload = await uploadDelivery(seller, funded.id, deliveredBytes);
    await seller.send(
      seller.contract.submitDelivery(funded.orderKey, upload.contentHash, upload.manifestHash),
    );

    const { product } = await publishedReadyProduct(seller, {
      title: "Suspicious unsettled copy",
      final: deliveredBytes,
    });
    // The contract accepted it; the indexer hid it.
    expect(product.status).toBe("PUBLISHED");
    expect(product.hidden).toBe(true);
    expect(
      (await publicProducts(app, { q: "Suspicious unsettled copy" })).map((p) => p.id),
    ).not.toContain(product.id);
    const visitor = TestUser.demo(app, "buyer2");
    expectError(await visitor.request("GET", apiPath("product", { id: product.id })), 404);

    const reports = await moderator.get<Page<ReportDto>>("moderationReports", {}, { limit: 100 });
    const report = reports.items.find((item) => item.targetId === product.id);
    expect(report?.reporterWallet).toBeNull();
    expect(report?.targetType).toBe("PRODUCT");
    expect(report?.category).toBe("COPYRIGHT");
    expect(report?.targetHidden).toBe(true);
    expect(report?.status).toBe("OPEN");
  });

  it("does not flag a ready-made product that repeats the seller's own resale-permitted delivery", async () => {
    const { buyer, seller } = await freshPair(app);
    const { upload } = await acceptedOrder(app, buyer, seller, { mode: "RESALE_PERMITTED" });
    const original = await seller.request<Buffer>(
      "GET",
      apiPath("fileDownload", { id: upload.finalFile.id }),
    );
    const { product } = await publishedReadyProduct(seller, {
      title: "Allowed resale copy",
      final: original.body,
    });
    expect(product.hidden).toBe(false);
  });
});
