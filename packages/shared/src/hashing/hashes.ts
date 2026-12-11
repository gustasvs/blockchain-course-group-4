import { AbiCoder, concat, keccak256, toUtf8Bytes } from "ethers";
import { canonicalize } from "./canonical-json.ts";
import type { CanonicalValue } from "./canonical-json.ts";

const coder = AbiCoder.defaultAbiCoder();

export function hashCanonicalText(canonical: string): string {
  return keccak256(toUtf8Bytes(canonical));
}

export function canonicalAndHash(value: CanonicalValue): { canonical: string; hash: string } {
  const canonical = canonicalize(value);
  return { canonical, hash: hashCanonicalText(canonical) };
}

export function computeOrderKey(
  deploymentId: string,
  buyer: string,
  seller: string,
  requestId: string
): string {
  return keccak256(
    coder.encode(["bytes32", "address", "address", "bytes32"], [deploymentId, buyer, seller, requestId])
  );
}

export function calculateProductKey(creator: string, productId: string): string {
  return keccak256(coder.encode(["address", "bytes32"], [creator, productId]));
}

// buyer hash first, then seller
export function combinePartyDetailsHashes(buyerHash: string, sellerHash: string): string {
  return keccak256(concat([buyerHash, sellerHash]));
}

export function sha256ToBytes32(hexDigest: string): string {
  const clean = hexDigest.startsWith("0x") ? hexDigest.slice(2) : hexDigest;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error("Not a SHA-256 digest");
  return `0x${clean.toLowerCase()}`;
}
