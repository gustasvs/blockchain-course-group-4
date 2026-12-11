<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { DisputePanel } from "@/features/disputes";
import { ReviewPanel } from "@/features/reviews";
import { useChainClock } from "@/shared/chain";
import { useLoader, waitForIndexed } from "@/shared/composables";
import { HashValue, LoadingCursor, NoticeBox, PageLayout } from "@/shared/ui";
import { ordersApi } from "../api/orders-api";
import AcceptPanel from "../components/AcceptPanel.vue";
import BriefPanel from "../components/BriefPanel.vue";
import DeliveryUploadPanel from "../components/DeliveryUploadPanel.vue";
import DeliveryView from "../components/DeliveryView.vue";
import OfferForm from "../components/OfferForm.vue";
import OrderSidePanel from "../components/OrderSidePanel.vue";
import RequestActions from "../components/RequestActions.vue";
import SettlementPanel from "../components/SettlementPanel.vue";
import SigningPanel from "../components/SigningPanel.vue";
import TimeoutPanel from "../components/TimeoutPanel.vue";
import {
  actionMap,
  effectiveTime,
  isTerminal,
  liveActionStates,
  liveDisplayState,
  primaryAction,
  titleOf,
  wasDisputed,
} from "../model/order-actions";
import { noteOrders } from "../model/order-attention";

const route = useRoute();
const id = computed(() => String(route.params["id"] ?? ""));
const loader = useLoader(() => ordersApi.get(id.value));
const order = loader.data;
const clock = useChainClock();

const time = computed(() =>
  order.value === null ? clock.value.time : effectiveTime(order.value, clock.value.time)
);
const states = computed(() => (order.value === null ? [] : liveActionStates(order.value, time.value)));
const actions = computed(() => actionMap(states.value));
const primary = computed(() => primaryAction(states.value));
const displayState = computed(() => (order.value === null ? "" : liveDisplayState(order.value, time.value)));
const chainState = computed(() => order.value?.chain?.state ?? null);
const role = computed(() => order.value?.role ?? null);

const agreementOpen = computed(() =>
  ["OFFERED", "PARTIALLY_SIGNED", "READY_TO_FUND"].includes(displayState.value)
);
const delivered = computed(() => (order.value?.chain?.contentHash ?? null) !== null);
const needsDelivery = computed(
  () => chainState.value !== null && (delivered.value || role.value === "SELLER")
);

const delivery = useLoader(() => ordersApi.delivery(id.value), false);
watch(order, (current) => {
  // nav count updates right after an action
  if (current !== null) noteOrders([current]);
  if (needsDelivery.value) void delivery.reload();
});
const fileMissing = computed(
  () => delivery.data.value?.checks.some((check) => check.code === "FILE_MISSING") ?? false
);

const showDispute = computed(() => {
  const current = order.value;
  if (current === null) return false;
  return (current.role === "BUYER" && chainState.value === "SUBMITTED") || wasDisputed(current);
});
const timeoutPrimary = computed(() =>
  primary.value === "CLAIM_NON_DELIVERY" || primary.value === "SETTLE_AFTER_REVIEW" ? primary.value : null
);

// mined block awaiting indexing; panels await these handlers and keep their button busy meanwhile
const syncing = ref<number | null>(null);
const lagging = ref(false);

async function onMined(blockNumber: number): Promise<void> {
  syncing.value = blockNumber;
  lagging.value = false;
  const latest = await waitForIndexed(blockNumber, loader.reload);
  lagging.value = latest === null || latest.indexedBlock < blockNumber;
  syncing.value = null;
}

async function onChanged(): Promise<void> {
  await loader.reload();
}

// other party acts elsewhere, poll while open
const POLL_MS = 8000;
let timer: number | null = null;
onMounted(() => {
  timer = window.setInterval(() => {
    const current = order.value;
    if (current === null || syncing.value !== null || document.hidden || isTerminal(current, time.value))
      return;
    void loader.reload();
  }, POLL_MS);
});
onBeforeUnmount(() => {
  if (timer !== null) window.clearInterval(timer);
});
</script>

<template>
  <PageLayout :title="order ? titleOf(order) : 'Order'">
    <template v-if="order" #lead>
      <p class="parties">
        Buyer {{ order.buyerName }} <HashValue :value="order.buyerWallet" /> · Seller {{ order.sellerName }}
        <HashValue :value="order.sellerWallet" />
      </p>
    </template>

    <LoadingCursor v-if="loader.loading.value && !order" label="Loading the order" />
    <NoticeBox v-else-if="loader.error.value && !order" tone="danger" title="The order could not be loaded">
      <p>{{ loader.error.value }}</p>
    </NoticeBox>

    <template v-else-if="order">
      <NoticeBox v-if="lagging" tone="warn" title="Still updating">
        <p>The state below may be a few seconds behind. Reload the page in a moment.</p>
      </NoticeBox>
      <NoticeBox v-if="!order.metadataAvailable" tone="warn" title="Off-chain record missing">
        <p>
          This order exists on-chain, but its off-chain record is not available here. Private files stay
          closed.
        </p>
      </NoticeBox>
      <NoticeBox v-if="loader.error.value" tone="warn" title="Refresh failed"
        ><p>{{ loader.error.value }}</p></NoticeBox
      >

      <!-- request -->
      <template v-if="displayState === 'REQUESTED'">
        <BriefPanel :order="order" show-shortlist />
        <OfferForm
          v-if="actions.CREATE_OFFER"
          :order="order"
          :primary="primary === 'CREATE_OFFER'"
          :enabled="actions.CREATE_OFFER.enabled"
          :reason="actions.CREATE_OFFER.reason"
          @changed="onChanged"
        />
        <RequestActions :order="order" :actions="actions" @changed="onChanged" />
      </template>

      <!-- ended before funding -->
      <template v-else-if="chainState === null && !agreementOpen">
        <NoticeBox
          tone="danger"
          :title="
            displayState === 'REJECTED'
              ? 'The seller rejected this request'
              : displayState === 'CANCELLED'
                ? 'Cancelled'
                : 'Expired'
          "
          data-testid="order-ended"
        >
          <p v-if="displayState === 'REJECTED'">
            {{ order.rejectReason || "No reason was given." }}
          </p>
          <p v-else-if="order.invalidated">The offer was cancelled on-chain. It can never be funded.</p>
          <p v-else-if="displayState === 'CANCELLED'">
            The buyer cancelled the request before an offer was made.
          </p>
          <p v-else-if="order.offer">
            The funding window ended before the buyer funded the offer. Nothing was paid.
          </p>
          <p v-else>The seller did not answer within seven days.</p>
        </NoticeBox>
        <BriefPanel :order="order" show-shortlist />
      </template>

      <!-- offer, signatures, funding -->
      <template v-else-if="agreementOpen">
        <SigningPanel
          :order="order"
          :actions="actions"
          :primary="primary"
          @changed="onChanged"
          @mined="onMined"
        />
        <BriefPanel :order="order" :show-shortlist="false" />
      </template>

      <!-- funded and later -->
      <template v-else>
        <SettlementPanel v-if="chainState === 'SETTLED'" :order="order" :actions="actions" />
        <template v-if="chainState === 'FUNDED'">
          <DeliveryUploadPanel
            v-if="order.role === 'SELLER'"
            :order="order"
            :delivery="delivery.data.value"
            :actions="actions"
            :primary="primary === 'SUBMIT_DELIVERY' || primary === 'UPLOAD_DELIVERY'"
            @changed="delivery.reload"
            @mined="onMined"
          />
        </template>

        <template v-if="delivered">
          <LoadingCursor v-if="delivery.loading.value && !delivery.data.value" label="Loading the delivery" />
          <NoticeBox
            v-else-if="delivery.error.value && !delivery.data.value"
            tone="danger"
            title="The delivery could not be loaded"
          >
            <p>{{ delivery.error.value }}</p>
          </NoticeBox>
          <DeliveryView
            v-else-if="delivery.data.value"
            :order="order"
            :delivery="delivery.data.value"
            :actions="actions"
            :primary="primary === 'DOWNLOAD_FINAL'"
          />
          <DeliveryUploadPanel
            v-if="
              order.role === 'SELLER' && chainState === 'SUBMITTED' && actions.UPLOAD_DELIVERY && fileMissing
            "
            :order="order"
            :delivery="delivery.data.value"
            :actions="actions"
            :primary="primary === 'UPLOAD_DELIVERY'"
            @changed="delivery.reload"
            @mined="onMined"
          />
        </template>

        <AcceptPanel
          v-if="chainState === 'SUBMITTED'"
          :order="order"
          :actions="actions"
          :primary="primary === 'ACCEPT_DELIVERY'"
          @mined="onMined"
        />
        <DisputePanel v-if="showDispute" :order="order" @changed="onChanged" />
        <TimeoutPanel :order="order" :actions="actions" :primary="timeoutPrimary" @mined="onMined" />
        <ReviewPanel
          v-if="chainState === 'SETTLED' && order.role !== 'ARBITRATOR'"
          :order="order"
          @changed="onChanged"
        />
        <BriefPanel :order="order" :show-shortlist="false" />
      </template>
    </template>

    <template v-if="order" #side>
      <OrderSidePanel :order="order" :time="time" :display-state="displayState" />
    </template>
  </PageLayout>
</template>

<style scoped>
.parties {
  margin: 0;
}
</style>
