import { Contract, Interface, isError } from "ethers";
import { MARKETPLACE_ABI } from "@group4/shared/abi/marketplace-abi";
import type { FreelanceMarketplace } from "@group4/shared/abi/FreelanceMarketplace";
import { requireConfig } from "@/shared/config/runtime-config";
import { getSigner, readProvider } from "./wallet";

export type Marketplace = FreelanceMarketplace;

const abi = new Interface(MARKETPLACE_ABI);

// views, simulations, receipts
export function readContract(): Marketplace {
  // methods built from ABI at runtime
  return new Contract(
    requireConfig().contractAddress,
    MARKETPLACE_ABI,
    readProvider()
  ) as unknown as Marketplace;
}

export async function writeContract(): Promise<Marketplace> {
  const signer = await getSigner();
  // same as above
  return new Contract(requireConfig().contractAddress, MARKETPLACE_ABI, signer) as unknown as Marketplace;
}

const REVERT_TEXT: Readonly<Record<string, string>> = {
  DeploymentMismatch: "These terms were signed for another deployment.",
  TermsConfigMismatch: "The fee, deposit, or treasury in these terms does not match the contract.",
  ArbitratorNotApproved: "The named arbitrator is not on the approved list.",
  LicenceTemplateMismatch: "The licence template in these terms is not the deployment's template.",
  DurationOutOfRange: "A duration in these terms is outside the allowed range.",
  InvalidPrice: "The price is not valid.",
  InvalidParties: "Buyer and seller must be two different accounts.",
  ReservedAccount: "Arbitrator and treasury accounts cannot trade.",
  OfferNotYetValid: "This offer is not valid yet.",
  OfferExpired: "This offer has expired.",
  InvalidFundingWindow: "The funding window of this offer is not valid.",
  OrderIsInvalidated: "This offer was cancelled on-chain and can no longer be funded.",
  OrderAlreadyFunded: "This order is already funded.",
  WrongValue: "The amount sent is not the exact amount required.",
  InvalidBuyerSignature: "The buyer's signature does not match these terms.",
  InvalidSellerSignature: "The seller's signature does not match these terms.",
  ECDSAInvalidSignature: "The signature is not valid. Sign the terms again.",
  NotBuyer: "Only the buyer of this order can do this.",
  NotSeller: "Only the seller of this order can do this.",
  NotOrderParty: "Only a party of this order can do this.",
  NotArbitrator: "Only the arbitrator named in this order can do this.",
  NotCreator: "Only the creator of this product can do this.",
  WrongOrderState: "The order is not in the state this action needs. It may have changed; reload the page.",
  DeadlinePassed: "The deadline for this action has passed.",
  DeadlineNotPassed: "This is available only after the deadline.",
  InvalidAllocation: "This split of the escrow is not allowed.",
  NothingToWithdraw: "There is no credit to withdraw.",
  TransferFailed: "The recipient address refused the payment.",
  FailedCall: "The recipient address refused the payment.",
  ProductAlreadyExists: "This product is already published.",
  ProductNotFound: "This product does not exist on-chain.",
  ProductInactive: "This product is not for sale right now.",
  PriceMismatch: "The price changed since this page was loaded. Reload and check the new price.",
  SelfPurchase: "You cannot buy your own product.",
  AlreadyLicensed: "You already hold a licence for this product.",
  SourceOrderNotAllowed: "A ready-made product cannot name a source order.",
  SourceNotEligible: "This order does not allow resale, or was not settled with a licence.",
  SourceAlreadyPublished: "A product was already published from this order.",
  SourceHashMismatch: "The product file is not the file delivered in the source order.",
  ZeroAddress: "An address is missing.",
  ZeroHash: "A required hash is missing.",
  IsEmptyHash: "A required hash is missing.",
  IsEmptyAddress: "An address is missing.",
  IsReserved: "This file belongs to an exclusive order and cannot be sold again.",
  IsAlreadyPublished: "This file is already published as a product.",
  IsResellable: "This file was delivered with resale rights and cannot be sold exclusively.",
};

function revertData(error: unknown): string | null {
  if (isError(error, "CALL_EXCEPTION") && typeof error.data === "string") return error.data;
  if (typeof error === "object" && error !== null && "data" in error && typeof error.data === "string")
    return error.data;
  return null;
}

// custom error name of a contract revert, or null
export function revertErrorName(error: unknown): string | null {
  const data = revertData(error);
  if (data === null || data === "0x") return null;
  try {
    return abi.parseError(data)?.name ?? null;
  } catch {
    return null;
  }
}

export function describeRevert(error: unknown): string {
  const data = revertData(error);
  if (data !== null && data !== "0x") {
    try {
      const parsed = abi.parseError(data);
      if (parsed !== null)
        return REVERT_TEXT[parsed.name] ?? `The contract refused this call (${parsed.name}).`;
    } catch {
      // not one of this contract's errors
    }
  }
  if (isError(error, "INSUFFICIENT_FUNDS"))
    return "This account does not hold enough ETH for the amount plus gas.";
  if (isError(error, "CALL_EXCEPTION") && error.reason !== null)
    return `The contract refused this call: ${error.reason}`;
  return "The contract refused this call.";
}
