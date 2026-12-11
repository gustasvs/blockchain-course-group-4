import { CHAIN_ORDER_STATES, SETTLEMENT_OUTCOMES } from "@group4/shared";
import type { OrderTermsJson } from "@group4/shared";
import { readContract, readProvider } from "@/shared/chain";

// amounts as base-10 strings
export interface ChainOrderView {
  state: string;
  outcome: string;
  buyer: string;
  seller: string;
  arbitrator: string;
  priceWei: string;
  buyerRefundWei: string;
  licenceGranted: boolean;
  fundedAt: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  arbitrationDeadline: number;
  contentHash: string;
  manifestHash: string;
  reasonHash: string;
  resolutionHash: string;
}

export interface ChainRecordView {
  block: number;
  order: ChainOrderView;
  // EIP712 digest of printed terms
  digest: string;
  deploymentId: string;
  templateHashes: { exclusive: string; nonExclusive: string };
  invalidated: boolean;
  // null if node doesn't know it
  receipts: Record<string, { ok: boolean; blockNumber: number } | null>;
}

// bypasses the api on purpose
export async function readChainRecord(
  orderKey: string,
  terms: OrderTermsJson,
  txHashes: string[]
): Promise<ChainRecordView> {
  const contract = readContract();
  const provider = readProvider();
  const [block, raw, digest, config, invalidated] = await Promise.all([
    provider.getBlockNumber(),
    contract.getOrder(orderKey),
    contract.calculateOrderTermsHashForSigning(terms),
    contract.getConfig(),
    contract.isInvalidated(orderKey),
  ]);
  const receipts: ChainRecordView["receipts"] = {};
  await Promise.all(
    txHashes.map(async (hash) => {
      const receipt = await provider.getTransactionReceipt(hash);
      receipts[hash] =
        receipt === null ? null : { ok: receipt.status === 1, blockNumber: receipt.blockNumber };
    })
  );
  return {
    block,
    order: {
      state: CHAIN_ORDER_STATES[Number(raw.state)] ?? `UNKNOWN(${raw.state})`,
      outcome: SETTLEMENT_OUTCOMES[Number(raw.outcome)] ?? `UNKNOWN(${raw.outcome})`,
      buyer: raw.buyer.toLowerCase(),
      seller: raw.seller.toLowerCase(),
      arbitrator: raw.arbitrator.toLowerCase(),
      priceWei: raw.priceWei.toString(),
      buyerRefundWei: raw.buyerRefundWei.toString(),
      licenceGranted: raw.licenceGranted,
      fundedAt: Number(raw.fundedAt),
      deliveryDeadline: Number(raw.deliveryDeadline),
      reviewDeadline: Number(raw.reviewDeadline),
      arbitrationDeadline: Number(raw.arbitrationDeadline),
      contentHash: raw.contentHash.toLowerCase(),
      manifestHash: raw.manifestHash.toLowerCase(),
      reasonHash: raw.reasonHash.toLowerCase(),
      resolutionHash: raw.resolutionHash.toLowerCase(),
    },
    digest: digest.toLowerCase(),
    deploymentId: config.deploymentId.toLowerCase(),
    templateHashes: {
      exclusive: config.exclusiveTemplateHash.toLowerCase(),
      nonExclusive: config.nonExclusiveTemplateHash.toLowerCase(),
    },
    invalidated,
    receipts,
  };
}
