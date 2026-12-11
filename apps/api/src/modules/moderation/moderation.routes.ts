import { Router } from "express";
import {
  API_ROUTES,
  createReportSchema,
  moderationActionSchema,
  paginationQuerySchema,
} from "@group4/shared";
import type { AppContext } from "../../context.ts";
import { validate } from "../../http/middleware/request-context.ts";
import { requireRead, requireWrite } from "../../http/middleware/session.ts";
import { moderationController } from "./moderation.controller.ts";

export function moderationRoutes(ctx: AppContext): Router {
  const router = Router();
  const controller = moderationController(ctx);
  router.post(
    API_ROUTES.reports,
    ...requireWrite(ctx),
    validate("body", createReportSchema),
    controller.report
  );
  router.get(
    API_ROUTES.moderationReports,
    ...requireRead(ctx),
    validate("query", paginationQuerySchema),
    controller.listReports
  );
  router.get(
    API_ROUTES.moderationActions,
    ...requireRead(ctx),
    validate("query", paginationQuerySchema),
    controller.listActions
  );
  router.post(
    API_ROUTES.moderationActions,
    ...requireWrite(ctx),
    validate("body", moderationActionSchema),
    controller.act
  );
  return router;
}
