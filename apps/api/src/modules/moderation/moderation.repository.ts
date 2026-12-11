import type { ModerationActionKind, ReportCategory, ReportStatus, ReportTargetType } from "@group4/shared";
import type { Db } from "../../db/client.ts";
import { many, one } from "../../db/client.ts";
import type { Cursor } from "../../http/pagination.ts";

export interface ReportRow {
  id: string;
  reporter_wallet: string | null;
  target_type: ReportTargetType;
  target_id: string;
  category: ReportCategory;
  reason: string;
  status: ReportStatus;
  created_at: Date;
}

export async function insertReport(
  db: Db,
  r: {
    id: string;
    deploymentId: string;
    reporter: string | null;
    targetType: ReportTargetType;
    targetId: string;
    category: ReportCategory;
    reason: string;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO reports (id, deployment_id, reporter_wallet, target_type, target_id, category, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [r.id, r.deploymentId, r.reporter, r.targetType, r.targetId, r.category, r.reason]
  );
}

export function findReport(db: Db, deploymentId: string, id: string): Promise<ReportRow | null> {
  return one<ReportRow>(db, "SELECT * FROM reports WHERE deployment_id = $1 AND id = $2", [deploymentId, id]);
}

export function listReports(
  db: Db,
  deploymentId: string,
  cursor: Cursor | null,
  limit: number
): Promise<ReportRow[]> {
  const values: unknown[] = [deploymentId];
  let page = "";
  if (cursor !== null) {
    values.push(cursor.createdAt, cursor.id);
    page = "AND (created_at, id) < ($2::timestamptz, $3::uuid)";
  }
  values.push(limit + 1);
  return many<ReportRow>(
    db,
    `SELECT * FROM reports WHERE deployment_id = $1 ${page} ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
    values
  );
}

export async function markActioned(db: Db, id: string): Promise<void> {
  await db.query("UPDATE reports SET status = 'ACTIONED' WHERE id = $1", [id]);
}

export interface ActionRow {
  id: string;
  actor_wallet: string;
  target_type: ReportTargetType;
  target_id: string;
  action: ModerationActionKind;
  reason: string;
  report_id: string | null;
  created_at: Date;
}

// append-only log
export async function insertAction(
  db: Db,
  a: {
    id: string;
    deploymentId: string;
    actor: string;
    targetType: ReportTargetType;
    targetId: string;
    action: ModerationActionKind;
    reason: string;
    reportId: string | null;
  }
): Promise<ActionRow> {
  const result = await db.query<ActionRow>(
    `INSERT INTO moderation_actions (id, deployment_id, actor_wallet, target_type, target_id, action, reason, report_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [a.id, a.deploymentId, a.actor, a.targetType, a.targetId, a.action, a.reason, a.reportId]
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error("Moderation action missing after insert");
  return row;
}

export function listActions(
  db: Db,
  deploymentId: string,
  cursor: Cursor | null,
  limit: number
): Promise<ActionRow[]> {
  const values: unknown[] = [deploymentId];
  let page = "";
  if (cursor !== null) {
    values.push(cursor.createdAt, cursor.id);
    page = "AND (created_at, id) < ($2::timestamptz, $3::uuid)";
  }
  values.push(limit + 1);
  return many<ActionRow>(
    db,
    `SELECT * FROM moderation_actions WHERE deployment_id = $1 ${page} ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
    values
  );
}
