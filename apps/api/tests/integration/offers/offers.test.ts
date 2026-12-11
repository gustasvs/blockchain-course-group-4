import { parseEther, Wallet } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiPath } from "@group4/shared";
import type { OrderDto, SigningPayloadDto } from "@group4/shared";
import { expectError } from "../../helpers/assertions.ts";
import type { TestUser } from "../../helpers/client.ts";
import { startTestApp } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import {
  ADMIN_ARBITRATOR,
  createRequest,
  fundOrder,
  HOUR,
  INDEPENDENT_ARBITRATOR,
  makeOffer,
  signOffer,
} from "../../helpers/flows.ts";
import { freshBuyer, freshMember, freshSeller } from "../../helpers/members.ts";

async function offerBody(app: TestApp, overrides: Record<string, unknown> = {}) {
  return {
    priceWei: parseEther("0.25").toString(),
    deliveryDuration: 24 * HOUR,
    reviewDuration: 24 * HOUR,
    arbitrationDuration: 24 * HOUR,
    fundingExpiry: (await app.chainTime()) + 24 * HOUR,
    arbitrator: INDEPENDENT_ARBITRATOR,
    ...overrides,
  };
}

function postOffer(seller: TestUser, orderId: string, body: unknown) {
  return seller.request("POST", apiPath("orderOffers", { id: orderId }), { body });
}

describe("seller offers and signatures", () => {
  let app: TestApp;
  let seller: TestUser;

  beforeAll(async () => {
    app = await startTestApp();
    seller = await freshSeller(app);
  });
  afterAll(async () => {
    await app.stop();
  });

  it("rejects an offer naming an arbitrator outside the buyer's shortlist", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller, {
      acceptedArbitrators: [ADMIN_ARBITRATOR],
    });
    const response = await postOffer(
      seller,
      order.id,
      await offerBody(app, { arbitrator: INDEPENDENT_ARBITRATOR }),
    );
    expectError(response, 422, "ARBITRATOR_NOT_ALLOWED");
    const unapproved = await postOffer(
      seller,
      order.id,
      await offerBody(app, { arbitrator: Wallet.createRandom().address }),
    );
    expectError(unapproved, 422, "ARBITRATOR_NOT_ALLOWED");
    // The shortlisted one is accepted.
    expect(
      (await postOffer(seller, order.id, await offerBody(app, { arbitrator: ADMIN_ARBITRATOR })))
        .status,
    ).toBe(201);
  });

  it("requires the seller to have declared a legal identity before offering", async () => {
    const { user: anonymousSeller } = await freshMember(app, { identity: null, listing: true });
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, anonymousSeller);
    expectError(
      await postOffer(anonymousSeller, order.id, await offerBody(app)),
      422,
      "LEGAL_IDENTITY_REQUIRED",
    );
  });

  it("lets only the seller of the request make an offer; the role comes from the session, not the body", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    const stranger = await freshBuyer(app);
    // A stranger posting to someone else's order learns nothing: 404, even when claiming a role.
    expectError(
      await postOffer(stranger, order.id, { ...(await offerBody(app)), role: "SELLER" }),
      404,
    );
    // The buyer is a party but not the seller.
    expectError(
      await postOffer(buyer, order.id, {
        ...(await offerBody(app)),
        role: "SELLER",
        seller: buyer.address,
      }),
      403,
    );
    // Listing filters by role give no access to other members' orders either.
    for (const role of ["BUYER", "SELLER", "ARBITRATOR"]) {
      const page = await stranger.get<{ items: OrderDto[] }>("orders", {}, { role });
      expect(page.items.map((item) => item.id)).not.toContain(order.id);
    }
  });

  it("stores exactly one immutable offer per request", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    await makeOffer(app, seller, order.id);
    const first = await buyer.get<OrderDto>("order", { id: order.id });
    expectError(
      await postOffer(seller, order.id, await offerBody(app, { priceWei: "1" })),
      409,
      "ORDER_STATE_CONFLICT",
    );
    const after = await buyer.get<OrderDto>("order", { id: order.id });
    expect(after.offer?.offerHash).toBe(first.offer?.offerHash);
    expect(after.offer?.terms).toEqual(first.offer?.terms);
  });

  it("rejects durations out of range and a funding expiry outside the next seven days of chain time", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    const now = await app.chainTime();
    for (const bad of [
      { deliveryDuration: 60 },
      { reviewDuration: 8 * 24 * HOUR },
      { arbitrationDuration: 299 },
      { fundingExpiry: now - 10 },
      { fundingExpiry: now + 8 * 24 * HOUR },
    ]) {
      expectError(await postOffer(seller, order.id, await offerBody(app, bad)), 422);
    }
    expect((await buyer.get<OrderDto>("order", { id: order.id })).offer).toBeNull();
  });

  it("accepts each party's own signature over the exact stored terms and nothing else", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    await makeOffer(app, seller, order.id);
    const payload = await buyer.get<SigningPayloadDto>("orderSigningPayload", { id: order.id });
    const { domain, types, message } = payload.typedData;

    // Signed by another wallet.
    const forged = await Wallet.createRandom().signTypedData(domain, types, message);
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature: forged },
      }),
      422,
      "SIGNATURE_INVALID",
    );
    // Signed over different terms (a lower price).
    const cheaper = await buyer.wallet.signTypedData(domain, types, { ...message, priceWei: "1" });
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature: cheaper },
      }),
      422,
      "SIGNATURE_INVALID",
    );
    // The seller's signature submitted by the buyer is still not the buyer's.
    const sellerSignature = await seller.wallet.signTypedData(domain, types, message);
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature: sellerSignature },
      }),
      422,
      "SIGNATURE_INVALID",
    );
    // A wrong offer hash.
    const good = await buyer.wallet.signTypedData(domain, types, message);
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: `0x${"11".repeat(32)}`, signature: good },
      }),
      422,
      "SIGNATURE_INVALID",
    );
    // A stranger cannot sign someone else's order at all.
    const stranger = await freshBuyer(app);
    expectError(
      await stranger.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature: good },
      }),
      404,
    );

    await signOffer(buyer, order.id);
    await signOffer(seller, order.id);
    const ready = await buyer.get<OrderDto>("order", { id: order.id });
    expect(ready.offer?.signed).toEqual({ buyer: true, seller: true });
    expect(ready.displayState).toBe("READY_TO_FUND");
  });

  it("refuses a signature after the signed funding expiry has passed in chain time", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    await makeOffer(app, seller, order.id, { fundingWindow: 600 });
    await signOffer(seller, order.id);
    await app.advanceTime(601);
    const payload = await buyer.get<SigningPayloadDto>("orderSigningPayload", { id: order.id });
    const signature = await buyer.wallet.signTypedData(
      payload.typedData.domain,
      payload.typedData.types,
      payload.typedData.message,
    );
    const response = await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
      body: { offerHash: payload.offerHash, signature },
    });
    expectError(response, 409, "OFFER_EXPIRED");
    const seen = await buyer.get<OrderDto>("order", { id: order.id });
    // Past its signed expiry the offer counts as expired, even though nothing was written for it.
    expect(seen.displayState).toBe("EXPIRED");
    expect(seen.allowedActions).not.toContain("FUND");
    expect(seen.allowedActions).not.toContain("SIGN_OFFER");
  });

  it("closes an offer for signing once either party invalidates its order key on-chain", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    await makeOffer(app, seller, order.id);
    await signOffer(seller, order.id);
    await seller.send(
      seller.contract.cancelUnpaidOffer(order.requestId, order.buyerWallet, order.sellerWallet),
    );

    const seen = await buyer.get<OrderDto>("order", { id: order.id });
    expect(seen.invalidated).toBe(true);
    expect(seen.events.map((event) => event.name)).toContain("OrderInvalidated");
    const payload = await buyer.get<SigningPayloadDto>("orderSigningPayload", { id: order.id });
    const signature = await buyer.wallet.signTypedData(
      payload.typedData.domain,
      payload.typedData.types,
      payload.typedData.message,
    );
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature },
      }),
      409,
      "ORDER_STATE_CONFLICT",
    );
  });

  it("lets a signed offer be funded exactly once, and shows the funded terms", async () => {
    const buyer = await freshBuyer(app);
    const order = await createRequest(app, buyer, seller);
    await makeOffer(app, seller, order.id, { priceWei: parseEther("0.25") });
    await signOffer(seller, order.id);
    await signOffer(buyer, order.id);
    const funded = await fundOrder(buyer, order.id);
    expect(funded.displayState).toBe("FUNDED");
    expect(funded.chain?.arbitrator).toBe(INDEPENDENT_ARBITRATOR);
    expect(funded.chain?.priceWei).toBe(parseEther("0.25").toString());

    // No more signatures once funded.
    const payload = await buyer.get<SigningPayloadDto>("orderSigningPayload", { id: order.id });
    expectError(
      await buyer.request("POST", apiPath("orderSignatures", { id: order.id }), {
        body: { offerHash: payload.offerHash, signature: payload.signatures.buyer },
      }),
      409,
      "ORDER_STATE_CONFLICT",
    );
    await expect(fundOrder(buyer, order.id)).rejects.toThrow();
  });
});
