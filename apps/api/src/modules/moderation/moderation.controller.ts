import type { CreateReportRequest, ModerationActionRequest } from "@group4/shared";
import type { AppContext } from "../../context.ts";
import { idempotent } from "../../http/middleware/idempotency.ts";
import { authOf, handler, validated } from "../../http/middleware/request-context.ts";
import * as service from "./moderation.service.ts";

export function moderationController(ctx: AppContext) {
  return {
    report: handler(async (req, res) => {
      const auth = authOf(res);
      const input = validated<CreateReportRequest>(res, "body");
      const result = await idempotent(ctx, req, res, 201, (tx) => service.createReport(ctx, tx, auth, input));
      res.status(result.status).json(result.body);
    }),
    listReports: handler(async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.listReports(ctx, authOf(res), validated(res, "query")));
    }),
    listActions: handler(async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.listActions(ctx, authOf(res), validated(res, "query")));
    }),
    act: handler(async (req, res) => {
      const auth = authOf(res);
      const input = validated<ModerationActionRequest>(res, "body");
      const result = await idempotent(ctx, req, res, 201, (tx) => service.applyAction(ctx, tx, auth, input));
      res.status(result.status).json(result.body);
    }),
  };
}
