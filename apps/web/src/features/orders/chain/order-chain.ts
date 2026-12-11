import type { OrderDto, SigningPayloadDto } from "@group4/shared";
import { signTypedData } from "@/shared/chain";
import type { TransactionRequest } from "@/shared/chain";

// exact EIP712 terms the server stored
export function signOfferTerms(payload: SigningPayloadDto): Promise<string> {
  const { domain, types, message } = payload.typedData;
  return signTypedData({ domain, types, message: { ...message } });
}

export function fundOrderTx(
  payload: SigningPayloadDto,
  buyerSignature: string,
  sellerSignature: string,
  wallet: string | null
): TransactionRequest {
  const terms = payload.typedData.message;
  const value = BigInt(terms.priceWei);
  return {
    label: "Fund the order",
    expectedWallet: wallet,
    simulate: (contract) => contract.payIntoEscrowAndStartOrder.staticCall(terms, buyerSignature, sellerSignature, { value }),
    send: (contract) => contract.payIntoEscrowAndStartOrder(terms, buyerSignature, sellerSignature, { value }),
  };
}

export function invalidateOrderTx(order: OrderDto, wallet: string | null): TransactionRequest {
  const args = [order.requestId, order.buyerWallet, order.sellerWallet] as const;
  return {
    label: "Cancel the offer on-chain",
    expectedWallet: wallet,
    simulate: (contract) => contract.cancelUnpaidOffer.staticCall(...args),
    send: (contract) => contract.cancelUnpaidOffer(...args),
  };
}

export function submitDeliveryTx(
  order: OrderDto,
  contentHash: string,
  manifestHash: string,
  wallet: string | null
): TransactionRequest {
  return {
    label: "Submit the delivery",
    expectedWallet: wallet,
    simulate: (contract) => contract.submitDelivery.staticCall(order.orderKey, contentHash, manifestHash),
    send: (contract) => contract.submitDelivery(order.orderKey, contentHash, manifestHash),
  };
}

export function acceptDeliveryTx(order: OrderDto, wallet: string | null): TransactionRequest {
  return {
    label: "Accept the delivery",
    expectedWallet: wallet,
    simulate: (contract) => contract.acceptDelivery.staticCall(order.orderKey),
    send: (contract) => contract.acceptDelivery(order.orderKey),
  };
}

export function claimNonDeliveryTx(order: OrderDto, wallet: string | null): TransactionRequest {
  return {
    label: "Claim the non-delivery refund",
    expectedWallet: wallet,
    simulate: (contract) => contract.refundBuyerAfterMissedDeadline.staticCall(order.orderKey),
    send: (contract) => contract.refundBuyerAfterMissedDeadline(order.orderKey),
  };
}

export function settleAfterReviewTx(order: OrderDto, wallet: string | null): TransactionRequest {
  return {
    label: "Settle after the review deadline",
    expectedWallet: wallet,
    simulate: (contract) => contract.autoAcceptAfterReviewDeadline.staticCall(order.orderKey),
    send: (contract) => contract.autoAcceptAfterReviewDeadline(order.orderKey),
  };
}
