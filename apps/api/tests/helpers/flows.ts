import { randomBytes } from "node:crypto";
import { parseEther } from "ethers";
import sharp from "sharp";
import { apiPath, disputeDepositOf } from "@group4/shared";
import type {
  DeliveryDraftDto,
  DisputeDraftDto,
  DisputeDto,
  LicenceMode,
  ListingDto,
  OrderDto,
  Page,
  ResolutionPreparedDto,
  SigningPayloadDto,
} from "@group4/shared";
import { demoAccount } from "@group4/shared/demo-accounts";
import { deliveryForm, fileForm, TestUser } from "./client.ts";
import type { TestApp } from "./environment.ts";

export const HOUR = 3600;
export const ADMIN_ARBITRATOR = demoAccount("admin").address.toLowerCase();
export const INDEPENDENT_ARBITRATOR = demoAccount("arbitrator").address.toLowerCase();

/** The demo cast, each logged in with its own cookie jar. */
export async function demoCast(app: TestApp) {
  const cast = {
    seller: TestUser.demo(app, "seller"),
    buyer: TestUser.demo(app, "buyer1"),
    buyer2: TestUser.demo(app, "buyer2"),
    admin: TestUser.demo(app, "admin"),
    arbitrator: TestUser.demo(app, "arbitrator"),
  };
  for (const user of Object.values(cast)) await user.login();
  return cast;
}

/** A small valid PNG with random pixels, so every call yields different bytes and hash. */
export async function randomPng(size = 64): Promise<Uint8Array> {
  return sharp(randomBytes(size * size * 3), { raw: { width: size, height: size, channels: 3 } })
    .png()
    .toBuffer();
}

export async function sellerListing(seller: TestUser, mode: LicenceMode): Promise<ListingDto> {
  const own = await seller.get<{ items: ListingDto[] }>("myListings");
  const listing = own.items.find(
    (l) => l.status === "ACTIVE" && (mode === "EXCLUSIVE" ? l.offersExclusive : l.offersResale)
  );
  if (listing === undefined) throw new Error(`The seller has no active listing for ${mode}`);
  return listing;
}

export interface OrderOptions {
  mode?: LicenceMode;
  priceWei?: bigint;
  arbitrator?: string;
  acceptedArbitrators?: string[];
  deliveryDuration?: number;
  reviewDuration?: number;
  arbitrationDuration?: number;
  fundingWindow?: number;
  brief?: string;
}

export async function createRequest(
  app: TestApp,
  buyer: TestUser,
  seller: TestUser,
  options: OrderOptions = {}
): Promise<OrderDto> {
  const mode = options.mode ?? "EXCLUSIVE";
  const listing = await sellerListing(seller, mode);
  const { id } = await buyer.post<{ id: string }>(
    "orders",
    {},
    {
      listingId: listing.id,
      listingVersion: listing.version,
      licenceMode: mode,
      brief: options.brief ?? `A test brief ${randomBytes(4).toString("hex")}`,
      acceptedArbitrators: options.acceptedArbitrators ?? [ADMIN_ARBITRATOR, INDEPENDENT_ARBITRATOR],
    }
  );
  return buyer.get<OrderDto>("order", { id });
}

export async function makeOffer(
  app: TestApp,
  seller: TestUser,
  orderId: string,
  options: OrderOptions = {}
): Promise<void> {
  await seller.post(
    "orderOffers",
    { id: orderId },
    {
      priceWei: (options.priceWei ?? parseEther("1")).toString(),
      deliveryDuration: options.deliveryDuration ?? 24 * HOUR,
      reviewDuration: options.reviewDuration ?? 24 * HOUR,
      arbitrationDuration: options.arbitrationDuration ?? 24 * HOUR,
      fundingExpiry: (await app.chainTime()) + (options.fundingWindow ?? 24 * HOUR),
      arbitrator: options.arbitrator ?? INDEPENDENT_ARBITRATOR,
    }
  );
}

/** Sign the stored offer as the given party and submit the signature. */
export async function signOffer(user: TestUser, orderId: string): Promise<SigningPayloadDto> {
  const payload = await user.get<SigningPayloadDto>("orderSigningPayload", { id: orderId });
  const { domain, types, message } = payload.typedData;
  const signature = await user.wallet.signTypedData(domain, types, message);
  await user.post("orderSignatures", { id: orderId }, { offerHash: payload.offerHash, signature });
  return payload;
}

export async function fundOrder(buyer: TestUser, orderId: string): Promise<OrderDto> {
  const payload = await buyer.get<SigningPayloadDto>("orderSigningPayload", { id: orderId });
  const { buyer: buyerSignature, seller: sellerSignature } = payload.signatures;
  if (buyerSignature === null || sellerSignature === null)
    throw new Error("Both signatures are needed to fund");
  const terms = payload.typedData.message;
  await buyer.send(
    buyer.contract.payIntoEscrowAndStartOrder(terms, buyerSignature, sellerSignature, { value: terms.priceWei })
  );
  return buyer.get<OrderDto>("order", { id: orderId });
}

/** Request, offer, both signatures, and funding: an order in FUNDED. */
export async function fundedOrder(
  app: TestApp,
  buyer: TestUser,
  seller: TestUser,
  options: OrderOptions = {}
): Promise<OrderDto> {
  const request = await createRequest(app, buyer, seller, options);
  await makeOffer(app, seller, request.id, options);
  await signOffer(seller, request.id);
  await signOffer(buyer, request.id);
  return fundOrder(buyer, request.id);
}

export async function uploadDelivery(
  seller: TestUser,
  orderId: string,
  final?: Uint8Array,
  withPreview = true
): Promise<DeliveryDraftDto> {
  const bytes = final ?? (await randomPng());
  const parts: Parameters<typeof fileForm>[0] = {
    final: { bytes, name: "final-artwork.png", type: "image/png" },
  };
  if (withPreview) parts["preview"] = { bytes: await randomPng(), name: "preview.png", type: "image/png" };
  return seller.call<DeliveryDraftDto>(
    "POST",
    "orderDeliveries",
    { id: orderId },
    { form: deliveryForm(parts) }
  );
}

/** Upload a file and submit its hashes on-chain: an order in SUBMITTED. */
export async function deliveredOrder(
  app: TestApp,
  buyer: TestUser,
  seller: TestUser,
  options: OrderOptions = {}
) {
  const order = await fundedOrder(app, buyer, seller, options);
  const upload = await uploadDelivery(seller, order.id);
  await seller.send(seller.contract.submitDelivery(order.orderKey, upload.contentHash, upload.manifestHash));
  return { order: await buyer.get<OrderDto>("order", { id: order.id }), upload };
}

export async function openDispute(
  buyer: TestUser,
  order: OrderDto,
  reason = "The delivery does not match the brief."
): Promise<DisputeDraftDto> {
  const draft = await buyer.post<DisputeDraftDto>("orderDisputes", { id: order.id }, { reason });
  const price = BigInt(order.chain?.priceWei ?? "0");
  await buyer.send(
    buyer.contract.openComplaint(order.orderKey, draft.reasonHash, {
      value: disputeDepositOf(price),
    })
  );
  return draft;
}

export async function resolveDispute(
  arbitrator: TestUser,
  disputeId: string,
  resolution: { buyerRefundWei: bigint; grantLicence: boolean; reason?: string }
): Promise<ResolutionPreparedDto> {
  const prepared = await arbitrator.post<ResolutionPreparedDto>(
    "disputeResolution",
    { id: disputeId },
    {
      buyerRefundWei: resolution.buyerRefundWei.toString(),
      grantLicence: resolution.grantLicence,
      reason: resolution.reason ?? "Decision after reading both sides.",
    }
  );
  await arbitrator.send(
    arbitrator.contract.arbitratorDecides(
      prepared.orderKey,
      prepared.buyerRefundWei,
      prepared.grantLicence,
      prepared.resolutionHash
    )
  );
  return prepared;
}

export async function listOrders(
  user: TestUser,
  role?: "BUYER" | "SELLER" | "ARBITRATOR"
): Promise<OrderDto[]> {
  const page = await user.get<Page<OrderDto>>(
    "orders",
    {},
    role === undefined ? { limit: 50 } : { role, limit: 50 }
  );
  return page.items;
}

/** A delivered order that the buyer accepted: SETTLED with the licence granted. */
export async function acceptedOrder(
  app: TestApp,
  buyer: TestUser,
  seller: TestUser,
  options: OrderOptions = {}
) {
  const { order, upload } = await deliveredOrder(app, buyer, seller, options);
  await buyer.send(buyer.contract.acceptDelivery(order.orderKey));
  return { order: await buyer.get<OrderDto>("order", { id: order.id }), upload };
}

/** A delivered order with the buyer's dispute opened on-chain: DISPUTED. */
export async function disputedOrder(
  app: TestApp,
  buyer: TestUser,
  seller: TestUser,
  options: OrderOptions = {}
) {
  const { order, upload } = await deliveredOrder(app, buyer, seller, options);
  const draft = await openDispute(buyer, order);
  return { order: await buyer.get<OrderDto>("order", { id: order.id }), upload, draft };
}

export interface EvidenceFile {
  bytes: Uint8Array;
  name: string;
  type?: string;
}

/** POST /disputes/:id/evidence. Returns the raw response so tests can check refusals. */
export function addEvidence(user: TestUser, disputeId: string, text: string, file?: EvidenceFile) {
  const parts: Parameters<typeof fileForm>[0] = { text };
  if (file !== undefined) parts["file"] = file;
  return user.request<DisputeDto>("POST", apiPath("disputeEvidence", { id: disputeId }), {
    form: fileForm(parts),
  });
}

/** The smallest valid PDF header and trailer: enough for magic-byte detection. */
export function tinyPdf(): Uint8Array {
  return Buffer.from(
    `%PDF-1.4\n% test ${randomBytes(4).toString("hex")}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`,
    "latin1"
  );
}

export async function randomJpeg(size = 32): Promise<Uint8Array> {
  return sharp(randomBytes(size * size * 3), { raw: { width: size, height: size, channels: 3 } })
    .jpeg()
    .toBuffer();
}
