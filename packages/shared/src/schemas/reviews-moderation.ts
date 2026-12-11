import { z } from "zod";
import {
  MODERATION_ACTIONS,
  REPORT_CATEGORIES,
  REPORT_TARGET_TYPES,
  TEXT_LIMITS,
} from "../constants-and-enums.ts";
import type {
  ModerationActionKind,
  ReportCategory,
  ReportStatus,
  ReportTargetType,
  SettlementOutcome,
} from "../enums/index.ts";
import { boundedText, uuidSchema } from "./primitives.ts";

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: boundedText(0, TEXT_LIMITS.reviewText),
});
export type CreateReviewRequest = z.infer<typeof createReviewSchema>;

export interface ReviewDto {
  id: string;
  buyerWallet: string;
  buyerName: string;
  sellerWallet: string;
  rating: number;
  text: string;
  outcome: SettlementOutcome;
  createdAt: string;
}

export const createReportSchema = z.object({
  targetType: z.enum(REPORT_TARGET_TYPES),
  targetId: uuidSchema,
  category: z.enum(REPORT_CATEGORIES),
  reason: boundedText(1, TEXT_LIMITS.reportReason),
});
export type CreateReportRequest = z.infer<typeof createReportSchema>;

export const moderationActionSchema = z.object({
  targetType: z.enum(REPORT_TARGET_TYPES),
  targetId: uuidSchema,
  action: z.enum(MODERATION_ACTIONS),
  reason: boundedText(1, TEXT_LIMITS.moderationReason),
  reportId: uuidSchema.optional(),
});
export type ModerationActionRequest = z.infer<typeof moderationActionSchema>;

export interface ReportDto {
  id: string;
  // null if filed by the indexer
  reporterWallet: string | null;
  targetType: ReportTargetType;
  targetId: string;
  targetTitle: string;
  targetHidden: boolean;
  category: ReportCategory;
  reason: string;
  status: ReportStatus;
  createdAt: string;
}

export interface ModerationActionDto {
  id: string;
  actorWallet: string;
  targetType: ReportTargetType;
  targetId: string;
  action: ModerationActionKind;
  reason: string;
  reportId: string | null;
  createdAt: string;
}

export interface ModerationActionLogEntryDto extends ModerationActionDto {
  actorName: string;
  targetTitle: string;
  targetHidden: boolean;
}
