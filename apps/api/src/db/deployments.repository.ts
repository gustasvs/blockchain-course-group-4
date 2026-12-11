import type { DeploymentManifest } from "../config/manifest.ts";
import type { Db } from "./client.ts";
import { one } from "./client.ts";

export interface DeploymentRow {
  deployment_id: string;
  active: boolean;
  chain_id: number;
  contract_address: string;
  deployment_block: number;
  cursor_block: number;
  cursor_block_hash: string;
  cursor_block_time: number;
  halted_reason: string | null;
  key_check: string;
  storage_used_bytes: number;
}

export function findDeployment(db: Db, deploymentId: string): Promise<DeploymentRow | null> {
  return one<DeploymentRow>(db, "SELECT * FROM deployments WHERE deployment_id = $1", [deploymentId]);
}

export function findActiveDeployment(db: Db): Promise<DeploymentRow | null> {
  return one<DeploymentRow>(db, "SELECT * FROM deployments WHERE active");
}

// idempotent
export async function insertDeployment(
  db: Db,
  manifest: DeploymentManifest,
  keyCheck: string,
  // block before the deployment block
  cursor: { number: number; hash: string; timestamp: number }
): Promise<void> {
  await db.query(
    `INSERT INTO deployments
       (deployment_id, manifest, active, chain_id, contract_address, deployment_block,
        cursor_block, cursor_block_hash, cursor_block_time, key_check)
     VALUES ($1, $2, true, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (deployment_id) DO NOTHING`,
    [
      manifest.deploymentId,
      JSON.stringify(manifest),
      manifest.chainId,
      manifest.contractAddress,
      manifest.deploymentBlock,
      cursor.number,
      cursor.hash,
      cursor.timestamp,
      keyCheck,
    ]
  );
}

// cascades to every owned row
export async function deleteAllDeployments(db: Db): Promise<string[]> {
  const result = await db.query<{ deployment_id: string }>("SELECT deployment_id FROM deployments");
  await db.query("TRUNCATE TABLE deployments CASCADE");
  return result.rows.map((row) => row.deployment_id);
}

export async function setHalted(db: Db, deploymentId: string, reason: string | null): Promise<void> {
  await db.query("UPDATE deployments SET halted_reason = $2 WHERE deployment_id = $1", [
    deploymentId,
    reason,
  ]);
}

// atomic, concurrent uploads cannot pass quota
export async function reserveStorage(
  db: Db,
  deploymentId: string,
  bytes: number,
  quota: number
): Promise<boolean> {
  const result = await db.query(
    `UPDATE deployments SET storage_used_bytes = storage_used_bytes + $2
     WHERE deployment_id = $1 AND storage_used_bytes + $2 <= $3`,
    [deploymentId, bytes, quota]
  );
  return result.rowCount === 1;
}

export async function releaseStorage(db: Db, deploymentId: string, bytes: number): Promise<void> {
  await db.query(
    `UPDATE deployments SET storage_used_bytes = GREATEST(storage_used_bytes - $2, 0) WHERE deployment_id = $1`,
    [deploymentId, bytes]
  );
}

export interface CursorUpdate {
  number: number;
  hash: string;
  timestamp: number;
}

export async function advanceCursor(db: Db, deploymentId: string, cursor: CursorUpdate): Promise<void> {
  await db.query(
    `UPDATE deployments SET cursor_block = $2, cursor_block_hash = $3, cursor_block_time = $4
     WHERE deployment_id = $1`,
    [deploymentId, cursor.number, cursor.hash, cursor.timestamp]
  );
}
