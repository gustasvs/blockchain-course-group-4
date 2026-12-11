<script setup lang="ts">
import { ref } from "vue";
import type { ModerationActionLogEntryDto } from "@group4/shared";
import { errorMessage } from "@/shared/api/client";
import { useLoader } from "@/shared/composables";
import { formatTime } from "@/shared/format";
import type { Column } from "@/shared/ui";
import {
  AppButton,
  DataTable,
  EmptyState,
  HashValue,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  StateTag,
  UiPanel,
} from "@/shared/ui";
import { moderationApi } from "../api/moderation-api";
import { TARGET_LABELS } from "../model/labels";

const items = ref<ModerationActionLogEntryDto[]>([]);
const nextCursor = ref<string | null>(null);
const moreError = ref("");
const loadingMore = ref(false);

const loader = useLoader(async () => {
  const page = await moderationApi.actions();
  items.value = page.items;
  nextCursor.value = page.nextCursor;
  return page;
});

async function loadMore(): Promise<void> {
  if (nextCursor.value === null) return;
  loadingMore.value = true;
  moreError.value = "";
  try {
    const page = await moderationApi.actions(nextCursor.value);
    items.value = [...items.value, ...page.items];
    nextCursor.value = page.nextCursor;
  } catch (error) {
    moreError.value = errorMessage(error);
  } finally {
    loadingMore.value = false;
  }
}

const COLUMNS: Column[] = [
  { key: "time", label: "When", width: "152px" },
  { key: "action", label: "Action", width: "96px" },
  { key: "target", label: "Target" },
  { key: "moderator", label: "Moderator" },
  { key: "reason", label: "Reason" },
];

function targetRoute(row: ModerationActionLogEntryDto) {
  return row.targetType === "LISTING"
    ? { name: "listing", params: { id: row.targetId } }
    : { name: "product", params: { id: row.targetId } };
}
</script>

<template>
  <PageLayout
    title="Moderation audit log"
    hint="An append-only record of every hide and unhide action: who did it, on which listing or product, and why."
  >
    <UiPanel>
      <LoadingCursor v-if="loader.loading.value && items.length === 0" label="Loading the audit log" />
      <NoticeBox v-else-if="loader.error.value" tone="danger" title="Not loaded"
        ><p>{{ loader.error.value }}</p></NoticeBox
      >
      <EmptyState v-else-if="items.length === 0">No moderation actions yet</EmptyState>
      <DataTable
        v-else
        :columns="COLUMNS"
        :rows="items"
        :row-key="(row) => row.id"
        caption="Moderation actions"
        data-testid="moderation-audit"
      >
        <template #cell-time="{ row }">{{ formatTime(row.createdAt) }}</template>
        <template #cell-action="{ row }">
          <span class="action" :class="`action--${row.action.toLowerCase()}`">{{ row.action }}</span>
        </template>
        <template #cell-target="{ row }">
          <span class="muted small">{{ TARGET_LABELS[row.targetType] }}</span>
          <span class="target">
            <AppButton
              v-if="row.targetTitle !== '(removed)' && !row.targetHidden"
              kind="text"
              size="table"
              :to="targetRoute(row)"
              :data-testid="`audit-target-${row.id}`"
              >{{ row.targetTitle }}</AppButton
            >
            <span v-else>{{ row.targetTitle }}</span>
            <StateTag v-if="row.targetHidden" state="HIDDEN" />
          </span>
        </template>
        <template #cell-moderator="{ row }">
          {{ row.actorName }}
          <HashValue :value="row.actorWallet" />
        </template>
        <template #cell-reason="{ row }"
          ><span class="reason">{{ row.reason }}</span></template
        >
      </DataTable>
      <div v-if="nextCursor !== null" class="more">
        <AppButton kind="secondary" :busy="loadingMore" data-testid="audit-more" @click="loadMore">
          Show more
        </AppButton>
      </div>
      <NoticeBox v-if="moreError" tone="danger"
        ><p>{{ moreError }}</p></NoticeBox
      >
    </UiPanel>
  </PageLayout>
</template>

<style scoped>
.small {
  display: block;
  font-size: var(--text-small);
}

.target {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
}

.action {
  font-weight: var(--weight-medium);
}

.action--hide {
  color: var(--color-danger);
}

.action--unhide {
  color: var(--color-ok);
}

.reason {
  display: block;
  white-space: pre-wrap;
  max-width: var(--measure);
}

.more {
  margin-top: var(--space-4);
}
</style>
