import type { RouteRecordRaw } from "vue-router";

export const moderationRoutes: RouteRecordRaw[] = [
  {
    path: "/moderation/reports",
    name: "moderation-reports",
    component: () => import("@/features/moderation/pages/ReportsPage.vue"),
    meta: { title: "Reports", access: "moderator" },
  },
  {
    path: "/moderation/audit",
    name: "moderation-audit",
    component: () => import("@/features/moderation/pages/AuditLogPage.vue"),
    meta: { title: "Audit log", access: "moderator" },
  },
];
