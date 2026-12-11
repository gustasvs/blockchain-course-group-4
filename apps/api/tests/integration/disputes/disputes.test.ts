import { randomBytes } from "node:crypto";
import { parseEther } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiPath, disputeDepositOf, feeOf, FILE_LIMITS } from "@group4/shared";
import type { DeliveryDto, DisputeDto, OrderDto, Page } from "@group4/shared";
import {
  expectBalanceMatchesChain,
  expectError,
  expectNoneOf,
  sha256Hex,
} from "../../helpers/assertions.ts";
import { TestUser } from "../../helpers/client.ts";
import { startTestApp } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import {
  addEvidence,
  deliveredOrder,
  disputedOrder,
  fundedOrder,
  HOUR,
  randomJpeg,
  randomPng,
  resolveDispute,
  tinyPdf,
} from "../../helpers/flows.ts";
import { freshBuyer, freshMember, freshPair, freshSeller } from "../../helpers/members.ts";

const PRICE = parseEther("1");
const DEPOSIT = disputeDepositOf(PRICE);

describe("dispute settlement and money", () => {
  let app: TestApp;
  let arbitrator: TestUser;
  let treasury: string;

  beforeAll(async () => {
    app = await startTestApp();
    arbitrator = TestUser.demo(app, "arbitrator");
    await arbitrator.login();
    treasury = app.ctx.manifest.treasury.toLowerCase();
  });
  afterAll(async () => {
    await app.stop();
  });

  const creditOf = async (address: string): Promise<bigint> =>
    arbitrator.contract.creditOf(address);

  async function settlementCase(refund: bigint, grantLicence: boolean) {
    const { buyer, seller } = await freshPair(app);
    const { order, upload, draft } = await disputedOrder(app, buyer, seller, { priceWei: PRICE });
    const treasuryBefore = await creditOf(treasury);
    const arbitratorBefore = await creditOf(arbitrator.address);
    await resolveDispute(arbitrator, draft.disputeId, { buyerRefundWei: refund, grantLicence });
    const gross = PRICE - refund;
    return {
      buyer,
      seller,
      order: await buyer.get<OrderDto>("order", { id: order.id }),
      upload,
      draft,
      gross,
      treasuryDelta: (await creditOf(treasury)) - treasuryBefore,
      arbitratorDelta: (await creditOf(arbitrator.address)) - arbitratorBefore,
    };
  }

  it("divides a partial refund without a licence exactly, pays the deposit to the arbitrator, and withholds the final file", async () => {
    const refund = parseEther("0.4");
    const c = await settlementCase(refund, false);
    expect(c.order.chain?.state).toBe("SETTLED");
    expect(c.order.chain?.outcome).toBe("ARBITRATED");
    expect(c.order.chain?.buyerRefundWei).toBe(refund.toString());
    expect(c.order.chain?.sellerCreditWei).toBe((c.gross - feeOf(c.gross)).toString());
    expect(c.order.chain?.feeWei).toBe(feeOf(c.gross).toString());
    expect(c.order.chain?.licenceGranted).toBe(false);
    expect(c.order.chain?.depositRecipient).toBe(arbitrator.address);
    expect(c.order.chain?.depositWei).toBe(DEPOSIT.toString());

    expect((await expectBalanceMatchesChain(c.buyer)).creditWei).toBe(refund.toString());
    expect((await expectBalanceMatchesChain(c.seller)).creditWei).toBe(
      (c.gross - feeOf(c.gross)).toString(),
    );
    expect(c.treasuryDelta).toBe(feeOf(c.gross));
    expect(c.arbitratorDelta).toBe(DEPOSIT);

    expectError(
      await c.buyer.request("GET", apiPath("fileDownload", { id: c.upload.finalFile.id })),
      404,
    );
    const dispute = await c.buyer.get<DisputeDto>("dispute", { id: c.draft.disputeId });
    expect(dispute.status).toBe("RESOLVED");
    expect(dispute.outcome?.outcome).toBe("ARBITRATED");
    expect(dispute.outcome?.reason).toBe("Decision after reading both sides.");
    expect(dispute.resolutionDrafts).toEqual([]);
  });

  it("grants the licence with a partial refund, so the buyer downloads the exact final bytes", async () => {
    const refund = parseEther("0.25");
    const c = await settlementCase(refund, true);
    expect(c.order.chain?.licenceGranted).toBe(true);
    expect((await expectBalanceMatchesChain(c.buyer)).creditWei).toBe(refund.toString());
    expect((await expectBalanceMatchesChain(c.seller)).creditWei).toBe(
      (c.gross - feeOf(c.gross)).toString(),
    );
    expect(c.treasuryDelta).toBe(feeOf(c.gross));
    expect(c.arbitratorDelta).toBe(DEPOSIT);
    const got = await c.buyer.request<Buffer>(
      "GET",
      apiPath("fileDownload", { id: c.upload.finalFile.id }),
    );
    expect(got.status).toBe(200);
    expect(sha256Hex(got.body)).toBe(c.upload.contentHash);
  });

  it("refuses a resolution the contract would reject: refund above the price, or a full refund with a licence", async () => {
    const { buyer, seller } = await freshPair(app);
    const { draft } = await disputedOrder(app, buyer, seller, { priceWei: PRICE });
    const prepare = (refund: bigint, grantLicence: boolean) =>
      arbitrator.request("POST", apiPath("disputeResolution", { id: draft.disputeId }), {
        body: { buyerRefundWei: refund.toString(), grantLicence, reason: "Testing the bounds." },
      });
    expectError(await prepare(PRICE + 1n, false), 422);
    expectError(await prepare(PRICE, true), 422);
    // A full refund without a licence is a valid decision.
    expect((await prepare(PRICE, false)).status).toBe(201);
    const asArbitrator = await arbitrator.get<DisputeDto>("dispute", { id: draft.disputeId });
    expect(asArbitrator.resolutionDrafts).toHaveLength(1);
    expect(asArbitrator.status).toBe("ACTIVE");
  });

  it("refunds price and deposit to the buyer after the arbitration deadline, and closes the case to new decisions", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order, draft } = await disputedOrder(app, buyer, seller, {
      priceWei: PRICE,
      arbitrationDuration: HOUR,
    });
    const treasuryBefore = await creditOf(treasury);
    await app.advanceTime(HOUR + 1);
    expectError(
      await arbitrator.request("POST", apiPath("disputeResolution", { id: draft.disputeId }), {
        body: { buyerRefundWei: "0", grantLicence: true, reason: "Too late." },
      }),
      409,
    );
    expectError(await addEvidence(buyer, draft.disputeId, "Late evidence"), 409);
    // Anyone may claim the timeout; the seller does it here.
    await seller.send(seller.contract.refundBuyerAfterArbitratorMissedDeadline(order.orderKey));
    const settled = await buyer.get<OrderDto>("order", { id: order.id });
    expect(settled.chain?.outcome).toBe("ARBITRATION_TIMEOUT");
    expect(settled.chain?.licenceGranted).toBe(false);
    expect((await expectBalanceMatchesChain(buyer)).creditWei).toBe((PRICE + DEPOSIT).toString());
    expect((await expectBalanceMatchesChain(seller)).creditWei).toBe("0");
    expect((await creditOf(treasury)) - treasuryBefore).toBe(0n);
    const dispute = await buyer.get<DisputeDto>("dispute", { id: draft.disputeId });
    expect(dispute.outcome?.outcome).toBe("ARBITRATION_TIMEOUT");
    expect(dispute.outcome?.resolutionHash).toBeNull();
  });

  it("refunds a non-delivered order in full and pays a review timeout like an acceptance", async () => {
    const { buyer, seller } = await freshPair(app);
    const undelivered = await fundedOrder(app, buyer, seller, {
      priceWei: PRICE,
      deliveryDuration: HOUR,
    });
    expect(
      (await buyer.get<OrderDto>("order", { id: undelivered.id })).allowedActions,
    ).not.toContain("CLAIM_NON_DELIVERY");
    await app.advanceTime(HOUR + 1);
    expect((await buyer.get<OrderDto>("order", { id: undelivered.id })).allowedActions).toContain(
      "CLAIM_NON_DELIVERY",
    );
    await buyer.send(buyer.contract.refundBuyerAfterMissedDeadline(undelivered.orderKey));
    const refunded = await buyer.get<OrderDto>("order", { id: undelivered.id });
    expect(refunded.chain?.outcome).toBe("NON_DELIVERY_REFUND");
    expect((await expectBalanceMatchesChain(buyer)).creditWei).toBe(PRICE.toString());

    const { order, upload } = await deliveredOrder(app, buyer, seller, {
      priceWei: PRICE,
      reviewDuration: HOUR,
    });
    await app.advanceTime(HOUR + 1);
    // The buyer can no longer dispute or accept; anyone may settle.
    expectError(
      await buyer.request("POST", apiPath("orderDisputes", { id: order.id }), {
        body: { reason: "Too late" },
      }),
      409,
    );
    await seller.send(seller.contract.autoAcceptAfterReviewDeadline(order.orderKey));
    const settled = await buyer.get<OrderDto>("order", { id: order.id });
    expect(settled.chain?.outcome).toBe("REVIEW_TIMEOUT");
    expect(settled.chain?.licenceGranted).toBe(true);
    expect((await expectBalanceMatchesChain(seller)).creditWei).toBe(
      (PRICE - feeOf(PRICE)).toString(),
    );
    expect(
      (await buyer.request("GET", apiPath("fileDownload", { id: upload.finalFile.id }))).status,
    ).toBe(200);
  });

  it("projects a withdrawal and keeps the balance in step with the contract", async () => {
    const { buyer, seller } = await freshPair(app);
    await disputedOrder(app, buyer, seller, { priceWei: PRICE }).then(({ draft }) =>
      resolveDispute(arbitrator, draft.disputeId, { buyerRefundWei: PRICE, grantLicence: false }),
    );
    const before = await expectBalanceMatchesChain(buyer);
    expect(before.creditWei).toBe(PRICE.toString());
    const recipient = TestUser.fresh(app, 0n);
    const target = (await recipient).address;
    await buyer.send(buyer.contract.withdrawTo(target));
    const after = await expectBalanceMatchesChain(buyer);
    expect(after.creditWei).toBe("0");
    expect(after.withdrawnTotalWei).toBe(PRICE.toString());
    expect(await app.ctx.chain.provider.getBalance(target)).toBe(PRICE);
  });
});

describe("dispute drafts, visibility, and evidence", () => {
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

  it("lets only the buyer draft a dispute, only on a submitted delivery, and keeps one draft per order", async () => {
    const { buyer, seller } = await freshPair(app);
    const funded = await fundedOrder(app, buyer, seller);
    expectError(
      await buyer.request("POST", apiPath("orderDisputes", { id: funded.id }), {
        body: { reason: "Early" },
      }),
      409,
      "ORDER_STATE_CONFLICT",
    );

    const { order } = await deliveredOrder(app, buyer, seller);
    expectError(
      await seller.request("POST", apiPath("orderDisputes", { id: order.id }), {
        body: { reason: "Seller" },
      }),
      403,
    );
    expectError(
      await arbitrator.request("POST", apiPath("orderDisputes", { id: order.id }), {
        body: { reason: "Arb" },
      }),
      404,
    );
    expectError(
      await buyer.request("POST", apiPath("orderDisputes", { id: order.id }), {
        body: { reason: "" },
      }),
      422,
      "VALIDATION_FAILED",
    );
    const first = await buyer.post<{ disputeId: string; reasonHash: string; depositWei: string }>(
      "orderDisputes",
      { id: order.id },
      { reason: "First reason" },
    );
    expect(first.depositWei).toBe(
      disputeDepositOf(BigInt(order.chain?.priceWei ?? "0")).toString(),
    );
    const second = await buyer.post<{ disputeId: string; reasonHash: string }>(
      "orderDisputes",
      { id: order.id },
      { reason: "A different reason" },
    );
    expect(second.disputeId).toBe(first.disputeId);
    expect(second.reasonHash).toBe(first.reasonHash);
  });

  it("shows a draft only to the buyer and the opened case to the seller and the named arbitrator, never to another arbitrator", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await deliveredOrder(app, buyer, seller);
    const reason = `Secret reason ${randomBytes(4).toString("hex")}`;
    const draft = await buyer.post<{ disputeId: string; reasonHash: string }>(
      "orderDisputes",
      { id: order.id },
      { reason },
    );
    const view = (user: TestUser) =>
      user.request<DisputeDto>("GET", apiPath("dispute", { id: draft.disputeId }));

    expect((await view(buyer)).body.status).toBe("DRAFT");
    for (const user of [seller, arbitrator, otherArbitrator]) expectError(await view(user), 404);
    const sellerOrder = await seller.get<OrderDto>("order", { id: order.id });
    expectNoneOf(sellerOrder, [reason, draft.disputeId]);

    await buyer.send(
      buyer.contract.openComplaint(order.orderKey, draft.reasonHash, {
        value: disputeDepositOf(BigInt(order.chain?.priceWei ?? "0")),
      }),
    );
    for (const [user, role] of [
      [buyer, "BUYER"],
      [seller, "SELLER"],
      [arbitrator, "ARBITRATOR"],
    ] as const) {
      const response = await view(user);
      expect(response.status).toBe(200);
      expect(response.body.status).toBe("ACTIVE");
      expect(response.body.role).toBe(role);
      expect(response.body.reason).toBe(reason);
    }
    const active = await arbitrator.get<Page<DisputeDto>>(
      "disputes",
      {},
      { status: "active", limit: 100 },
    );
    expect(active.items.map((d) => d.id)).toContain(draft.disputeId);

    expectError(await view(otherArbitrator), 404);
    const otherList = await otherArbitrator.get<Page<DisputeDto>>("disputes", {}, { limit: 100 });
    expect(otherList.items.map((d) => d.id)).not.toContain(draft.disputeId);
    const resolution = { buyerRefundWei: "0", grantLicence: true, reason: "Not my case" };
    expectError(
      await otherArbitrator.request("POST", apiPath("disputeResolution", { id: draft.disputeId }), {
        body: resolution,
      }),
      404,
    );
    expectError(
      await seller.request("POST", apiPath("disputeResolution", { id: draft.disputeId }), {
        body: resolution,
      }),
      403,
    );
    expectError(
      await buyer.request("POST", apiPath("disputeResolution", { id: draft.disputeId }), {
        body: resolution,
      }),
      403,
    );
    // The other arbitrator's on-chain call is refused too, so nothing settles.
    await expect(
      otherArbitrator.contract.arbitratorDecides(order.orderKey, 0n, true, draft.reasonHash),
    ).rejects.toThrow();
  });

  it("accepts PNG, JPEG, and PDF evidence from both parties and refuses other types, oversize files, and the arbitrator", async () => {
    const { buyer, seller } = await freshPair(app);
    const { draft } = await disputedOrder(app, buyer, seller);
    const id = draft.disputeId;
    expect(
      (
        await addEvidence(buyer, id, "A screenshot", {
          bytes: await randomPng(),
          name: "shot.png",
          type: "image/png",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await addEvidence(seller, id, "A photo", {
          bytes: await randomJpeg(),
          name: "photo.jpg",
          type: "image/jpeg",
        })
      ).status,
    ).toBe(201);
    const withPdf = await addEvidence(buyer, id, "The contract", {
      bytes: tinyPdf(),
      name: "terms.pdf",
      type: "application/pdf",
    });
    expect(withPdf.status).toBe(201);
    expect((await addEvidence(seller, id, "Text only")).status).toBe(201);
    expect(withPdf.body.evidence.map((e) => e.authorRole)).toEqual(["BUYER", "SELLER", "BUYER"]);

    expectError(
      await addEvidence(buyer, id, "A text file", {
        bytes: Buffer.from("plain text evidence"),
        name: "notes.png",
        type: "image/png",
      }),
      415,
    );
    expectError(
      await addEvidence(buyer, id, "A zip", {
        bytes: Buffer.from("PK\u0005\u0006" + "\0".repeat(18), "latin1"),
        name: "a.zip",
      }),
      415,
    );
    const big = Buffer.concat([
      Buffer.from(await randomPng()),
      Buffer.alloc(FILE_LIMITS.maxEvidenceBytes + 1),
    ]);
    expectError(
      await addEvidence(buyer, id, "Too big", { bytes: big, name: "big.png", type: "image/png" }),
      413,
    );
    expectError(await addEvidence(buyer, id, ""), 422);
    expectError(await addEvidence(arbitrator, id, "Arbitrators do not add evidence"), 403);
    expectError(await addEvidence(otherArbitrator, id, "Stranger"), 404);
    const stranger = await freshBuyer(app);
    expectError(await addEvidence(stranger, id, "Stranger"), 404);

    const final = await arbitrator.get<DisputeDto>("dispute", { id });
    expect(final.evidence).toHaveLength(4);
  });

  it("keeps evidence files with the case parties and the named arbitrator, after settlement too, and refuses new evidence once settled", async () => {
    const { buyer, seller } = await freshPair(app);
    const { draft } = await disputedOrder(app, buyer, seller);
    const bytes = await randomPng();
    const added = await addEvidence(seller, draft.disputeId, "Proof of work", {
      bytes,
      name: "proof.png",
      type: "image/png",
    });
    const fileId = added.body.evidence[0]?.file?.id ?? "";
    const download = (user: TestUser) =>
      user.request<Buffer>("GET", apiPath("fileDownload", { id: fileId }));

    for (const user of [buyer, seller, arbitrator]) {
      const got = await download(user);
      expect(got.status).toBe(200);
      expect(sha256Hex(got.body)).toBe(sha256Hex(bytes));
    }
    const moderator = otherArbitrator;
    expectError(await download(moderator), 404);
    expectError(await download(TestUser.demo(app, "buyer2")), 404);

    await resolveDispute(arbitrator, draft.disputeId, { buyerRefundWei: 0n, grantLicence: true });
    expectError(await addEvidence(buyer, draft.disputeId, "After the decision"), 409);
    for (const user of [buyer, seller, arbitrator]) expect((await download(user)).status).toBe(200);
    const history = await arbitrator.get<DisputeDto>("dispute", { id: draft.disputeId });
    expect(history.status).toBe("RESOLVED");
    expect(history.resolutionDrafts).toHaveLength(1);
  });

  it("never shows the parties' legal identities to the arbitrator", async () => {
    const seller = await freshSeller(app);
    const buyerMember = await freshMember(app);
    const buyer = buyerMember.user;
    const sellerIdentity = await seller.get<{
      legalName: string;
      country: string;
      contactEmail: string;
    }>("myLegalIdentity");
    const { order, draft } = await disputedOrder(app, buyer, seller);
    const secrets = [
      buyerMember.identity?.legalName ?? "",
      buyerMember.identity?.contactEmail ?? "",
      sellerIdentity.legalName,
      sellerIdentity.contactEmail,
    ];
    const responses = [
      await arbitrator.request("GET", apiPath("order", { id: order.id })),
      await arbitrator.request("GET", apiPath("dispute", { id: draft.disputeId })),
      await arbitrator.request<DeliveryDto>("GET", apiPath("orderDelivery", { id: order.id })),
      await arbitrator.request("GET", apiPath("orders"), {
        query: { role: "ARBITRATOR", limit: 100 },
      }),
      await arbitrator.request("GET", apiPath("disputes"), { query: { limit: 100 } }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(200);
      expectNoneOf(response.body, secrets);
    }
    expectError(
      await arbitrator.request("GET", apiPath("orderAgreementRecord", { id: order.id })),
      404,
    );
  });
});
