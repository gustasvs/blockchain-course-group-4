<script setup lang="ts">
import { computed } from "vue";
import type { Column } from "@/shared/ui";
import type { ProductDto } from "@group4/shared";
import { session } from "@/features/auth";
import { useLoader } from "@/shared/composables";
import { formatTime } from "@/shared/format";
import {
  AppButton,
  DataTable,
  EmptyState,
  EthAmount,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  StateTag,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import { productState, SOURCE_LABELS } from "../model/product-view";

const loader = useLoader(() => productsApi.mine());
const isReserved = computed(
  () => session.value !== null && (session.value.user.isArbitrator || session.value.user.isTreasury)
);

function nextStep(product: ProductDto): string {
  if (product.status === "DRAFT") {
    if (product.finalFile !== null) return "Review and publish";
    return product.sourceType === "READY" ? "Add the file" : "Delivered file missing";
  }
  if (product.hidden) return "Hidden from the catalogue";
  if (!product.active) return "Sales stopped";
  if (!product.fileAvailable) return "File missing on the server";
  if (!product.metadataAvailable) return "Details missing on the server";
  return "On sale";
}

const COLUMNS: Column[] = [
  { key: "title", label: "Product" },
  { key: "kind", label: "Kind" },
  { key: "state", label: "State" },
  { key: "next", label: "Next step" },
  { key: "published", label: "Published" },
  { key: "price", label: "Price", numeric: true },
  { key: "manage", label: "" },
];
const rowKey = (row: ProductDto) => row.id;
</script>

<template>
  <PageLayout
    title="My products"
    hint="Drafts you are preparing and products you have published. A published product's file and licence never change; you can change its price and whether it is for sale."
  >
    <template #actions>
      <AppButton
        kind="primary"
        :to="{ name: 'product-new' }"
        :disabled="isReserved"
        reason="Arbitrator and treasury accounts cannot publish products"
        data-testid="new-product"
        >New product</AppButton
      >
    </template>

    <NoticeBox v-if="loader.error.value" tone="danger" title="Your products could not be loaded"
      ><p>{{ loader.error.value }}</p></NoticeBox
    >
    <LoadingCursor v-else-if="!loader.data.value" label="Loading your products" />
    <EmptyState v-else-if="loader.data.value.items.length === 0">{{
      isReserved
        ? "You have no products yet."
        : "You have no products yet. Use New product to sell a finished file."
    }}</EmptyState>
    <DataTable
      v-else
      :columns="COLUMNS"
      :rows="loader.data.value.items"
      :row-key="rowKey"
      caption="My products"
      data-testid="my-products"
    >
      <template #cell-title="{ row }">
        <RouterLink
          :to="{ name: 'my-product', params: { id: row.id } }"
          :data-testid="`my-product-${row.id}`"
          >{{ row.title }}</RouterLink
        >
      </template>
      <template #cell-kind="{ row }">{{ SOURCE_LABELS[row.sourceType] }}</template>
      <template #cell-state="{ row }"><StateTag :state="productState(row)" /></template>
      <template #cell-next="{ row }">{{ nextStep(row) }}</template>
      <template #cell-published="{ row }">{{
        row.publishedAt === null ? "Not yet" : formatTime(row.publishedAt)
      }}</template>
      <template #cell-price="{ row }"><EthAmount :wei="row.priceWei" /></template>
      <template #cell-manage="{ row }">
        <AppButton kind="text" size="table" :to="{ name: 'my-product', params: { id: row.id } }"
          >Manage</AppButton
        >
      </template>
    </DataTable>
  </PageLayout>
</template>
