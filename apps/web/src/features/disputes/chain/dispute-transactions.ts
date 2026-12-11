import type { TransactionRequest } from "@/shared/chain";

export function openDisputeTransaction(
  expectedWallet: string | null,
  orderKey: string,
  reasonHash: string,
  depositWei: bigint
): TransactionRequest {
  return {
    label: "Open the dispute",
    expectedWallet,
    simulate: (contract) => contract.openComplaint.staticCall(orderKey, reasonHash, { value: depositWei }),
    send: (contract) => contract.openComplaint(orderKey, reasonHash, { value: depositWei }),
  };
}

export function resolveDisputeTransaction(
  expectedWallet: string | null,
  orderKey: string,
  buyerRefundWei: bigint,
  grantLicence: boolean,
  resolutionHash: string
): TransactionRequest {
  return {
    label: "Resolve the dispute",
    expectedWallet,
    simulate: (contract) =>
      contract.arbitratorDecides.staticCall(orderKey, buyerRefundWei, grantLicence, resolutionHash),
    send: (contract) => contract.arbitratorDecides(orderKey, buyerRefundWei, grantLicence, resolutionHash),
  };
}

export function claimArbitrationTimeoutTransaction(
  expectedWallet: string | null,
  orderKey: string
): TransactionRequest {
  return {
    label: "Claim the arbitration timeout",
    expectedWallet,
    simulate: (contract) => contract.refundBuyerAfterArbitratorMissedDeadline.staticCall(orderKey),
    send: (contract) => contract.refundBuyerAfterArbitratorMissedDeadline(orderKey),
  };
}
