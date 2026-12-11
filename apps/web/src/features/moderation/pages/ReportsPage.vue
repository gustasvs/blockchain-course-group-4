<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { moderationActionSchema, TEXT_LIMITS } from "@group4/shared";
import type { ModerationActionKind, ReportDto } from "@group4/shared";
import { errorMessage } from "@/shared/api/client";
import { useLoader, useSubmit } from "@/shared/composables";
import { formatTime } from "@/shared/format";
import {
  AppButton,
  DataTable,
  EmptyState,
  FormStack,
  HashValue,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  StateTag,
  TextAreaField,
  UiDialog,
  UiPanel,
} from "@/shared/ui";
import type { Column } from "@/shared/ui";
import { moderationApi } from "../api/moderation-api";
import { CATEGORY_LABELS, TARGET_LABELS } from "../model/labels";
import { noteReports } from "../model/report-attention";

interface PlannedAction {
  report: ReportDto;
  action: ModerationActionKind;
  closes: boolean;
  // stable name for tests
  slug: string;
  title: string;
  effect: string;
}

const items = ref<ReportDto[]>([]);
const nextCursor = ref<string | null>(null);
const moreError = ref("");
const loadingMore = ref(false);

const loader = useLoader(async () => {
  const page = await moderationApi.reports();
  items.value = page.items;
  nextCursor.value = page.nextCursor;
  return page;
});

// nav count follows this list
watch(items, (list) => noteReports(list));
const open = computed(() => items.value.filter((report) => report.status === "OPEN").length);

async function loadMore(): Promise<void> {
  if (nextCursor.value === null) return;
  loadingMore.value = true;
  moreError.value = "";
  try {
    const page = await moderationApi.reports(nextCursor.value);
    items.value = [...items.value, ...page.items];
    nextCursor.value = page.nextCursor;
  } catch (error) {
    moreError.value = errorMessage(error);
  } finally {
    loadingMore.value = false;
  }
}

const COLUMNS: Column[] = [
  { key: "received", label: "Received" },
  { key: "target", label: "Target" },
  { key: "report", label: "Report" },
  { key: "from", label: "From" },
  { key: "state", label: "State" },
  { key: "actions", label: "Actions" },
];

function actionsFor(report: ReportDto): PlannedAction[] {
  const open = report.status === "OPEN";
  const what = TARGET_LABELS[report.targetType].toLowerCase();
  if (report.targetHidden) {
    return [
      {
        report,
        action: "UNHIDE",
        closes: open,
        slug: "unhide",
        title: "Unhide",
        effect: `The ${what} is shown in public lists again.`,
      },
      ...(open
        ? [
            {
              report,
              action: "HIDE" as const,
              closes: true,
              slug: "keep-hidden",
              title: "Keep hidden and close",
              effect: `The ${what} stays hidden; the report is closed.`,
            },
          ]
        : []),
    ];
  }
  return [
    {
      report,
      action: "HIDE",
      closes: open,
      slug: "hide",
      title: "Hide",
      effect: `The ${what} disappears from public lists and search.`,
    },
    ...(open
      ? [
          {
            report,
            action: "UNHIDE" as const,
            closes: true,
            slug: "keep-visible",
            title: "Keep visible and close",
            effect: `The ${what} stays visible; the report is closed.`,
          },
        ]
      : []),
  ];
}

const planned = ref<PlannedAction | null>(null);
const reason = ref("");
const formError = ref("");
const { submitting, error, submit } = useSubmit();
const dialogTitle = computed(() => planned.value?.title ?? "");

function choose(action: PlannedAction): void {
  planned.value = action;
  reason.value = "";
  formError.value = "";
  error.value = "";
}

async function apply(): Promise<void> {
  const plan = planned.value;
  if (plan === null) return;
  formError.value = "";
  const parsed = moderationActionSchema.safeParse({
    targetType: plan.report.targetType,
    targetId: plan.report.targetId,
    action: plan.action,
    reason: reason.value,
    ...(plan.closes ? { reportId: plan.report.id } : {}),
  });
  if (!parsed.success) {
    formError.value = `Record a reason, up to ${TEXT_LIMITS.moderationReason} characters.`;
    return;
  }
  const done = await submit((key) => moderationApi.act(parsed.data, key));
  if (done === null) return;
  planned.value = null;
  // reports may share the target
  await loader.reload();
}

function targetRoute(report: ReportDto) {
  return report.targetType === "LISTING"
    ? { name: "listing", params: { id: report.targetId } }
    : { name: "product", params: { id: report.targetId } };
}
</script>

<template>
  <PageLayout
    title="Reports"
    hint="Hiding removes a listing or product from public lists and search. It does not delete it, reverse a purchase, remove a licence or download, stop a withdrawal, or block a direct contract purchase. Moderation gives no access to orders, briefs, or files."
  >
    <template v-if="open > 0" #lead>
      <p data-testid="reports-open">
        {{ open }} {{ open === 1 ? "report is" : "reports are" }} waiting for a decision.
      </p>
    </template>
    <UiPanel>
      <LoadingCursor v-if="loader.loading.value && items.length === 0" label="Loading reports" />
      <NoticeBox v-else-if="loader.error.value" tone="danger" title="Not loaded"
        ><p>{{ loader.error.value }}</p></NoticeBox
      >
      <EmptyState v-else-if="items.length === 0">No reports</EmptyState>
      <DataTable
        v-else
        :columns="COLUMNS"
        :rows="items"
        :row-key="(row) => row.id"
        caption="Reports"
        data-testid="reports-table"
      >
        <template #cell-received="{ row }"
          ><span>{{ formatTime(row.createdAt) }}</span></template
        >
        <template #cell-target="{ row }">
          <span class="muted small">{{ TARGET_LABELS[row.targetType] }}</span>
          <span class="target">
            <AppButton
              kind="text"
              size="table"
              :to="targetRoute(row)"
              :data-testid="`report-target-${row.id}`"
              >{{ row.targetTitle }}</AppButton
            >
            <StateTag v-if="row.targetHidden" state="HIDDEN" :data-testid="`report-hidden-${row.id}`" />
          </span>
        </template>
        <template #cell-report="{ row }">
          <span class="strong">{{ CATEGORY_LABELS[row.category] }}</span>
          <span class="reason">{{ row.reason }}</span>
        </template>
        <template #cell-from="{ row }">
          <HashValue v-if="row.reporterWallet" :value="row.reporterWallet" />
          <span v-else class="auto" :data-testid="`report-automatic-${row.id}`"
            >Automatic check by the indexer</span
          >
        </template>
        <template #cell-state="{ row }"
          ><StateTag :state="row.status" :data-testid="`report-status-${row.id}`"
        /></template>
        <template #cell-actions="{ row }">
          <span class="actions">
            <AppButton
              v-for="action in actionsFor(row)"
              :key="action.slug"
              kind="secondary"
              size="table"
              :data-testid="`report-${action.slug}-${row.id}`"
              @click="choose(action)"
            >
              {{ action.title }}
            </AppButton>
          </span>
        </template>
      </DataTable>
      <div v-if="nextCursor !== null" class="more">
        <AppButton kind="secondary" :busy="loadingMore" data-testid="reports-more" @click="loadMore"
          >Show more</AppButton
        >
      </div>
      <NoticeBox v-if="moreError" tone="danger"
        ><p>{{ moreError }}</p></NoticeBox
      >
    </UiPanel>

    <UiDialog :open="planned !== null" :title="dialogTitle" @close="planned = null">
      <template v-if="planned">
        <p>
          <span class="strong">{{ planned.report.targetTitle }}</span> ({{
            TARGET_LABELS[planned.report.targetType].toLowerCase()
          }}).
          {{ planned.effect }}
        </p>
        <FormStack @submit="apply">
          <TextAreaField
            v-model="reason"
            label="Reason for the record"
            help="Stored in the moderation audit log."
            :maxlength="TEXT_LIMITS.moderationReason"
            :rows="3"
            :disabled="submitting"
            data-testid="moderation-reason"
          />
          <NoticeBox v-if="formError || error" tone="danger" title="Not applied"
            ><p>{{ formError || error }}</p></NoticeBox
          >
          <template #actions>
            <AppButton type="submit" kind="secondary" :busy="submitting" data-testid="moderation-confirm">{{
              planned.title
            }}</AppButton>
          </template>
        </FormStack>
      </template>
      <template #actions>
        <AppButton kind="text" :disabled="submitting" data-testid="moderation-cancel" @click="planned = null"
          >Cancel</AppButton
        >
      </template>
    </UiDialog>
  </PageLayout>
</template>

<style scoped>
.small {
  display: block;
  font-size: var(--text-small);
}

/* vue drops the line break before the tag */
.target {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
}

.reason {
  display: block;
  white-space: pre-wrap;
  max-width: var(--measure);
}

.auto {
  font-size: var(--text-small);
  font-weight: var(--weight-medium);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.more {
  margin-top: var(--space-4);
}
</style>
