import type { FinalizeProductDto } from "@group4/shared";
import { readContract, revertErrorName } from "@/shared/chain";
import type { TransactionRequest } from "@/shared/chain";

// page adds label and wallet
export type ContractCall = Pick<TransactionRequest, "simulate" | "send">;

export interface LiveProduct {
  creator: string;
  active: boolean;
  priceWei: bigint;
}

// null when not published on-chain
export async function readLiveProduct(productKey: string): Promise<LiveProduct | null> {
  let product;
  try {
    product = await readContract().getProduct(productKey);
  } catch (error) {
    if (revertErrorName(error) === "ProductNotFound") return null;
    throw error;
  }
  return {
    creator: product.creator.toLowerCase(),
    active: product.active,
    priceWei: product.priceWei,
  };
}

export async function readHasLicence(productKey: string, wallet: string): Promise<boolean> {
  return readContract().walletHasLicenceForProduct(productKey, wallet);
}

// changed price reverts with PriceMismatch
export function buyProductCall(productKey: string, expectedPriceWei: bigint): ContractCall {
  return {
    simulate: (contract) =>
      contract.buyProduct.staticCall(productKey, expectedPriceWei, { value: expectedPriceWei }),
    send: (contract) => contract.buyProduct(productKey, expectedPriceWei, { value: expectedPriceWei }),
  };
}

export function publishProductCall(finalized: FinalizeProductDto): ContractCall {
  const { terms, sourceOrderKey } = finalized;
  if (sourceOrderKey === null) {
    return {
      simulate: (contract) => contract.publishReadyProduct.staticCall(terms),
      send: (contract) => contract.publishReadyProduct(terms),
    };
  }
  return {
    simulate: (contract) => contract.publishCommissionedResellableProduct.staticCall(sourceOrderKey, terms),
    send: (contract) => contract.publishCommissionedResellableProduct(sourceOrderKey, terms),
  };
}

export function setPriceCall(productKey: string, newPriceWei: bigint): ContractCall {
  return {
    simulate: (contract) => contract.setProductPrice.staticCall(productKey, newPriceWei),
    send: (contract) => contract.setProductPrice(productKey, newPriceWei),
  };
}

export function setActiveCall(productKey: string, active: boolean): ContractCall {
  return {
    simulate: (contract) => contract.setProductActive.staticCall(productKey, active),
    send: (contract) => contract.setProductActive(productKey, active),
  };
}
