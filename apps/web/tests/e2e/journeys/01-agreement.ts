import type { Journey } from "../fixtures/journey.ts";
import { agreeAndFund, requestWork } from "./steps.ts";

const TITLE = "Poster illustration for the demonstration";

/** Step 1: a listing with both modes, a resale-permitted request, both signatures, funding. */
export const agreement: Journey = {
  name: "1 commission agreement and funding",
  async run(ctx) {
    const seller = await ctx.as("seller");
    await seller.goto("/me/listings/new");
    await seller.fill("listing-title", TITLE);
    await seller.fill(
      "listing-description-input",
      "One poster illustration from a written brief, delivered as a PNG file.",
    );
    await seller.check("listing-offers-exclusive");
    await seller.fill("listing-exclusive-price", "0.5");
    await seller.check("listing-offers-resale");
    await seller.fill("listing-resale-price", "0.2");
    await seller.select("listing-status", "ACTIVE");
    await seller.click("listing-save");
    await seller.idFromUrl("/me/listings/");
    await seller.goto("/me/listings");
    await seller.expectText("my-listings", new RegExp(TITLE));

    const orderId = await requestWork(ctx, TITLE);
    const buyer = await ctx.as("buyer1");
    await buyer.expectData("order-state", "state", /^REQUESTED$/);

    // An outsider cannot read the private request.
    const outsider = await ctx.as("buyer2");
    const outsiderStatus = await outsider.status(`/api/v1/orders/${orderId}`);
    if (outsiderStatus !== 404)
      throw new Error(`Buyer 2 got ${outsiderStatus} for Buyer 1's private order, expected 404`);

    await agreeAndFund(ctx, orderId, { arbitrator: "arbitrator" });
    ctx.notes.set("resaleOrder", orderId);
  },
};
