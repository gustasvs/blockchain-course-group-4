import { randomUUID } from "node:crypto";
import type {
  CreateReportRequest,
  ModerationActionDto,
  ModerationActionLogEntryDto,
  ModerationActionRequest,
  Page,
  ReportDto,
} from "@group4/shared";
import type { AppContext } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { errors } from "../../http/errors.ts";
import type { AuthContext } from "../../http/middleware/request-context.ts";
import { decodeCursor, toPage } from "../../http/pagination.ts";
import { getListing, listingTitles, setListingHidden } from "../listings/listings.service.ts";
import { displayNames } from "../profiles/profiles.service.ts";
import { productTitles, reportableProduct, setProductHidden } from "../products/products.service.ts";
import * as repo from "./moderation.repository.ts";

// no dispute or file power
function requireModerator(auth: AuthContext): void {
  if (!auth.isModerator) throw errors.forbidden("This action needs the moderator permission");
}

// hidden or private targets look absent
export async function createReport(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  input: CreateReportRequest
): Promise<{ id: string }> {
  if (input.targetType === "LISTING") await getListing(ctx, null, input.targetId);
  else if (!(await reportableProduct(ctx, input.targetId))) throw errors.notFound("No such public product");
  const id = randomUUID();
  await repo.insertReport(tx, {
    id,
    deploymentId: ctx.manifest.deploymentId,
    reporter: auth.wallet,
    targetType: input.targetType,
    targetId: input.targetId,
    category: input.category,
    reason: input.reason,
  });
  return { id };
}

// title only, no private content
export async function listReports(
  ctx: AppContext,
  auth: AuthContext,
  query: { cursor?: string | undefined; limit: number }
): Promise<Page<ReportDto>> {
  requireModerator(auth);
  const rows = await repo.listReports(
    ctx.db,
    ctx.manifest.deploymentId,
    decodeCursor(query.cursor),
    query.limit
  );
  const listings = await listingTitles(
    ctx,
    rows.filter((r) => r.target_type === "LISTING").map((r) => r.target_id)
  );
  const products = await productTitles(
    ctx,
    rows.filter((r) => r.target_type === "PRODUCT").map((r) => r.target_id)
  );
  return toPage(rows, query.limit, ctx.sync.indexedBlock, (row) => {
    const target = (row.target_type === "LISTING" ? listings : products).get(row.target_id);
    return {
      id: row.id,
      reporterWallet: row.reporter_wallet,
      targetType: row.target_type,
      targetId: row.target_id,
      targetTitle: target?.title ?? "(removed)",
      targetHidden: target?.hidden ?? false,
      category: row.category,
      reason: row.reason,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    };
  });
}

export async function listActions(
  ctx: AppContext,
  auth: AuthContext,
  query: { cursor?: string | undefined; limit: number }
): Promise<Page<ModerationActionLogEntryDto>> {
  requireModerator(auth);
  const rows = await repo.listActions(
    ctx.db,
    ctx.manifest.deploymentId,
    decodeCursor(query.cursor),
    query.limit
  );
  const listings = await listingTitles(
    ctx,
    rows.filter((r) => r.target_type === "LISTING").map((r) => r.target_id)
  );
  const products = await productTitles(
    ctx,
    rows.filter((r) => r.target_type === "PRODUCT").map((r) => r.target_id)
  );
  const nameOf = await displayNames(
    ctx,
    rows.map((r) => r.actor_wallet)
  );
  return toPage(rows, query.limit, ctx.sync.indexedBlock, (row) => {
    const target = (row.target_type === "LISTING" ? listings : products).get(row.target_id);
    return {
      id: row.id,
      actorWallet: row.actor_wallet,
      actorName: nameOf(row.actor_wallet),
      targetType: row.target_type,
      targetId: row.target_id,
      targetTitle: target?.title ?? "(removed)",
      targetHidden: target?.hidden ?? false,
      action: row.action,
      reason: row.reason,
      reportId: row.report_id,
      createdAt: row.created_at.toISOString(),
    };
  });
}

// discoverability only; licences unaffected
export async function applyAction(
  ctx: AppContext,
  tx: Db,
  auth: AuthContext,
  input: ModerationActionRequest
): Promise<ModerationActionDto> {
  requireModerator(auth);
  const hidden = input.action === "HIDE";
  if (input.targetType === "LISTING") await setListingHidden(ctx, tx, input.targetId, hidden);
  else await setProductHidden(ctx, tx, input.targetId, hidden);
  if (input.reportId !== undefined) {
    const report = await repo.findReport(tx, ctx.manifest.deploymentId, input.reportId);
    if (report === null || report.target_id !== input.targetId)
      throw errors.unprocessable("The report does not match this target");
    await repo.markActioned(tx, report.id);
  }
  const row = await repo.insertAction(tx, {
    id: randomUUID(),
    deploymentId: ctx.manifest.deploymentId,
    actor: auth.wallet,
    targetType: input.targetType,
    targetId: input.targetId,
    action: input.action,
    reason: input.reason,
    reportId: input.reportId ?? null,
  });
  return {
    id: row.id,
    actorWallet: row.actor_wallet,
    targetType: row.target_type,
    targetId: row.target_id,
    action: row.action,
    reason: row.reason,
    reportId: row.report_id,
    createdAt: row.created_at.toISOString(),
  };
}

// indexer: product reuses ineligible delivery
export async function fileSystemReport(
  ctx: AppContext,
  tx: Db,
  productId: string,
  reason: string
): Promise<void> {
  await repo.insertReport(tx, {
    id: randomUUID(),
    deploymentId: ctx.manifest.deploymentId,
    reporter: null,
    targetType: "PRODUCT",
    targetId: productId,
    category: "COPYRIGHT",
    reason,
  });
}
