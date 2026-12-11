import { demoAccount } from "@group4/shared/demo-accounts";
import type { DemoKey } from "../fixtures/actor.ts";
import { pngFile } from "../fixtures/files.ts";
import type { TestFile } from "../fixtures/files.ts";
import type { JourneyContext } from "../fixtures/journey.ts";

/*
 * The steps several journeys share, each done through the pages exactly as a person would:
 * no direct API or contract call.
 */

export type Mode = "EXCLUSIVE" | "RESALE_PERMITTED";
type Unit = "60" | "3600" | "86400";

export interface OfferOptions {
  buyer?: DemoKey;
  mode?: Mode;
  /** The arbitrator the seller names; the buyer always shortlists both. */
  arbitrator?: "admin" | "arbitrator";
  delivery?: [string, Unit];
  review?: [string, Unit];
  arbitration?: [string, Unit];
  brief?: string;
  /** Price in ETH; the default keeps the arithmetic of fee and deposit easy to check. */
  price?: string;
}

export const SEEDED_LISTING = "Custom character illustration";

/** Buyer finds a listing in the market, requests work, and shortlists both arbitrators. */
export async function requestWork(
  ctx: JourneyContext,
  listingTitle: string,
  options: OfferOptions = {},
): Promise<string> {
  const buyer = await ctx.as(options.buyer ?? "buyer1");
  await buyer.goto("/market");
  // The market searches by itself once typing pauses.
  await buyer.fill("market-search", listingTitle);
  await buyer.expectText("listing-card", new RegExp(listingTitle));
  await buyer.click("listing-card-link");
  await buyer.click("listing-request");
  await buyer.select("request-mode", options.mode ?? "RESALE_PERMITTED");
  await buyer.fill(
    "request-brief",
    options.brief ?? "A fox in a red scarf, front view, plain background.",
  );
  for (const key of ["admin", "arbitrator"] as const) {
    await buyer.check(`request-arbitrator-${demoAccount(key).address}`);
  }
  await buyer.click("request-send");
  return buyer.idFromUrl("/orders/");
}

/** Seller answers the request with an offer and signs it; the buyer signs and funds. */
export async function agreeAndFund(
  ctx: JourneyContext,
  orderId: string,
  options: OfferOptions = {},
): Promise<void> {
  const seller = await ctx.as("seller");
  const buyer = await ctx.as(options.buyer ?? "buyer1");
  await seller.goto(`/orders/${orderId}`);
  await seller.expectVisible("offer-form");
  await seller.fill("offer-price", options.price ?? "0.2");
  if (options.delivery) await seller.duration("offer-delivery", ...options.delivery);
  if (options.review) await seller.duration("offer-review", ...options.review);
  if (options.arbitration) await seller.duration("offer-arbitration", ...options.arbitration);
  await seller.select(
    "offer-arbitrator",
    demoAccount(options.arbitrator ?? "arbitrator").address.toLowerCase(),
  );
  await seller.click("create-offer");
  await seller.expectVisible("signing-summary");
  await seller.click("sign-offer");
  await seller.expectData("order-state", "state", /PARTIALLY_SIGNED/);

  await buyer.goto(`/orders/${orderId}`);
  await buyer.expectText(
    "summary-arbitrator",
    new RegExp(demoAccount(options.arbitrator ?? "arbitrator").address.slice(2, 6), "i"),
  );
  await buyer.click("sign-offer");
  await buyer.expectData("order-state", "state", /READY_TO_FUND/);
  await buyer.click("fund-order");
  await buyer.expectData("order-state", "state", /^FUNDED$/);
}

export async function fundedOrder(
  ctx: JourneyContext,
  options: OfferOptions = {},
): Promise<string> {
  const orderId = await requestWork(ctx, SEEDED_LISTING, options);
  await agreeAndFund(ctx, orderId, options);
  return orderId;
}

/** Seller uploads the final file and a preview, then submits the delivery hashes on chain. */
export async function deliver(
  ctx: JourneyContext,
  orderId: string,
  name: string,
): Promise<TestFile> {
  const seller = await ctx.as("seller");
  const final = pngFile(name, 128);
  await seller.goto(`/orders/${orderId}`);
  await seller.attach("delivery-files", final.path);
  await seller.click("upload-delivery");
  await seller.expectData("upload-hash-match", "result", /match|ok|true|same/i);
  await seller.click("submit-delivery");
  await seller.click("confirm-submit-delivery");
  await seller.expectData("order-state", "state", /^SUBMITTED$/);
  return final;
}

export async function accept(
  ctx: JourneyContext,
  orderId: string,
  buyerKey: DemoKey = "buyer1",
): Promise<void> {
  const buyer = await ctx.as(buyerKey);
  await buyer.goto(`/orders/${orderId}`);
  await buyer.click("accept-delivery");
  await buyer.click("confirm-accept-delivery");
  await buyer.expectData("order-state", "state", /^SETTLED$/);
}

/** Withdraw the whole credit of an account on the balance page. */
export async function withdraw(ctx: JourneyContext, key: DemoKey): Promise<void> {
  const actor = await ctx.as(key);
  await actor.goto("/me/balance");
  await actor.expectText("balance-credit", /[1-9]/);
  await actor.click("withdraw");
  await actor.expectVisible("withdraw-confirmed");
  await actor.expectText("balance-credit", /^0(\.0+)?\b/);
}
