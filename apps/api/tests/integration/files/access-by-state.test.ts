import { parseEther } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiPath } from "@group4/shared";
import type { DeliveryDto, DisputeDto, FileRefDto, OrderDto } from "@group4/shared";
import { expectError, sha256Hex } from "../../helpers/assertions.ts";
import { TestUser } from "../../helpers/client.ts";
import { startTestApp } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import {
  ADMIN_ARBITRATOR,
  deliveredOrder,
  disputedOrder,
  HOUR,
  INDEPENDENT_ARBITRATOR,
  openDispute,
  randomPng,
  resolveDispute,
  uploadDelivery,
  fundedOrder,
} from "../../helpers/flows.ts";
import { freshPair } from "../../helpers/members.ts";

interface Files {
  finalId: string;
  previewId: string;
}

async function filesOf(user: TestUser, orderId: string): Promise<Files> {
  const delivery = await user.get<DeliveryDto>("orderDelivery", { id: orderId });
  const finalId = delivery.confirmed?.finalFile.id;
  const previewId = delivery.confirmed?.previewFile?.id;
  if (finalId === undefined || previewId === undefined)
    throw new Error("The order has no confirmed delivery");
  return { finalId, previewId };
}

const download = (user: TestUser, id: string) =>
  user.request<Buffer>("GET", apiPath("fileDownload", { id }));
const preview = (user: TestUser, id: string) =>
  user.request<Buffer>("GET", apiPath("filePreview", { id }));

describe("file access by order state", () => {
  let app: TestApp;
  let arbitrator: TestUser;
  let otherArbitrator: TestUser;

  beforeAll(async () => {
    app = await startTestApp();
    arbitrator = TestUser.demo(app, "arbitrator");
    otherArbitrator = TestUser.demo(app, "admin");
    await arbitrator.login();
    await otherArbitrator.login();
  });
  afterAll(async () => {
    await app.stop();
  });

  it("gives the buyer only the preview before settlement and the exact final bytes after acceptance", async () => {
    const { buyer, seller } = await freshPair(app);
    const order = await fundedOrder(app, buyer, seller);
    const finalBytes = await randomPng();
    const upload = await uploadDelivery(seller, order.id, finalBytes);

    // Uploaded but not submitted: the buyer sees nothing of it yet.
    expectError(await preview(buyer, upload.previewFile?.id ?? ""), 404);
    const before = await buyer.get<DeliveryDto>("orderDelivery", { id: order.id });
    expect(before.onChain).toBeNull();
    expect(before.drafts).toEqual([]);

    await seller.send(
      seller.contract.submitDelivery(order.orderKey, upload.contentHash, upload.manifestHash),
    );
    const files = await filesOf(buyer, order.id);
    const shown = await preview(buyer, files.previewId);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/jpeg");
    expect(shown.headers.get("cache-control")).toBe("private, no-store");
    expectError(await download(buyer, files.finalId), 404);
    expect((await buyer.get<DeliveryDto>("orderDelivery", { id: order.id })).canDownloadFinal).toBe(
      false,
    );

    // The seller always has their own artifact.
    expect((await download(seller, files.finalId)).status).toBe(200);

    await buyer.send(buyer.contract.acceptDelivery(order.orderKey));
    expect((await buyer.get<DeliveryDto>("orderDelivery", { id: order.id })).canDownloadFinal).toBe(
      true,
    );
    const got = await download(buyer, files.finalId);
    expect(got.status).toBe(200);
    expect(sha256Hex(got.body)).toBe(upload.contentHash);
    expect(Buffer.compare(got.body, Buffer.from(finalBytes))).toBe(0);
    expect(got.headers.get("content-disposition")).toMatch(
      /^attachment; filename="final-artwork\.png"/,
    );
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(got.headers.get("content-type")).toBe("application/octet-stream");

    // File metadata never reveals where or how the bytes are stored.
    const meta = await buyer.get<FileRefDto>("file", { id: files.finalId });
    expect(Object.keys(meta).sort()).toEqual([
      "id",
      "mime",
      "name",
      "purpose",
      "sha256",
      "sizeBytes",
    ]);
  });

  it("gives the named arbitrator the final file only while the dispute is active, and no one else", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await deliveredOrder(app, buyer, seller, {
      arbitrator: INDEPENDENT_ARBITRATOR,
    });
    const files = await filesOf(buyer, order.id);

    // Named in the signed terms, but there is no dispute yet: nothing.
    expectError(await download(arbitrator, files.finalId), 404);
    expectError(await preview(arbitrator, files.previewId), 404);
    expectError(await arbitrator.request("GET", apiPath("order", { id: order.id })), 404);

    const disputeDraft = await openDispute(buyer, order);
    expect((await download(arbitrator, files.finalId)).status).toBe(200);
    expect((await preview(arbitrator, files.previewId)).status).toBe(200);
    expect((await arbitrator.get<OrderDto>("order", { id: order.id })).role).toBe("ARBITRATOR");
    // The other approved arbitrator, also the moderator, never gets in.
    expectError(await download(otherArbitrator, files.finalId), 404);
    expectError(await preview(otherArbitrator, files.previewId), 404);
    expectError(await otherArbitrator.request("GET", apiPath("order", { id: order.id })), 404);
    // The buyer still has no final file during the dispute.
    expectError(await download(buyer, files.finalId), 404);

    await resolveDispute(arbitrator, disputeDraft.disputeId, {
      buyerRefundWei: 0n,
      grantLicence: true,
    });
    // Settled: the arbitrator keeps the case history but loses the clean file and the order.
    expectError(await download(arbitrator, files.finalId), 404);
    expectError(await preview(arbitrator, files.previewId), 404);
    expectError(await arbitrator.request("GET", apiPath("order", { id: order.id })), 404);
    expect(
      (await arbitrator.get<DisputeDto>("dispute", { id: disputeDraft.disputeId })).status,
    ).toBe("RESOLVED");
    // A licence was granted, so now the buyer has it.
    expect((await download(buyer, files.finalId)).status).toBe(200);
  });

  it("gives the buyer no final file after a full refund without a licence", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order, draft } = await disputedOrder(app, buyer, seller, {
      priceWei: parseEther("0.2"),
    });
    const files = await filesOf(buyer, order.id);
    await resolveDispute(arbitrator, draft.disputeId, {
      buyerRefundWei: parseEther("0.2"),
      grantLicence: false,
    });
    const settled = await buyer.get<OrderDto>("order", { id: order.id });
    expect(settled.chain?.licenceGranted).toBe(false);
    expectError(await download(buyer, files.finalId), 404);
    expect((await buyer.get<DeliveryDto>("orderDelivery", { id: order.id })).canDownloadFinal).toBe(
      false,
    );
    // The preview stays visible to the buyer as part of the order record.
    expect((await preview(buyer, files.previewId)).status).toBe(200);
  });

  it("gives the buyer no final file after compensation without a licence, but does after a partial refund with one", async () => {
    const { buyer, seller } = await freshPair(app);
    const price = parseEther("0.2");
    const withoutLicence = await disputedOrder(app, buyer, seller, { priceWei: price });
    await resolveDispute(arbitrator, withoutLicence.draft.disputeId, {
      buyerRefundWei: price / 2n,
      grantLicence: false,
    });
    expectError(
      await download(buyer, (await filesOf(buyer, withoutLicence.order.id)).finalId),
      404,
    );

    const withLicence = await disputedOrder(app, buyer, seller, { priceWei: price });
    await resolveDispute(arbitrator, withLicence.draft.disputeId, {
      buyerRefundWei: price / 2n,
      grantLicence: true,
    });
    expect(
      (await download(buyer, (await filesOf(buyer, withLicence.order.id)).finalId)).status,
    ).toBe(200);
  });

  it("gives the buyer no final file after the arbitration timeout refund", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await disputedOrder(app, buyer, seller, { arbitrationDuration: HOUR });
    const files = await filesOf(buyer, order.id);
    await app.advanceTime(HOUR + 1);
    await buyer.send(buyer.contract.refundBuyerAfterArbitratorMissedDeadline(order.orderKey));
    expect((await buyer.get<OrderDto>("order", { id: order.id })).chain?.outcome).toBe(
      "ARBITRATION_TIMEOUT",
    );
    expectError(await download(buyer, files.finalId), 404);
    expectError(await download(arbitrator, files.finalId), 404);
  });

  it("keeps the admin arbitrator's access to its own case, independent of the moderator permission", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await disputedOrder(app, buyer, seller, { arbitrator: ADMIN_ARBITRATOR });
    const files = await filesOf(buyer, order.id);
    expect((await download(otherArbitrator, files.finalId)).status).toBe(200);
    expectError(await download(arbitrator, files.finalId), 404);
  });

  it("gives visitors nothing from a private order", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await deliveredOrder(app, buyer, seller);
    const files = await filesOf(buyer, order.id);
    const visitor = TestUser.demo(app, "buyer2");
    expectError(await preview(visitor, files.previewId), 404);
    expectError(await download(visitor, files.finalId), 404);
    expectError(await visitor.request("GET", apiPath("file", { id: files.finalId })), 404);
    // A preview ID asked for as a download, and a final asked for as a preview, are both 404.
    expectError(await download(seller, files.previewId), 404);
    expectError(await preview(seller, files.finalId), 404);
  });
});
