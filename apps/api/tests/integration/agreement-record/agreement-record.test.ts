import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiPath,
  combinePartyDetailsHashes,
  computeOrderKey,
  hashCanonicalText,
  hashOrderTerms,
  recoverOrderTermsSigner,
  templateForMode,
} from "@group4/shared";
import type { AgreementRecordDto, LegalIdentity, OrderDto } from "@group4/shared";
import { expectError, expectNoneOf } from "../../helpers/assertions.ts";
import { TestUser } from "../../helpers/client.ts";
import { startTestApp } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import {
  acceptedOrder,
  createRequest,
  disputedOrder,
  makeOffer,
  resolveDispute,
  signOffer,
} from "../../helpers/flows.ts";
import { freshMember } from "../../helpers/members.ts";

describe("the agreement record", () => {
  let app: TestApp;
  let arbitrator: TestUser;

  beforeAll(async () => {
    app = await startTestApp();
    arbitrator = TestUser.demo(app, "arbitrator");
    await arbitrator.login();
  });
  afterAll(async () => {
    await app.stop();
  });

  async function parties() {
    const seller = await freshMember(app, { listing: true });
    const buyer = await freshMember(app);
    return {
      buyer: buyer.user,
      seller: seller.user,
      buyerIdentity: buyer.identity as LegalIdentity,
      sellerIdentity: seller.identity as LegalIdentity,
    };
  }

  const recordOf = (user: TestUser, orderId: string) =>
    user.request<AgreementRecordDto>("GET", apiPath("orderAgreementRecord", { id: orderId }));

  it("exists only once both parties signed, and only for the two parties", async () => {
    const { buyer, seller } = await parties();
    const request = await createRequest(app, buyer, seller);
    expectError(await recordOf(buyer, request.id), 409, "ORDER_STATE_CONFLICT");
    await makeOffer(app, seller, request.id);
    await signOffer(seller, request.id);
    expectError(await recordOf(seller, request.id), 409, "ORDER_STATE_CONFLICT");
    await signOffer(buyer, request.id);

    const signed = await recordOf(buyer, request.id);
    expect(signed.status).toBe(200);
    expect(signed.headers.get("cache-control")).toBe("no-store");
    expect(signed.body.chain.state).toBe("NONE");
    expect(signed.body.chain.fundedAt).toBeNull();
    expect(signed.body.reader).toBe("BUYER");
    expect((await recordOf(seller, request.id)).body.reader).toBe("SELLER");

    // The arbitrator named in the terms, a stranger, and a visitor get nothing.
    expectError(await recordOf(arbitrator, request.id), 404);
    const stranger = (await freshMember(app)).user;
    expectError(await recordOf(stranger, request.id), 404);
    expectError(await recordOf(TestUser.demo(app, "buyer2"), request.id), 401);
  });

  it("shows each party only its own details until a dispute is opened on-chain, then both, for good", async () => {
    const { buyer, seller, buyerIdentity, sellerIdentity } = await parties();
    const accepted = await acceptedOrder(app, buyer, seller);
    const asBuyer = (await recordOf(buyer, accepted.order.id)).body;
    expect(asBuyer.detailsReleased).toBe(false);
    expect(asBuyer.buyer.details).toEqual(buyerIdentity);
    expect(asBuyer.seller.details).toBeNull();
    expect(asBuyer.seller.detailsCanonical).toBeNull();
    expectNoneOf(asBuyer, [
      sellerIdentity.legalName,
      sellerIdentity.contactEmail,
      sellerIdentity.country,
    ]);
    const asSeller = (await recordOf(seller, accepted.order.id)).body;
    expect(asSeller.seller.details).toEqual(sellerIdentity);
    expect(asSeller.buyer.details).toBeNull();
    expectNoneOf(asSeller, [buyerIdentity.legalName, buyerIdentity.contactEmail]);

    const { order, draft } = await disputedOrder(app, buyer, seller);
    for (const user of [buyer, seller]) {
      const record = (await recordOf(user, order.id)).body;
      expect(record.detailsReleased).toBe(true);
      expect(record.buyer.details).toEqual(buyerIdentity);
      expect(record.seller.details).toEqual(sellerIdentity);
    }
    expectError(await recordOf(arbitrator, order.id), 404);
    await resolveDispute(arbitrator, draft.disputeId, { buyerRefundWei: 0n, grantLicence: true });
    const afterResolution = (await recordOf(seller, order.id)).body;
    expect(afterResolution.detailsReleased).toBe(true);
    expect(afterResolution.buyer.details).toEqual(buyerIdentity);
    expect(afterResolution.chain.outcome).toBe("ARBITRATED");
    expect(afterResolution.chain.resolutionHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("keeps the signed snapshot when a party later edits the profile or legal identity", async () => {
    const { buyer, seller, buyerIdentity } = await parties();
    const { order } = await acceptedOrder(app, buyer, seller);
    const before = (await recordOf(buyer, order.id)).body;
    await buyer.call(
      "PUT",
      "myLegalIdentity",
      {},
      {
        body: {
          legalName: "Renamed Person",
          country: "Elsewhere",
          contactEmail: "renamed@example.org",
        },
      },
    );
    await buyer.call(
      "PATCH",
      "myProfile",
      {},
      { body: { displayName: "Renamed display", bio: "Changed" } },
    );
    const after = (await recordOf(buyer, order.id)).body;
    expect(after.buyer).toEqual(before.buyer);
    expect(after.buyer.details).toEqual(buyerIdentity);
    expect(after.typedData).toEqual(before.typedData);
    expect(after.signatures).toEqual(before.signatures);
    expectNoneOf(after, ["Renamed Person", "renamed@example.org"]);
  });

  it("lets every hash, signature, key, and chain value be checked independently", async () => {
    const { buyer, seller } = await parties();
    const disputed = await disputedOrder(app, buyer, seller);
    const record = (await recordOf(buyer, disputed.order.id)).body;
    const terms = record.typedData.message;
    const domain = record.typedData.domain;

    // Documents and their hashes.
    expect(hashCanonicalText(record.brief.canonical)).toBe(record.brief.hash);
    expect(terms.briefHash).toBe(record.brief.hash);
    expect(JSON.parse(record.brief.canonical)).toMatchObject({ brief: record.brief.text });
    expect(hashCanonicalText(record.buyer.detailsCanonical ?? "")).toBe(record.buyer.detailsHash);
    expect(hashCanonicalText(record.seller.detailsCanonical ?? "")).toBe(record.seller.detailsHash);
    expect(combinePartyDetailsHashes(record.buyer.detailsHash, record.seller.detailsHash)).toBe(
      terms.partyDetailsHash,
    );
    expect(record.partyDetailsHash).toBe(terms.partyDetailsHash);
    expect(hashCanonicalText(record.licence.templateText)).toBe(terms.licenceTemplateHash);
    expect(templateForMode(record.licence.mode).hash).toBe(record.licence.templateHash);

    // The typed data, its digest, and both signatures, off-chain and on the contract.
    expect(hashOrderTerms(domain, terms)).toBe(record.typedData.digest);
    expect(await buyer.contract.calculateOrderTermsHashForSigning(terms)).toBe(record.typedData.digest);
    expect(recoverOrderTermsSigner(domain, terms, record.signatures.buyer).toLowerCase()).toBe(
      buyer.address,
    );
    expect(recoverOrderTermsSigner(domain, terms, record.signatures.seller).toLowerCase()).toBe(
      seller.address,
    );
    expect(domain.verifyingContract.toLowerCase()).toBe(
      app.ctx.manifest.contractAddress.toLowerCase(),
    );
    expect(Number(domain.chainId)).toBe(record.deployment.chainId);

    // The order key, and the record's chain values against a direct contract read.
    const key = computeOrderKey(
      record.deployment.deploymentId,
      terms.buyer,
      terms.seller,
      terms.requestId,
    );
    expect(key).toBe(record.orderKey);
    expect(await buyer.contract.buildOrderKeyFromParticipants(terms.buyer, terms.seller, terms.requestId)).toBe(
      key,
    );
    const onChain = await buyer.contract.getOrder(key);
    expect(onChain.buyer.toLowerCase()).toBe(buyer.address);
    expect(onChain.seller.toLowerCase()).toBe(seller.address);
    expect(onChain.priceWei.toString()).toBe(record.price.priceWei);
    expect(onChain.contentHash).toBe(record.chain.contentHash);
    expect(onChain.manifestHash).toBe(record.chain.manifestHash);
    expect(onChain.reasonHash).toBe(record.chain.reasonHash);
    expect(record.chain.reasonHash).toBe(disputed.draft.reasonHash);
    expect(Number(onChain.deliveryDeadline)).toBe(record.chain.deliveryDeadline);
    expect(Number(onChain.arbitrationDeadline)).toBe(record.chain.arbitrationDeadline);
    expect(record.chain.state).toBe("DISPUTED");
    expect(record.chain.contentHash).toBe(disputed.upload.contentHash);

    // Every listed transaction is on the chain and carries the named event for this order.
    const events = buyer.contract.interface;
    expect(record.transactions.map((t) => t.event)).toEqual([
      "OrderFunded",
      "DeliverySubmitted",
      "DisputeOpened",
    ]);
    for (const tx of record.transactions) {
      const receipt = await app.ctx.chain.provider.getTransactionReceipt(tx.txHash);
      expect(receipt?.blockNumber).toBe(tx.blockNumber);
      const names = (receipt?.logs ?? [])
        .map((log) => events.parseLog(log))
        .filter((log) => log?.args[0] === key)
        .map((log) => log?.name);
      expect(names).toContain(tx.event);
    }

    // The printed instructions name the hash function that is actually used.
    const verification = record.verification.join("\n");
    expect(verification).toMatch(/Brief hash: keccak256/);
    expect(verification).toMatch(/Party details: keccak256/);
    expect(verification).toMatch(/Licence template: keccak256/);
    expect(verification).toMatch(/final file must equal the content hash/);
    expect(verification).not.toMatch(/(Brief hash|Party details|Licence template): SHA-256/);
  });

  it("renders a static HTML document under a strict CSP for a browser, with user text escaped", async () => {
    const { buyer, seller } = await parties();
    const brief = `<script>alert("brief")</script><img src=x onerror=alert(1)> Please draw a cat & a dog`;
    const { order } = await acceptedOrder(app, buyer, seller, { brief });
    const html = await buyer.request<string>(
      "GET",
      apiPath("orderAgreementRecord", { id: order.id }),
      {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    );
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toMatch(/^text\/html/);
    expect(html.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    expect(html.body).not.toMatch(/<script/i);
    expect(html.body).not.toMatch(/<img/i);
    expect(html.body).toContain("&lt;script&gt;");
    expect(html.body).toContain(order.orderKey);
    const json = await recordOf(buyer, order.id);
    expect(json.headers.get("content-type")).toMatch(/application\/json/);
    expect(json.body.brief.text).toBe(brief);
    const orderView = await buyer.get<OrderDto>("order", { id: order.id });
    expect(orderView.orderKey).toBe(json.body.orderKey);
  });
});
