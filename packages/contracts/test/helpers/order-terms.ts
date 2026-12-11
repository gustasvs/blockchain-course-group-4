import {
  DISPUTE_DEPOSIT_BPS,
  DURATION_DEFAULTS,
  EXCLUSIVE_TEMPLATE,
  FEE_BPS,
  NON_EXCLUSIVE_TEMPLATE,
  ORDER_TERMS_TYPES,
  computeOrderKey,
  type TypedDataDomainJson,
} from "@group4/shared";
import type { ContractTransactionResponse } from "ethers";
import { networkHelpers, type Signer } from "./connection.ts";
import { MODE, randomHash } from "./constants.ts";
import type { Fixture } from "./fixture.ts";

/** OrderTerms with native types, accepted both by signTypedData and by the contract call. */
export interface OrderTerms {
  deploymentId: string;
  requestId: string;
  buyer: string;
  seller: string;
  briefHash: string;
  partyDetailsHash: string;
  licenceMode: bigint;
  licenceTemplateHash: string;
  priceWei: bigint;
  deliveryDuration: bigint;
  reviewDuration: bigint;
  arbitrationDuration: bigint;
  offerCreatedAt: bigint;
  fundingExpiry: bigint;
  arbitrator: string;
  treasury: string;
  feeBps: bigint;
  disputeDepositBps: bigint;
}

export const DEFAULT_PRICE = 10n ** 18n;

export function templateForMode(mode: bigint): string {
  return mode === MODE.EXCLUSIVE ? EXCLUSIVE_TEMPLATE.hash : NON_EXCLUSIVE_TEMPLATE.hash;
}

/**
 * Valid terms between the fixture buyer and seller, named arbitrator2, created at the latest
 * block time. A licenceMode override also picks the matching template unless one is given.
 */
export async function buildOrderTerms(
  fx: Fixture,
  overrides: Partial<OrderTerms> = {},
): Promise<OrderTerms> {
  const now = BigInt(await networkHelpers.time.latest());
  const licenceMode = overrides.licenceMode ?? MODE.EXCLUSIVE;
  const offerCreatedAt = overrides.offerCreatedAt ?? now;
  return {
    deploymentId: fx.deploymentId,
    requestId: randomHash(),
    buyer: fx.buyer.address,
    seller: fx.seller.address,
    briefHash: randomHash(),
    partyDetailsHash: randomHash(),
    licenceMode,
    licenceTemplateHash: templateForMode(licenceMode),
    priceWei: DEFAULT_PRICE,
    deliveryDuration: BigInt(DURATION_DEFAULTS.deliverySeconds),
    reviewDuration: BigInt(DURATION_DEFAULTS.reviewSeconds),
    arbitrationDuration: BigInt(DURATION_DEFAULTS.arbitrationSeconds),
    offerCreatedAt,
    fundingExpiry: offerCreatedAt + BigInt(DURATION_DEFAULTS.fundingWindowSeconds),
    arbitrator: fx.arbitrator2.address,
    treasury: fx.admin.address,
    feeBps: BigInt(FEE_BPS),
    disputeDepositBps: BigInt(DISPUTE_DEPOSIT_BPS),
    ...overrides,
  };
}

export async function signTerms(
  signer: Signer,
  terms: OrderTerms,
  domain: TypedDataDomainJson,
): Promise<string> {
  return signer.signTypedData(domain, ORDER_TERMS_TYPES, terms);
}

export interface SignedTerms {
  terms: OrderTerms;
  buyerSignature: string;
  sellerSignature: string;
}

/** Both fixture parties sign the same terms for the fixture contract. */
export async function signByParties(
  fx: Fixture,
  terms: OrderTerms,
  buyerSigner: Signer = fx.buyer,
  sellerSigner: Signer = fx.seller,
): Promise<SignedTerms> {
  return {
    terms,
    buyerSignature: await signTerms(buyerSigner, terms, fx.domain),
    sellerSignature: await signTerms(sellerSigner, terms, fx.domain),
  };
}

export function orderKeyOf(terms: OrderTerms): string {
  return computeOrderKey(terms.deploymentId, terms.buyer, terms.seller, terms.requestId);
}

/** Sends fundOrder from `from` (the buyer by default) with value equal to the price. */
export async function sendFund(
  fx: Fixture,
  signed: SignedTerms,
  from: Signer = fx.buyer,
  value: bigint = signed.terms.priceWei,
): Promise<ContractTransactionResponse> {
  return fx.marketplace
    .connect(from)
    .payIntoEscrowAndStartOrder(signed.terms, signed.buyerSignature, signed.sellerSignature, { value });
}
