import {
  disputeDepositOf,
  feeOf,
  LICENCE_MODES,
  ORDER_TERMS_TYPES,
  PLATFORM_CONTACT_EMAIL,
  templateForMode,
} from "@group4/shared";
import type { AgreementRecordDto, LegalIdentity, PartyRecordDto } from "@group4/shared";
import type { AppContext } from "../../context.ts";
import { errors } from "../../http/errors.ts";
import type { AuthContext } from "../../http/middleware/request-context.ts";
import { domainOf, offerRecordForOrder } from "../offers/offers.service.ts";
import { loadPartyOrder, orderEvents } from "../orders/orders.service.ts";
import { displayNames } from "../profiles/profiles.service.ts";

const FALLBACK =
  "If the buyer opens a dispute and the named arbitrator does not decide before the arbitration deadline, " +
  "anyone may claim the timeout: the buyer is refunded the full price and the dispute deposit, and no licence is granted.";

const VERIFICATION: readonly string[] = [
  "Order key: keccak256(abi.encode(deploymentId, buyer, seller, requestId)). Call computeOrderKey on the contract with these four values and compare.",
  "Typed data digest: call calculateOrderTermsHashForSigning(terms) on the contract with the message printed above, or hash the typed data with any EIP-712 tool. The result must equal the digest printed here.",
  "Signatures: recover the signer of each signature over the digest (EIP-712, ECDSA). The buyer signature must recover the buyer wallet and the seller signature the seller wallet.",
  "Brief hash: keccak256 of the exact brief document printed above, as UTF-8 bytes, written as 0x plus 64 hex digits. It must equal briefHash in the signed message.",
  "Party details: keccak256 of each party's details document, as UTF-8 bytes, gives that party's details hash. keccak256(abi.encode(buyerDetailsHash, sellerDetailsHash)) must equal partyDetailsHash in the signed message.",
  "Licence template: keccak256 of the template text printed above, as UTF-8 bytes, must equal licenceTemplateHash in the signed message.",
  "Chain state: call getOrder(orderKey) on the contract at the address and chain ID above. State, deadlines, content hash, manifest hash, reason hash, resolution hash, and outcome must equal this record.",
  "Transactions: look up each transaction hash on the same chain and read its event log. Delivered file: SHA-256 of the downloaded final file must equal the content hash.",
];

function parseDetails(canonical: string): LegalIdentity {
  const doc = JSON.parse(canonical) as { legalName: string; country: string; contactEmail: string };
  return { legalName: doc.legalName, country: doc.country, contactEmail: doc.contactEmail };
}

function party(wallet: string, hash: string, canonical: string, visible: boolean): PartyRecordDto {
  return {
    wallet,
    detailsHash: hash,
    details: visible ? parseDetails(canonical) : null,
    detailsCanonical: visible ? canonical : null,
  };
}

const orNull = <T>(present: boolean, value: T): T | null => (present ? value : null);

// other party's details only after DisputeOpened
export async function buildRecord(
  ctx: AppContext,
  auth: AuthContext,
  orderId: string
): Promise<AgreementRecordDto> {
  const { row, role } = await loadPartyOrder(ctx, ctx.db, auth.wallet, orderId);
  const record = await offerRecordForOrder(ctx.db, row.id);
  const buyerSignature = record?.signatures.find((s) => s.role === "BUYER")?.signature;
  const sellerSignature = record?.signatures.find((s) => s.role === "SELLER")?.signature;
  if (
    record === null ||
    buyerSignature === undefined ||
    sellerSignature === undefined ||
    row.brief_canonical === null ||
    row.brief_hash === null
  ) {
    throw errors.conflict(
      "The agreement record exists once both parties have signed the offer",
      "ORDER_STATE_CONFLICT"
    );
  }
  const { offer } = record;
  const terms = offer.terms;

  // 503 on failure, no projection fallback
  const head = await ctx.chain.head();
  const chain = await ctx.chain.order(row.order_key);
  const funded = chain.state !== "NONE";

  const released = row.dispute_opened;
  const mode = LICENCE_MODES[terms.licenceMode];
  if (mode === undefined) throw new Error("Stored offer has an unknown licence mode");
  const template = templateForMode(mode);
  const price = BigInt(terms.priceWei);
  const nameOf = await displayNames(ctx, [terms.arbitrator]);
  const events = await orderEvents(ctx, ctx.db, row.order_key);
  const brief = JSON.parse(row.brief_canonical) as { brief: string };
  const settled = chain.state === "SETTLED";

  return {
    generatedAt: new Date().toISOString(),
    reflectsBlock: head,
    deployment: {
      deploymentId: ctx.manifest.deploymentId,
      chainId: ctx.manifest.chainId,
      contractAddress: ctx.manifest.contractAddress,
    },
    orderId: row.id,
    orderKey: row.order_key,
    requestId: row.request_id,
    reader: role === "BUYER" ? "BUYER" : "SELLER",
    buyer: party(
      row.buyer_wallet,
      offer.buyer_details_hash,
      offer.buyer_details_canonical,
      released || role === "BUYER"
    ),
    seller: party(
      row.seller_wallet,
      offer.seller_details_hash,
      offer.seller_details_canonical,
      released || role === "SELLER"
    ),
    partyDetailsHash: offer.party_details_hash,
    detailsReleased: released,
    brief: { canonical: row.brief_canonical, hash: row.brief_hash, text: brief.brief },
    price: {
      priceWei: price.toString(),
      feeBps: terms.feeBps,
      feeWei: feeOf(price).toString(),
      disputeDepositBps: terms.disputeDepositBps,
      disputeDepositWei: disputeDepositOf(price).toString(),
    },
    licence: {
      mode,
      templateVersion: template.version,
      templateHash: terms.licenceTemplateHash,
      templateText: template.text,
    },
    durations: {
      deliverySeconds: Number(terms.deliveryDuration),
      reviewSeconds: Number(terms.reviewDuration),
      arbitrationSeconds: Number(terms.arbitrationDuration),
    },
    offer: { createdAt: Number(terms.offerCreatedAt), fundingExpiry: Number(terms.fundingExpiry) },
    arbitrator: { wallet: terms.arbitrator, displayName: nameOf(terms.arbitrator) },
    timeoutFallback: FALLBACK,
    typedData: {
      domain: domainOf(ctx),
      types: ORDER_TERMS_TYPES,
      message: terms,
      digest: offer.offer_hash,
    },
    signatures: { buyer: buyerSignature, seller: sellerSignature },
    chain: {
      state: chain.state,
      fundedAt: orNull(funded, chain.fundedAt),
      deliveryDeadline: orNull(funded, chain.deliveryDeadline),
      reviewDeadline: orNull(chain.reviewDeadline > 0, chain.reviewDeadline),
      arbitrationDeadline: orNull(chain.arbitrationDeadline > 0, chain.arbitrationDeadline),
      contentHash: orNull(chain.reviewDeadline > 0, chain.contentHash),
      manifestHash: orNull(chain.reviewDeadline > 0, chain.manifestHash),
      reasonHash: orNull(chain.arbitrationDeadline > 0, chain.reasonHash),
      resolutionHash: orNull(settled && chain.outcome === "ARBITRATED", chain.resolutionHash),
      outcome: orNull(settled, chain.outcome),
      buyerRefundWei: orNull(settled, chain.buyerRefundWei.toString()),
      licenceGranted: chain.licenceGranted,
    },
    transactions: events.map((event) => ({
      event: event.name,
      txHash: event.tx_hash,
      blockNumber: event.block_number,
      blockTime: event.block_time,
    })),
    verification: [...VERIFICATION],
    contactEmail: PLATFORM_CONTACT_EMAIL,
  };
}
