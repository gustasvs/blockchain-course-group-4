<script setup lang="ts">
import { LICENCE_MODE_LABELS } from "@group4/shared";
import { formatTime } from "@/shared/format";
import { AppButton, DataTable, DeadlineCountdown, EthAmount, StateTag } from "@/shared/ui";
import type { Column } from "@/shared/ui";
import { counterpartyOf, priceOf, titleOf } from "../model/order-actions";
import type { OrderRow } from "../model/order-rows";

defineProps<{ rows: OrderRow[]; caption: string; counterpartyLabel: string }>();

const columns = (counterparty: string): Column[] => [
  { key: "title", label: "Order" },
  { key: "counterparty", label: counterparty },
  { key: "price", label: "Price", numeric: true },
  { key: "licence", label: "Licence" },
  { key: "state", label: "State" },
  { key: "next", label: "Next" },
  { key: "open", label: "" },
];
</script>

<template>
  <DataTable
    :columns="columns(counterpartyLabel)"
    :rows="rows"
    :row-key="(row) => row.order.id"
    :caption="caption"
  >
    <template #cell-title="{ row }">
      <RouterLink
        :to="{ name: 'order', params: { id: row.order.id } }"
        class="title"
        data-testid="order-row"
        :data-order-id="row.order.id"
        :data-state="row.displayState"
      >
        {{ titleOf(row.order) }}
      </RouterLink>
    </template>
    <template #cell-counterparty="{ row }">{{ counterpartyOf(row.order).name }}</template>
    <template #cell-price="{ row }"><EthAmount :wei="priceOf(row.order)" /></template>
    <template #cell-licence="{ row }">{{ LICENCE_MODE_LABELS[row.order.licenceMode] }}</template>
    <template #cell-state="{ row }"><StateTag :state="row.displayState" /></template>
    <template #cell-next="{ row }">
      <span v-if="row.step" class="step" data-testid="order-next-step">{{ row.step }}</span>
      <span v-else-if="row.waiting" class="waiting" data-testid="order-waiting-on">{{ row.waiting }}</span>
      <span v-if="row.deadline" class="deadline">
        <DeadlineCountdown
          v-if="row.deadline.chainTime"
          :deadline="row.deadline.at"
          :label="row.deadline.label"
        />
        <template v-else>{{ row.deadline.label }} {{ formatTime(row.deadline.at) }}</template>
      </span>
      <span v-if="!row.step && !row.waiting && !row.deadline" class="muted">-</span>
    </template>
    <template #cell-open="{ row }">
      <AppButton
        kind="text"
        size="table"
        :to="{ name: 'order', params: { id: row.order.id } }"
        data-testid="order-link"
        >Open</AppButton
      >
    </template>
  </DataTable>
</template>

<style scoped>
.title {
  color: var(--color-text-strong);
}

.step {
  display: block;
  color: var(--color-warn);
  font-weight: var(--weight-medium);
}

.waiting {
  display: block;
  color: var(--color-text-muted);
}

.deadline {
  display: block;
  font-size: var(--text-small);
}
</style>
