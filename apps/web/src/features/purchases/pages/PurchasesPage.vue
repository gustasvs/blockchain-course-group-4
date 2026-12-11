<script setup lang="ts">
import { computed, ref } from "vue";
import { FileHashCheck } from "@/features/products";
import { fileUrl } from "@/shared/api/client";
import { useLoader } from "@/shared/composables";
import { formatBytes, formatTime } from "@/shared/format";
import type { Column } from "@/shared/ui";
import {
  ActionRow,
  AppButton,
  DataTable,
  EmptyState,
  EthAmount,
  HashValue,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  UiPanel,
} from "@/shared/ui";
import { purchasesApi } from "../api/purchases-api";
import type { PurchaseRow } from "../api/purchases-api";

const loader = useLoader(() => purchasesApi.list());
const checking = ref<string | null>(null);

const COLUMNS: Column[] = [
  { key: "title", label: "Work" },
  { key: "licence", label: "Licence" },
  { key: "granted", label: "Granted" },
  { key: "tx", label: "Transaction" },
  { key: "price", label: "Paid", numeric: true },
  { key: "file", label: "File" },
];
const rowKey = (row: PurchaseRow) => `${row.kind}:${row.resourceKey}`;

function licenceLabel(row: PurchaseRow): string {
  if (row.kind === "PRODUCT") return "Product · non-exclusive";
  if (row.licenceMode === "EXCLUSIVE") return "Commission · exclusive";
  if (row.licenceMode === "RESALE_PERMITTED") return "Commission · non-exclusive, creator may resell";
  return "Commission · see the agreement record";
}

const checked = computed(
  () => loader.data.value?.items.find((row) => rowKey(row) === checking.value) ?? null
);
</script>

<template>
  <PageLayout
    title="Purchases"
    hint="Every licence your wallet holds: products you bought and commissions that settled with a licence for you. Each one is recorded on-chain; the download is checked against that record every time."
  >
    <NoticeBox v-if="loader.error.value" tone="danger" title="Your purchases could not be loaded"
      ><p>{{ loader.error.value }}</p></NoticeBox
    >
    <LoadingCursor v-else-if="!loader.data.value" label="Loading your purchases" />
    <EmptyState v-else-if="loader.data.value.items.length === 0"
      >You have not bought anything yet. Browse Products or order a commission.</EmptyState
    >
    <template v-else>
      <DataTable
        :columns="COLUMNS"
        :rows="loader.data.value.items"
        :row-key="rowKey"
        caption="Licences you hold"
        data-testid="purchases"
      >
        <template #cell-title="{ row }">
          <span :data-testid="`purchase-${row.kind.toLowerCase()}-${row.resourceId ?? row.resourceKey}`">
            <RouterLink
              v-if="row.resourceId && row.kind === 'PRODUCT'"
              :to="{ name: 'product', params: { id: row.resourceId } }"
              >{{ row.title }}</RouterLink
            >
            <RouterLink v-else-if="row.resourceId" :to="{ name: 'order', params: { id: row.resourceId } }">{{
              row.title
            }}</RouterLink>
            <span v-else>{{ row.title }}</span>
          </span>
          <AppButton
            v-if="row.kind === 'COMMISSION' && row.resourceId"
            kind="text"
            size="table"
            :to="{ name: 'agreement-record', params: { id: row.resourceId } }"
            data-testid="purchase-agreement-record"
          >
            Agreement record
          </AppButton>
        </template>
        <template #cell-licence="{ row }">{{ licenceLabel(row) }}</template>
        <template #cell-granted="{ row }">{{ formatTime(row.grantedAt) }}</template>
        <template #cell-tx="{ row }"><HashValue :value="row.txHash" /></template>
        <template #cell-price="{ row }"><EthAmount :wei="row.priceWei" /></template>
        <template #cell-file="{ row }">
          <ActionRow v-if="row.finalFile && row.downloadAvailable">
            <AppButton
              size="table"
              :href="fileUrl('download', row.finalFile.id)"
              :download="row.finalFile.name"
              data-testid="purchase-download"
              >Download</AppButton
            >
            <AppButton kind="text" size="table" data-testid="purchase-verify" @click="checking = rowKey(row)"
              >Check hash</AppButton
            >
          </ActionRow>
          <span v-else class="muted">Not available</span>
        </template>
      </DataTable>

      <UiPanel
        v-if="checked && checked.finalFile"
        :label="`Check ${checked.title}`"
        class="check"
        data-testid="purchase-hash-panel"
      >
        <p>{{ checked.finalFile.name }} · {{ formatBytes(checked.finalFile.sizeBytes) }}</p>
        <FileHashCheck :key="checking ?? ''" :expected-hash="checked.finalFile.sha256" />
        <AppButton kind="text" @click="checking = null">Close</AppButton>
      </UiPanel>
    </template>
  </PageLayout>
</template>

<style scoped>
.check {
  margin-top: var(--space-6);
}

.check p {
  margin: 0 0 var(--space-4);
  max-width: var(--measure);
}
</style>
