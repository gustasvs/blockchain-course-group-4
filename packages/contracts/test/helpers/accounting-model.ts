/**
 * An off-chain model of the marketplace's money and rights, rebuilt only from events, and the
 * accounting invariants of the spec checked against the chain after every step.
 */
import { expect } from "chai";
import { ZERO_HASH } from "@group4/shared";
import { ethers } from "./connection.ts";
import { LICENCE_KIND, MODE, STATE, ZERO_ADDRESS } from "./constants.ts";
import type { Fixture } from "./fixture.ts";

export interface Model {
  fx: Fixture;
  orderKeys: string[];
  productKeys: string[];
  /** Serialized record of each order the first time it was seen SETTLED. */
  settledRecords: Map<string, string>;
  settlementCount: Map<string, number>;
  expectedCredits: Map<string, bigint>;
  orderLicences: Set<string>;
  publishedSources: Set<string>;
  productLicences: Array<{ productKey: string; wallet: string }>;
  /** ETH sent with selfdestruct, which no function accounts for. */
  forcedWei: bigint;
}

export function createModel(fx: Fixture): Model {
  return {
    fx,
    orderKeys: [],
    productKeys: [],
    settledRecords: new Map(),
    settlementCount: new Map(),
    expectedCredits: new Map(),
    orderLicences: new Set(),
    publishedSources: new Set(),
    productLicences: [],
    forcedWei: 0n,
  };
}

function addCredit(model: Model, account: string, amount: bigint): void {
  model.expectedCredits.set(account, (model.expectedCredits.get(account) ?? 0n) + amount);
}

/** Position of productPublished in the Order struct. */
const PRODUCT_PUBLISHED = 7;

function serialize(values: readonly unknown[]): string {
  return JSON.stringify(values, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

/** Folds the events of one mined block (one transaction) into the model. */
export async function applyBlock(model: Model, blockNumber: number): Promise<void> {
  const { marketplace, admin } = model.fx;
  for (const event of await marketplace.queryFilter(
    marketplace.filters.OrderFunded,
    blockNumber,
    blockNumber,
  )) {
    model.orderKeys.push(event.args.orderKey);
  }
  for (const event of await marketplace.queryFilter(
    marketplace.filters.OrderSettled,
    blockNumber,
    blockNumber,
  )) {
    const { orderKey, buyerRefundWei, sellerCreditWei, feeWei, depositRecipient, depositWei } =
      event.args;
    const order = await marketplace.getOrder(orderKey);
    // Invariant 2: refund + seller credit + fee equals the escrowed price.
    expect(buyerRefundWei + sellerCreditWei + feeWei, "settlement split").to.equal(order.priceWei);
    // Invariant 1: one settlement per order.
    const count = (model.settlementCount.get(orderKey) ?? 0) + 1;
    model.settlementCount.set(orderKey, count);
    expect(count, "settlements of one order").to.equal(1);
    // Invariant 2: a held deposit goes exactly once, whole, to the arbitrator or the buyer.
    if (order.reasonHash !== ZERO_HASH) {
      expect([order.arbitrator, order.buyer]).to.include(depositRecipient);
      expect(depositWei).to.equal(order.disputeDepositWei);
    } else {
      expect(depositRecipient).to.equal(ZERO_ADDRESS);
      expect(depositWei).to.equal(0n);
    }
    addCredit(model, order.buyer, buyerRefundWei);
    addCredit(model, order.seller, sellerCreditWei);
    addCredit(model, admin.address, feeWei);
    if (depositRecipient !== ZERO_ADDRESS) addCredit(model, depositRecipient, depositWei);
  }
  for (const event of await marketplace.queryFilter(
    marketplace.filters.ProductPublished,
    blockNumber,
    blockNumber,
  )) {
    model.productKeys.push(event.args.productKey);
    const source = event.args.sourceOrderKey;
    if (source !== ZERO_HASH) {
      // Invariant 6: only a settled resale-permitted order with a licence, and only once.
      const order = await marketplace.getOrder(source);
      expect(order.state).to.equal(STATE.SETTLED);
      expect(order.licenceMode).to.equal(MODE.RESALE_PERMITTED);
      expect(order.licenceGranted).to.equal(true);
      expect(model.publishedSources.has(source), "source published twice").to.equal(false);
      model.publishedSources.add(source);
    }
  }
  for (const event of await marketplace.queryFilter(
    marketplace.filters.ProductPurchased,
    blockNumber,
    blockNumber,
  )) {
    const product = await marketplace.getProduct(event.args.productKey);
    expect(event.args.sellerCreditWei + event.args.feeWei).to.equal(event.args.priceWei);
    addCredit(model, product.creator, event.args.sellerCreditWei);
    addCredit(model, admin.address, event.args.feeWei);
  }
  for (const event of await marketplace.queryFilter(
    marketplace.filters.Withdrawal,
    blockNumber,
    blockNumber,
  )) {
    addCredit(model, event.args.account, -event.args.amountWei);
    expect(model.expectedCredits.get(event.args.account)).to.equal(0n);
  }
  for (const event of await marketplace.queryFilter(
    marketplace.filters.LicenceGranted,
    blockNumber,
    blockNumber,
  )) {
    if (event.args.kind === LICENCE_KIND.ORDER) {
      expect(model.orderLicences.has(event.args.resourceKey), "licence granted twice").to.equal(
        false,
      );
      model.orderLicences.add(event.args.resourceKey);
    } else {
      model.productLicences.push({
        productKey: event.args.resourceKey,
        wallet: event.args.licensee,
      });
    }
  }
}

/** Every accounting invariant, checked against the current chain state. */
export async function checkInvariants(model: Model, accounts: string[]): Promise<void> {
  const { marketplace, address } = model.fx;
  const balance = await ethers.provider.getBalance(address);
  const locked = await marketplace.totalLockedAmount();
  const deposits = await marketplace.totalDepositsHeld();
  const credits = await marketplace.totalCredits();

  // Invariant 3: never more owed than held; equal unless ETH was forced in.
  expect(balance >= locked + deposits + credits, "solvency").to.equal(true);
  expect(balance, "balance").to.equal(locked + deposits + credits + model.forcedWei);

  // Credits: each account matches the event model, and the total is their sum.
  let sum = 0n;
  for (const account of accounts) {
    const credit = await marketplace.creditOf(account);
    expect(credit, `credit of ${account}`).to.equal(model.expectedCredits.get(account) ?? 0n);
    sum += credit;
  }
  expect(sum, "sum of credits").to.equal(credits);

  let openEscrow = 0n;
  let heldDeposits = 0n;
  for (const orderKey of model.orderKeys) {
    const order = await marketplace.getOrder(orderKey);
    if (order.state === STATE.SETTLED) {
      // Invariant 1: a settled order never changes again. productPublished is the resale
      // bookkeeping flag, which publishCommissionedResellableProduct may set once after settlement.
      const serialized = serialize([...order].map((v, i) => (i === PRODUCT_PUBLISHED ? 0 : v)));
      const first = model.settledRecords.get(orderKey);
      if (first === undefined) model.settledRecords.set(orderKey, serialized);
      else expect(serialized, "settled order changed").to.equal(first);
      expect(order.productPublished).to.equal(model.publishedSources.has(orderKey));
      // Invariant 5: no full refund grants a licence.
      if (order.buyerRefundWei === order.priceWei) expect(order.licenceGranted).to.equal(false);
    } else {
      openEscrow += order.priceWei;
      if (order.state === STATE.DISPUTED) heldDeposits += order.disputeDepositWei;
      expect(order.licenceGranted).to.equal(false);
    }
  }
  expect(openEscrow, "escrow of open orders").to.equal(locked);
  expect(heldDeposits, "deposits of disputed orders").to.equal(deposits);

  // Invariant 5: a granted licence is never erased.
  for (const orderKey of model.orderLicences) {
    const order = await marketplace.getOrder(orderKey);
    expect(await marketplace.walletHasLicenceForOrder(orderKey, order.buyer)).to.equal(true);
  }
  for (const { productKey, wallet } of model.productLicences) {
    expect(await marketplace.walletHasLicenceForProduct(productKey, wallet)).to.equal(true);
  }
}
