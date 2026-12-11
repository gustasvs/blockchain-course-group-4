/**
 * Drive a fresh order to each state. Each helper returns the terms, the order key, and the
 * hashes it used so a test can check events and stored records.
 */
import { disputeDepositOf } from "@group4/shared";
import { networkHelpers, type Signer } from "./connection.ts";
import { randomHash } from "./constants.ts";
import type { Fixture } from "./fixture.ts";
import {
  DEFAULT_PRICE,
  buildOrderTerms,
  orderKeyOf,
  sendFund,
  signByParties,
  type OrderTerms,
} from "./order-terms.ts";

export interface OrderHandle {
  terms: OrderTerms;
  orderKey: string;
  contentHash: string;
  manifestHash: string;
  reasonHash: string;
  /** The account the terms name as arbitrator. */
  arbitrator: Signer;
}

function arbitratorSigner(fx: Fixture, terms: OrderTerms): Signer {
  return terms.arbitrator === fx.admin.address ? fx.admin : fx.arbitrator2;
}

export async function fundedOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const terms = await buildOrderTerms(fx, overrides);
  const buyer = partyOf(fx, terms.buyer);
  const signed = await signByParties(fx, terms, buyer, partyOf(fx, terms.seller));
  await (await sendFund(fx, signed, buyer)).wait();
  return {
    terms,
    orderKey: orderKeyOf(terms),
    contentHash: randomHash(),
    manifestHash: randomHash(),
    reasonHash: randomHash(),
    arbitrator: arbitratorSigner(fx, terms),
  };
}

export function partyOf(fx: Fixture, address: string): Signer {
  const found = fx.actors.find((actor) => actor.address === address);
  if (!found) throw new Error(`No fixture signer for ${address}`);
  return found;
}

export async function submittedOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await fundedOrder(fx, overrides);
  await fx.marketplace
    .connect(partyOf(fx, order.terms.seller))
    .submitDelivery(order.orderKey, order.contentHash, order.manifestHash);
  return order;
}

export async function disputedOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await submittedOrder(fx, overrides);
  await fx.marketplace
    .connect(partyOf(fx, order.terms.buyer))
    .openComplaint(order.orderKey, order.reasonHash, {
      value: disputeDepositOf(order.terms.priceWei),
    });
  return order;
}

export async function acceptedOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await submittedOrder(fx, overrides);
  await fx.marketplace.connect(partyOf(fx, order.terms.buyer)).acceptDelivery(order.orderKey);
  return order;
}

export async function reviewTimeoutOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await submittedOrder(fx, overrides);
  const record = await fx.marketplace.getOrder(order.orderKey);
  await networkHelpers.time.setNextBlockTimestamp(record.reviewDeadline + 1n);
  await fx.marketplace.connect(fx.stranger).autoAcceptAfterReviewDeadline(order.orderKey);
  return order;
}

export async function nonDeliveryOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await fundedOrder(fx, overrides);
  const record = await fx.marketplace.getOrder(order.orderKey);
  await networkHelpers.time.setNextBlockTimestamp(record.deliveryDeadline + 1n);
  await fx.marketplace.connect(fx.stranger).refundBuyerAfterMissedDeadline(order.orderKey);
  return order;
}

export async function arbitratedOrder(
  fx: Fixture,
  buyerRefundWei: bigint,
  grantLicence: boolean,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await disputedOrder(fx, overrides);
  await fx.marketplace
    .connect(order.arbitrator)
    .arbitratorDecides(order.orderKey, buyerRefundWei, grantLicence, randomHash());
  return order;
}

export async function arbitrationTimeoutOrder(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderHandle> {
  const order = await disputedOrder(fx, overrides);
  const record = await fx.marketplace.getOrder(order.orderKey);
  await networkHelpers.time.setNextBlockTimestamp(record.arbitrationDeadline + 1n);
  await fx.marketplace.connect(fx.stranger).refundBuyerAfterArbitratorMissedDeadline(order.orderKey);
  return order;
}

/** Every way an order can reach SETTLED, by name, for tests that loop over outcomes. */
export const SETTLERS: Record<
  string,
  (fx: Fixture, overrides?: Partial<OrderTerms>) => Promise<OrderHandle>
> = {
  accepted: acceptedOrder,
  "review timeout": reviewTimeoutOrder,
  "non-delivery refund": nonDeliveryOrder,
  "arbitrated full refund": (fx, o) => arbitratedOrder(fx, o?.priceWei ?? DEFAULT_PRICE, false, o),
  "arbitrated full award": (fx, o) => arbitratedOrder(fx, 0n, true, o),
  "arbitrated partial with licence": (fx, o) => arbitratedOrder(fx, 3n, true, o),
  "arbitrated partial without licence": (fx, o) => arbitratedOrder(fx, 3n, false, o),
  "arbitration timeout": arbitrationTimeoutOrder,
};
