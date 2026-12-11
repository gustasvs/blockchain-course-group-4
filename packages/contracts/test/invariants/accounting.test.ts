/**
 * Seeded property test: random sequences of valid and invalid actions across several orders and
 * products, with time jumps. After every step the accounting invariants of the spec must hold.
 * A failure message names the seed and step, so the sequence can be replayed exactly.
 */
import { expect } from "chai";
import { disputeDepositOf } from "@group4/shared";
import type { ContractTransactionResponse } from "ethers";
import {
  applyBlock,
  checkInvariants,
  createModel,
  type Model,
} from "../helpers/accounting-model.ts";
import { ethers, networkHelpers, type Signer } from "../helpers/connection.ts";
import { MODE, ONE_ETHER, randomHash } from "../helpers/constants.ts";
import { loadMarketplace, type Fixture } from "../helpers/fixture.ts";
import { acceptedOrder, partyOf } from "../helpers/order-states.ts";
import {
  buildOrderTerms,
  sendFund,
  signByParties,
  type SignedTerms,
} from "../helpers/order-terms.ts";
import { buildProductTerms } from "../helpers/product-terms.ts";
import { createPrng, type Prng } from "../helpers/prng.ts";
import type { ForceSender } from "../../types/ethers-contracts/index.ts";

const SEEDS = [1, 7, 42, 2024, 31337, 900_001];
const STEPS = 250;

function isRevert(error: unknown): boolean {
  return error instanceof Error && /revert/i.test(error.message);
}

interface Run {
  fx: Fixture;
  rng: Prng;
  model: Model;
  offers: SignedTerms[];
  successes: Map<string, number>;
}

/** Sends one transaction; a revert is an allowed outcome, anything else fails the test. */
async function attempt(
  run: Run,
  name: string,
  send: () => Promise<ContractTransactionResponse>,
): Promise<void> {
  try {
    const receipt = await (await send()).wait();
    if (receipt) await applyBlock(run.model, receipt.blockNumber);
    run.successes.set(name, (run.successes.get(name) ?? 0) + 1);
  } catch (error) {
    if (!isRevert(error)) throw error;
  }
}

function traders(fx: Fixture): Signer[] {
  return [fx.buyer, fx.seller, fx.buyer2, fx.stranger];
}

/** Mostly the right account, sometimes anyone, so permission failures are exercised too. */
function mostly(run: Run, right: Signer): Signer {
  return run.rng.chance(0.85) ? right : run.rng.pick(run.fx.actors);
}

async function fund(run: Run): Promise<void> {
  const { fx, rng } = run;
  if (run.offers.length > 0 && rng.chance(0.1)) {
    const replay = rng.pick(run.offers);
    return attempt(run, "replay", () => sendFund(fx, replay, partyOf(fx, replay.terms.buyer)));
  }
  const buyer = rng.chance(0.05) ? fx.admin : rng.pick(traders(fx));
  const seller = rng.pick(traders(fx).filter((s) => s !== buyer));
  const priceWei = rng.pick([1n, 199n, 10_001n, 1n + rng.bigint(10n ** 15n)]);
  const terms = await buildOrderTerms(fx, {
    buyer: buyer.address,
    seller: seller.address,
    licenceMode: rng.pick([MODE.EXCLUSIVE, MODE.RESALE_PERMITTED]),
    priceWei,
    deliveryDuration: rng.pick([300n, 3_600n, 86_400n]),
    reviewDuration: rng.pick([300n, 3_600n]),
    arbitrationDuration: rng.pick([300n, 7_200n]),
    arbitrator: rng.pick([fx.admin, fx.arbitrator2]).address,
  });
  const signed = await signByParties(fx, terms, buyer, seller);
  run.offers.push(signed);
  const value = rng.chance(0.1) ? priceWei + 1n : priceWei;
  await attempt(run, "fund", () => sendFund(fx, signed, buyer, value));
}

const ALL_ORDER_ACTIONS = [
  "submit",
  "accept",
  "dispute",
  "settleAfterReview",
  "claimNonDelivery",
  "resolve",
  "claimArbitrationTimeout",
  "publishCommission",
  "invalidate",
] as const;
type OrderAction = (typeof ALL_ORDER_ACTIONS)[number];

/** Indexed by the OrderState value: NONE, FUNDED, SUBMITTED, DISPUTED, SETTLED. */
const ACTIONS_BY_STATE: ReadonlyArray<readonly OrderAction[]> = [
  ALL_ORDER_ACTIONS,
  ["submit", "submit", "claimNonDelivery"],
  ["accept", "dispute", "dispute", "settleAfterReview"],
  ["resolve", "resolve", "claimArbitrationTimeout"],
  ["publishCommission"],
];

async function orderAction(run: Run): Promise<void> {
  const { fx, rng, model } = run;
  if (model.orderKeys.length === 0) return fund(run);
  const open = model.orderKeys.filter((k) => !model.settlementCount.has(k));
  const key = rng.pick(open.length > 0 && rng.chance(0.75) ? open : model.orderKeys);
  const order = await fx.marketplace.getOrder(key);
  const buyer = partyOf(fx, order.buyer);
  const seller = partyOf(fx, order.seller);
  const named = partyOf(fx, order.arbitrator);
  const m = fx.marketplace;
  // Mostly an action that fits the state, sometimes any action, which then usually reverts.
  const fitting = ACTIONS_BY_STATE[Number(order.state)] ?? ALL_ORDER_ACTIONS;
  const action = rng.pick(rng.chance(0.8) ? fitting : ALL_ORDER_ACTIONS);
  switch (action) {
    case "submit":
      return attempt(run, action, () =>
        m.connect(mostly(run, seller)).submitDelivery(key, randomHash(), randomHash()),
      );
    case "accept":
      return attempt(run, action, () => m.connect(mostly(run, buyer)).acceptDelivery(key));
    case "dispute": {
      const deposit = disputeDepositOf(order.priceWei) + (rng.chance(0.1) ? 1n : 0n);
      return attempt(run, action, () =>
        m.connect(mostly(run, buyer)).openComplaint(key, randomHash(), { value: deposit }),
      );
    }
    case "settleAfterReview":
      return attempt(run, action, () => m.connect(rng.pick(fx.actors)).autoAcceptAfterReviewDeadline(key));
    case "claimNonDelivery":
      return attempt(run, action, () => m.connect(rng.pick(fx.actors)).refundBuyerAfterMissedDeadline(key));
    case "resolve": {
      const price = order.priceWei;
      const refund = rng.pick([0n, price, price / 2n, rng.bigint(price + 1n), price + 1n]);
      return attempt(run, action, () =>
        m.connect(mostly(run, named)).arbitratorDecides(key, refund, rng.chance(0.5), randomHash()),
      );
    }
    case "claimArbitrationTimeout":
      return attempt(run, action, () =>
        m.connect(rng.pick(fx.actors)).refundBuyerAfterArbitratorMissedDeadline(key),
      );
    case "publishCommission": {
      const terms = buildProductTerms(order.seller, {
        contentHash: rng.chance(0.9) ? order.contentHash : randomHash(),
        manifestHash: order.manifestHash,
        sourceOrderKey: key,
      });
      return attempt(run, action, () =>
        m.connect(mostly(run, seller)).publishCommissionedResellableProduct(key, terms),
      );
    }
    case "invalidate": {
      const offer = rng.pick(run.offers);
      return attempt(run, action, () =>
        m
          .connect(partyOf(fx, offer.terms.seller))
          .cancelUnpaidOffer(offer.terms.requestId, offer.terms.buyer, offer.terms.seller),
      );
    }
  }
}

async function productAction(run: Run): Promise<void> {
  const { fx, rng, model } = run;
  const m = fx.marketplace;
  if (model.productKeys.length === 0 || rng.chance(0.2)) {
    const creator = rng.chance(0.1) ? fx.arbitrator2 : rng.pick(traders(fx));
    const terms = buildProductTerms(creator.address, {
      priceWei: rng.pick([1n, 199n, 10_001n, 1n + rng.bigint(10n ** 15n)]),
    });
    return attempt(run, "publishReady", () => m.connect(creator).publishReadyProduct(terms));
  }
  const key = rng.pick(model.productKeys);
  const product = await m.getProduct(key);
  const creator = partyOf(fx, product.creator);
  const action = rng.pick(["setPrice", "setActive", "buy", "buy", "buy"] as const);
  switch (action) {
    case "setPrice":
      return attempt(run, action, () =>
        m.connect(mostly(run, creator)).setProductPrice(key, 1n + rng.bigint(10n ** 15n)),
      );
    case "setActive":
      return attempt(run, action, () =>
        m.connect(mostly(run, creator)).setProductActive(key, rng.chance(0.7)),
      );
    case "buy": {
      const purchaser = rng.pick(fx.actors);
      const expected = product.priceWei + (rng.chance(0.1) ? 1n : 0n);
      return attempt(run, action, () =>
        m.connect(purchaser).buyProduct(key, expected, { value: expected }),
      );
    }
  }
}

async function step(run: Run): Promise<void> {
  const { fx, rng } = run;
  const kind = rng.pick(["fund", "order", "order", "order", "product", "withdraw", "time"]);
  if (kind === "fund") return fund(run);
  if (kind === "order") return orderAction(run);
  if (kind === "product") return productAction(run);
  if (kind === "withdraw") {
    const account = rng.pick(fx.actors);
    const recipient = rng.pick(fx.actors).address;
    return attempt(run, "withdraw", () => fx.marketplace.connect(account).withdrawTo(recipient));
  }
  await networkHelpers.time.increase(rng.pick([1, 30, 120, 301, 301, 3_601, 7_201, 86_401]));
}

describe("accounting invariants", function () {
  for (const seed of SEEDS) {
    it(`hold after every step of random sequence ${seed}`, async function () {
      const fx = await loadMarketplace();
      const run: Run = {
        fx,
        rng: createPrng(seed),
        model: createModel(fx),
        offers: [],
        successes: new Map(),
      };
      const accounts = fx.actors.map((a) => a.address);
      for (let i = 0; i < STEPS; i += 1) {
        try {
          await step(run);
          await checkInvariants(run.model, accounts);
        } catch (error) {
          if (error instanceof Error) error.message = `seed ${seed}, step ${i}: ${error.message}`;
          throw error;
        }
      }
      // The sequence must have reached settlements and sales, or it proves little.
      expect(run.model.settlementCount.size, "settled orders").to.be.greaterThan(0);
      expect(run.successes.get("buy") ?? 0, "purchases").to.be.greaterThan(0);
      expect(run.successes.get("withdraw") ?? 0, "withdrawals").to.be.greaterThan(0);
      expect(run.successes.get("dispute") ?? 0, "disputes").to.be.greaterThan(0);
    });
  }

  it("forced ETH grants no credit and only makes the balance larger", async function () {
    const fx = await loadMarketplace();
    const model = createModel(fx);
    const accounts = fx.actors.map((a) => a.address);
    const order = await acceptedOrder(fx);
    model.orderKeys.push(order.orderKey);
    const credits = await Promise.all(accounts.map((a) => fx.marketplace.creditOf(a)));
    for (const [i, account] of accounts.entries()) {
      model.expectedCredits.set(account, credits[i] ?? 0n);
    }
    const totalBefore = await fx.marketplace.totalCredits();

    // Generic Contract from deployContract; the artifact deployed is ForceSender.
    const sender = (await ethers.deployContract("ForceSender", {
      value: ONE_ETHER,
    })) as unknown as ForceSender;
    await sender.force(fx.address);
    model.forcedWei = ONE_ETHER;

    await checkInvariants(model, accounts);
    expect(await fx.marketplace.totalCredits()).to.equal(totalBefore);
    expect(await ethers.provider.getBalance(fx.address)).to.equal(totalBefore + ONE_ETHER);
    await expect(
      fx.marketplace.connect(fx.stranger).withdrawTo(fx.stranger.address),
    ).to.be.revertedWithCustomError(fx.marketplace, "NothingToWithdraw");
  });
});
