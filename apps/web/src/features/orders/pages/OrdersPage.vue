<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { OrderDto } from "@group4/shared";
import { session } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useChainClock } from "@/shared/chain";
import { useLoader } from "@/shared/composables";
import { AppButton, EmptyState, LoadingCursor, NoticeBox, PageLayout, UiPanel } from "@/shared/ui";
import { ordersApi } from "../api/orders-api";
import OrderTable from "../components/OrderTable.vue";
import { noteOrders } from "../model/order-attention";
import { sortRows, toRow } from "../model/order-rows";

const isArbitrator = computed(() => session.value?.user.isArbitrator === true);
const clock = useChainClock();

const extra = ref<OrderDto[]>([]);
const cursor = ref<string | null>(null);
const moreError = ref("");
const loadingMore = ref(false);

const loader = useLoader(async () => {
  if (isArbitrator.value) return [];
  const page = await ordersApi.list();
  extra.value = [];
  cursor.value = page.nextCursor;
  return page.items;
});

async function loadMore(): Promise<void> {
  if (cursor.value === null || loadingMore.value) return;
  loadingMore.value = true;
  moreError.value = "";
  try {
    const page = await ordersApi.list(cursor.value);
    extra.value = [...extra.value, ...page.items];
    cursor.value = page.nextCursor;
  } catch (error) {
    moreError.value = errorMessage(error);
  } finally {
    loadingMore.value = false;
  }
}

// nav count follows this list
watch(
  () => loader.data.value,
  (items) => {
    if (items) noteOrders(items);
  }
);

const rows = computed(() =>
  [...(loader.data.value ?? []), ...extra.value].map((order) => toRow(order, clock.value.time))
);
const buying = computed(() => sortRows(rows.value.filter((row) => row.order.role === "BUYER")));
const selling = computed(() => sortRows(rows.value.filter((row) => row.order.role === "SELLER")));
const waiting = computed(() => rows.value.filter((row) => row.step !== null).length);
</script>

<template>
  <PageLayout
    title="My orders"
    hint="Commissions you requested and commissions requested from you. Orders that need your action are listed first."
  >
    <template v-if="isArbitrator || waiting > 0" #lead>
      <p v-if="isArbitrator">Arbitrator accounts cannot buy or sell.</p>
      <p v-else data-testid="orders-waiting">
        {{ waiting }} {{ waiting === 1 ? "order needs" : "orders need" }} your action.
      </p>
    </template>

    <UiPanel v-if="isArbitrator" label="Your cases" data-testid="orders-arbitrator-notice">
      <AppButton kind="text" :to="{ name: 'disputes' }">Disputes</AppButton>
    </UiPanel>

    <template v-else>
      <LoadingCursor v-if="loader.loading.value && !loader.data.value" label="Loading your orders" />
      <NoticeBox v-else-if="loader.error.value" tone="danger" title="Your orders could not be loaded"
        ><p>{{ loader.error.value }}</p></NoticeBox
      >

      <template v-else-if="loader.data.value">
        <UiPanel label="Buying" data-testid="orders-buying">
          <OrderTable
            v-if="buying.length > 0"
            :rows="buying"
            caption="Orders where you are the buyer"
            counterparty-label="Seller"
          />
          <template v-else>
            <EmptyState>No orders yet</EmptyState>
            <AppButton kind="text" :to="{ name: 'market' }">Find a creator</AppButton>
          </template>
        </UiPanel>

        <UiPanel label="Selling" data-testid="orders-selling">
          <OrderTable
            v-if="selling.length > 0"
            :rows="selling"
            caption="Orders where you are the seller"
            counterparty-label="Buyer"
          />
          <template v-else>
            <EmptyState>No orders yet</EmptyState>
            <AppButton kind="text" :to="{ name: 'my-listings' }">Your listings</AppButton>
          </template>
        </UiPanel>

        <p v-if="cursor !== null">
          <AppButton kind="secondary" :busy="loadingMore" data-testid="orders-load-more" @click="loadMore"
            >Load older orders</AppButton
          >
        </p>
        <NoticeBox v-if="moreError" tone="danger" title="Not loaded"
          ><p>{{ moreError }}</p></NoticeBox
        >
      </template>
    </template>
  </PageLayout>
</template>
