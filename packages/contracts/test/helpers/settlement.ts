import { expect } from "chai";
import { ZERO_HASH, feeOf } from "@group4/shared";
import type { ContractTransactionResponse } from "ethers";
import { LICENCE_KIND, ZERO_ADDRESS } from "./constants.ts";
import type { Fixture } from "./fixture.ts";
import type { OrderHandle } from "./order-states.ts";
import { templateForMode } from "./order-terms.ts";

/** Seller credit and fee for a gross seller allocation; the remainder of the fee goes to the seller. */
export function split(
  price: bigint,
  buyerRefundWei: bigint,
): { sellerCredit: bigint; fee: bigint } {
  const gross = price - buyerRefundWei;
  const fee = feeOf(gross);
  return { sellerCredit: gross - fee, fee };
}

export interface ExpectedSettlement {
  outcome: bigint;
  buyerRefundWei: bigint;
  licenceGranted: boolean;
  settledAt: bigint;
  resolutionHash?: string;
  depositRecipient?: string;
  depositWei?: bigint;
}

/** Checks OrderSettled, LicenceGranted (or its absence), and the stored record. */
export async function expectSettlement(
  fx: Fixture,
  order: OrderHandle,
  tx: Promise<ContractTransactionResponse>,
  expected: ExpectedSettlement,
): Promise<void> {
  const price = order.terms.priceWei;
  const { sellerCredit, fee } = split(price, expected.buyerRefundWei);
  await expect(tx)
    .to.emit(fx.marketplace, "OrderSettled")
    .withArgs(
      order.orderKey,
      expected.outcome,
      expected.buyerRefundWei,
      sellerCredit,
      fee,
      expected.licenceGranted,
      expected.resolutionHash ?? ZERO_HASH,
      expected.depositRecipient ?? ZERO_ADDRESS,
      expected.depositWei ?? 0n,
      expected.settledAt,
    );
  if (expected.licenceGranted) {
    await expect(tx)
      .to.emit(fx.marketplace, "LicenceGranted")
      .withArgs(
        order.orderKey,
        order.terms.buyer,
        LICENCE_KIND.ORDER,
        templateForMode(order.terms.licenceMode),
        expected.settledAt,
      );
  } else {
    await expect(tx).not.to.emit(fx.marketplace, "LicenceGranted");
  }

  const record = await fx.marketplace.getOrder(order.orderKey);
  expect(record.outcome).to.equal(expected.outcome);
  expect(record.buyerRefundWei).to.equal(expected.buyerRefundWei);
  expect(record.licenceGranted).to.equal(expected.licenceGranted);
  expect(record.settledAt).to.equal(expected.settledAt);
  expect(record.resolutionHash).to.equal(expected.resolutionHash ?? ZERO_HASH);
  expect(await fx.marketplace.walletHasLicenceForOrder(order.orderKey, order.terms.buyer)).to.equal(
    expected.licenceGranted,
  );
}
