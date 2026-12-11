import { randomUUID } from "node:crypto";
import type { DisputeStatus, LicenceKind, LicenceMode, SettlementOutcome } from "@group4/shared";
import type { Db } from "../db/client.ts";
import { one } from "../db/client.ts";
import type { IndexedEvent } from "./indexed-event.ts";

// false when already applied
export async function insertEvent(
  db: Db,
  deploymentId: string,
  e: IndexedEvent,
  resourceKey: string | null
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO chain_events (deployment_id, tx_hash, log_index, block_number, block_hash, block_time, name, args, resource_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
    [
      deploymentId,
      e.txHash,
      e.logIndex,
      e.blockNumber,
      e.blockHash,
      e.blockTime,
      e.name,
      JSON.stringify(e.args),
      resourceKey,
    ]
  );
  return result.rowCount === 1;
}

export async function addCredit(
  db: Db,
  deploymentId: string,
  wallet: string,
  amountWei: string
): Promise<void> {
  if (amountWei === "0") return;
  await db.query(
    `INSERT INTO credits (deployment_id, wallet, credited_wei) VALUES ($1, $2, $3)
     ON CONFLICT (deployment_id, wallet) DO UPDATE SET credited_wei = credits.credited_wei + EXCLUDED.credited_wei`,
    [deploymentId, wallet, amountWei]
  );
}

export async function addWithdrawal(
  db: Db,
  deploymentId: string,
  wallet: string,
  amountWei: string
): Promise<void> {
  await db.query(
    `INSERT INTO credits (deployment_id, wallet, withdrawn_wei) VALUES ($1, $2, $3)
     ON CONFLICT (deployment_id, wallet) DO UPDATE SET withdrawn_wei = credits.withdrawn_wei + EXCLUDED.withdrawn_wei`,
    [deploymentId, wallet, amountWei]
  );
}

export async function markInvalidated(db: Db, deploymentId: string, orderKey: string): Promise<void> {
  await db.query(
    "UPDATE orders SET invalidated = true, version = version + 1 WHERE deployment_id = $1 AND order_key = $2",
    [deploymentId, orderKey]
  );
}

export interface FundedProjection {
  orderKey: string;
  requestId: string;
  buyer: string;
  seller: string;
  arbitrator: string;
  licenceMode: LicenceMode;
  priceWei: string;
  fundedAt: number;
  deliveryDeadline: number;
  reviewDuration: number;
  arbitrationDuration: number;
}

// unknown orders get a minimal row
export async function projectFunded(db: Db, deploymentId: string, f: FundedProjection): Promise<void> {
  const updated = await db.query(
    `UPDATE orders SET chain_state = 'FUNDED', price_wei = $3, arbitrator_wallet = $4, funded_at = $5, delivery_deadline = $6,
                       review_duration = $7, arbitration_duration = $8, version = version + 1
     WHERE deployment_id = $1 AND order_key = $2`,
    [
      deploymentId,
      f.orderKey,
      f.priceWei,
      f.arbitrator,
      f.fundedAt,
      f.deliveryDeadline,
      f.reviewDuration,
      f.arbitrationDuration,
    ]
  );
  if (updated.rowCount !== 0) return;
  await db.query(
    `INSERT INTO orders (id, deployment_id, request_id, order_key, buyer_wallet, seller_wallet, licence_mode, request_state,
                         metadata_available, expires_at, chain_state, price_wei, arbitrator_wallet, funded_at, delivery_deadline,
                         review_duration, arbitration_duration)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'OFFERED', false, now(), 'FUNDED', $8, $9, $10, $11, $12, $13)
     ON CONFLICT DO NOTHING`,
    [
      randomUUID(),
      deploymentId,
      f.requestId,
      f.orderKey,
      f.buyer,
      f.seller,
      f.licenceMode,
      f.priceWei,
      f.arbitrator,
      f.fundedAt,
      f.deliveryDeadline,
      f.reviewDuration,
      f.arbitrationDuration,
    ]
  );
}

export interface OrderIdentity {
  id: string;
  buyer_wallet: string;
  seller_wallet: string;
}

export function projectDelivery(
  db: Db,
  deploymentId: string,
  orderKey: string,
  d: { contentHash: string; manifestHash: string; reviewDeadline: number }
): Promise<OrderIdentity | null> {
  return one<OrderIdentity>(
    db,
    `UPDATE orders SET chain_state = 'SUBMITTED', content_hash = $3, manifest_hash = $4, review_deadline = $5, version = version + 1
     WHERE deployment_id = $1 AND order_key = $2 RETURNING id, buyer_wallet, seller_wallet`,
    [deploymentId, orderKey, d.contentHash, d.manifestHash, d.reviewDeadline]
  );
}

export function projectDisputeOpened(
  db: Db,
  deploymentId: string,
  orderKey: string,
  d: { reasonHash: string; depositWei: string; arbitrationDeadline: number }
): Promise<OrderIdentity | null> {
  return one<OrderIdentity>(
    db,
    `UPDATE orders SET chain_state = 'DISPUTED', reason_hash = $3, deposit_wei = $4, arbitration_deadline = $5,
                       dispute_opened = true, version = version + 1
     WHERE deployment_id = $1 AND order_key = $2 RETURNING id, buyer_wallet, seller_wallet`,
    [deploymentId, orderKey, d.reasonHash, d.depositWei, d.arbitrationDeadline]
  );
}

// chain hash wins; mismatched draft leaves no reason text
export async function activateDispute(
  db: Db,
  deploymentId: string,
  d: {
    orderId: string;
    opener: string;
    reasonHash: string;
    openedAt: number;
    arbitrationDeadline: number;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO disputes (id, deployment_id, order_id, opener_wallet, reason, reason_canonical, reason_hash, status, opened_at, arbitration_deadline)
     VALUES ($1, $2, $3, $4, NULL, NULL, $5, 'ACTIVE', $6, $7)
     ON CONFLICT (order_id) DO UPDATE SET
       status = 'ACTIVE', opened_at = EXCLUDED.opened_at, arbitration_deadline = EXCLUDED.arbitration_deadline,
       reason = CASE WHEN disputes.reason_hash = EXCLUDED.reason_hash THEN disputes.reason ELSE NULL END,
       reason_canonical = CASE WHEN disputes.reason_hash = EXCLUDED.reason_hash THEN disputes.reason_canonical ELSE NULL END,
       reason_hash = EXCLUDED.reason_hash`,
    [randomUUID(), deploymentId, d.orderId, d.opener, d.reasonHash, d.openedAt, d.arbitrationDeadline]
  );
}

export interface SettledProjection {
  outcome: SettlementOutcome;
  buyerRefundWei: string;
  sellerCreditWei: string;
  feeWei: string;
  licenceGranted: boolean;
  resolutionHash: string;
  depositRecipient: string | null;
  depositWei: string;
  settledAt: number;
}

export function projectSettled(
  db: Db,
  deploymentId: string,
  orderKey: string,
  s: SettledProjection
): Promise<OrderIdentity | null> {
  return one<OrderIdentity>(
    db,
    `UPDATE orders SET chain_state = 'SETTLED', outcome = $3, buyer_refund_wei = $4, seller_credit_wei = $5, fee_wei = $6,
                       licence_granted = $7, resolution_hash = $8, deposit_recipient = $9, deposit_wei = COALESCE(deposit_wei, $10),
                       settled_at = $11, version = version + 1
     WHERE deployment_id = $1 AND order_key = $2 RETURNING id, buyer_wallet, seller_wallet`,
    [
      deploymentId,
      orderKey,
      s.outcome,
      s.buyerRefundWei,
      s.sellerCreditWei,
      s.feeWei,
      s.licenceGranted,
      s.resolutionHash,
      s.depositRecipient,
      s.depositWei,
      s.settledAt,
    ]
  );
}

// unsent draft is abandoned
export async function closeDispute(db: Db, orderId: string, endStatus: DisputeStatus): Promise<void> {
  await db.query(
    `UPDATE disputes SET status = CASE WHEN status = 'ACTIVE' THEN $2 ELSE 'ABANDONED' END
     WHERE order_id = $1 AND status IN ('ACTIVE', 'DRAFT')`,
    [orderId, endStatus]
  );
}

export async function insertLicence(
  db: Db,
  deploymentId: string,
  l: {
    kind: LicenceKind;
    resourceKey: string;
    licensee: string;
    templateHash: string;
    txHash: string;
    grantedAt: number;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO licences (id, deployment_id, kind, resource_key, licensee_wallet, template_hash, tx_hash, granted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
    [randomUUID(), deploymentId, l.kind, l.resourceKey, l.licensee, l.templateHash, l.txHash, l.grantedAt]
  );
}

export interface PublishedProjection {
  productKey: string;
  productId: string;
  creator: string;
  sourceOrderKey: string | null;
  contentHash: string;
  previewHash: string;
  manifestHash: string;
  metadataHash: string;
  priceWei: string;
  publishedAt: number;
}

interface SnapshotRow {
  id: string;
  title: string;
  description: string;
  final_file_id: string;
  preview_file_id: string | null;
}

// metadata from snapshot matching on-chain hashes, else unavailable
export async function projectPublished(
  db: Db,
  deploymentId: string,
  p: PublishedProjection
): Promise<{ id: string }> {
  const existing = await one<{ id: string }>(
    db,
    "SELECT id FROM products WHERE deployment_id = $1 AND product_key = $2",
    [deploymentId, p.productKey]
  );
  const chainColumns = [
    p.contentHash,
    p.previewHash,
    p.manifestHash,
    p.metadataHash,
    p.sourceOrderKey,
    p.publishedAt,
    p.priceWei,
  ];
  if (existing === null) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO products (id, deployment_id, creator_wallet, source_type, title, description, price_wei, status,
                             chain_product_id, product_key, metadata_available, active, content_hash, preview_hash,
                             manifest_hash, metadata_hash, source_order_key, published_at)
       VALUES ($1, $2, $3, $4, 'Metadata unavailable', '', $11, 'PUBLISHED', $12, $13, false, true, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        deploymentId,
        p.creator,
        p.sourceOrderKey === null ? "READY" : "COMMISSION",
        ...chainColumns,
        p.productId,
        p.productKey,
      ]
    );
    return { id };
  }
  const snapshot = await one<SnapshotRow>(
    db,
    `SELECT id, title, description, final_file_id, preview_file_id FROM product_snapshots
     WHERE product_id = $1 AND metadata_hash = $2 AND manifest_hash = $3`,
    [existing.id, p.metadataHash, p.manifestHash]
  );
  await db.query(
    `UPDATE products SET status = 'PUBLISHED', active = true, content_hash = $2, preview_hash = $3, manifest_hash = $4,
                         metadata_hash = $5, source_order_key = $6, published_at = $7, price_wei = $8,
                         snapshot_id = $9, metadata_available = $10,
                         title = COALESCE($11, title), description = COALESCE($12, description),
                         final_file_id = $13, preview_file_id = $14, version = version + 1, deleted_at = NULL
     WHERE id = $1`,
    [
      existing.id,
      ...chainColumns,
      snapshot?.id ?? null,
      snapshot !== null,
      snapshot?.title ?? null,
      snapshot?.description ?? null,
      snapshot?.final_file_id ?? null,
      snapshot?.preview_file_id ?? null,
    ]
  );
  if (snapshot !== null) {
    await db.query(
      "UPDATE files SET deleted_at = NULL WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL",
      [[snapshot.final_file_id, snapshot.preview_file_id].filter((v): v is string => v !== null)]
    );
  }
  return existing;
}

export async function markOrderProductPublished(
  db: Db,
  deploymentId: string,
  orderKey: string
): Promise<void> {
  await db.query("UPDATE orders SET product_published = true WHERE deployment_id = $1 AND order_key = $2", [
    deploymentId,
    orderKey,
  ]);
}

// exclusive, someone else's, or unlicensed delivery
export async function repeatsIneligibleDelivery(
  db: Db,
  deploymentId: string,
  contentHash: string,
  creator: string
): Promise<boolean> {
  const row = await one(
    db,
    `SELECT 1 FROM orders WHERE deployment_id = $1 AND content_hash = $2
       AND (licence_mode = 'EXCLUSIVE' OR seller_wallet <> $3 OR chain_state <> 'SETTLED' OR NOT licence_granted) LIMIT 1`,
    [deploymentId, contentHash, creator]
  );
  return row !== null;
}

export async function setProductPrice(
  db: Db,
  deploymentId: string,
  productKey: string,
  priceWei: string
): Promise<void> {
  await db.query(
    "UPDATE products SET price_wei = $3, version = version + 1 WHERE deployment_id = $1 AND product_key = $2",
    [deploymentId, productKey, priceWei]
  );
}

export async function setProductActive(
  db: Db,
  deploymentId: string,
  productKey: string,
  active: boolean
): Promise<void> {
  await db.query(
    "UPDATE products SET active = $3, version = version + 1 WHERE deployment_id = $1 AND product_key = $2",
    [deploymentId, productKey, active]
  );
}

export interface PurchaseProjection {
  productKey: string;
  purchaser: string;
  priceWei: string;
  sellerCreditWei: string;
  feeWei: string;
  txHash: string;
  logIndex: number;
  purchasedAt: number;
}

// returns creator, who gets the seller credit
export async function insertPurchase(
  db: Db,
  deploymentId: string,
  p: PurchaseProjection
): Promise<string | null> {
  await db.query(
    `INSERT INTO purchases (id, deployment_id, product_key, purchaser_wallet, price_wei, seller_credit_wei, fee_wei, tx_hash, log_index, purchased_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
    [
      randomUUID(),
      deploymentId,
      p.productKey,
      p.purchaser,
      p.priceWei,
      p.sellerCreditWei,
      p.feeWei,
      p.txHash,
      p.logIndex,
      p.purchasedAt,
    ]
  );
  const product = await one<{ creator_wallet: string }>(
    db,
    "SELECT creator_wallet FROM products WHERE deployment_id = $1 AND product_key = $2",
    [deploymentId, p.productKey]
  );
  return product?.creator_wallet ?? null;
}
