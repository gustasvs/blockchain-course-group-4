<script setup lang="ts">
import { computed, ref } from "vue";
import type { ProductDto } from "@group4/shared";
import { currentWallet } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useTransaction } from "@/shared/chain";
import type { MinedTransaction, TransactionRequest } from "@/shared/chain";
import { useLoader, useRunning, waitForIndexed } from "@/shared/composables";
import { formatEth } from "@/shared/format";
import {
  ActionRow,
  AppButton,
  EthAmount,
  EthField,
  KeyValueList,
  LoadingCursor,
  NoticeBox,
  TransactionProgress,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import { readLiveProduct, setActiveCall, setPriceCall } from "../chain/product-chain";

const props = defineProps<{ product: ProductDto; productKey: string }>();
const emit = defineEmits<{ changed: [product: ProductDto] }>();

const live = useLoader(() => readLiveProduct(props.productKey));
const tx = useTransaction();
const { running, run } = useRunning<"PRICE" | "ACTIVE">();
const newPrice = ref<string | null>(null);
const notice = ref("");

const priceReason = computed(() => {
  if (newPrice.value === null) return "Enter the new price";
  if (live.data.value !== null && BigInt(newPrice.value) === live.data.value.priceWei)
    return "That is the current price";
  return "";
});

// the notice is replaced when the attempt ends, so a retry does not collapse and reopen it
function apply(key: "PRICE" | "ACTIVE", request: Omit<TransactionRequest, "expectedWallet">): void {
  void run(key, async () => {
    notice.value = await send(request);
  });
}

// the notice to show, empty if none
async function send(request: Omit<TransactionRequest, "expectedWallet">): Promise<string> {
  const mined: MinedTransaction | null = await tx.run({
    ...request,
    expectedWallet: currentWallet.value,
  });
  if (mined === null) return "";
  try {
    await live.reload();
    const indexed = await waitForIndexed(mined.blockNumber, () => productsApi.get(props.product.id));
    if (indexed !== null) emit("changed", indexed);
    if (indexed === null || indexed.indexedBlock < mined.blockNumber)
      return "Done. It can take a few seconds to show here.";
    return "";
  } catch (caught) {
    return errorMessage(caught);
  }
}

function changePrice(): void {
  if (newPrice.value === null) return;
  apply("PRICE", {
    label: "Change the price",
    ...setPriceCall(props.productKey, BigInt(newPrice.value)),
  });
}

function setActive(active: boolean): void {
  apply("ACTIVE", {
    label: active ? "Resume sales" : "Stop sales",
    ...setActiveCall(props.productKey, active),
  });
}
</script>

<template>
  <div class="controls">
    <LoadingCursor v-if="live.loading.value && !live.data.value" label="Reading the contract" />
    <NoticeBox v-else-if="live.error.value" tone="danger" title="The contract could not be read"
      ><p>{{ live.error.value }}</p></NoticeBox
    >
    <NoticeBox v-else-if="!live.data.value" tone="danger" title="Not on-chain"
      ><p>The contract has no record of this product.</p></NoticeBox
    >
    <template v-else>
      <KeyValueList>
        <dt>Price now</dt>
        <dd><EthAmount :wei="live.data.value.priceWei" strong data-testid="live-price" /></dd>
        <dt>Sales</dt>
        <dd data-testid="live-active">
          <template v-if="!live.data.value.active">Stopped: no one can buy it</template>
          <template v-else-if="product.hidden">Open, but hidden from the catalogue</template>
          <template v-else>Open: anyone can buy it</template>
        </dd>
      </KeyValueList>

      <div class="price">
        <EthField v-model="newPrice" label="New price" data-testid="new-price" />
        <ActionRow>
          <AppButton
            :busy="running === 'PRICE'"
            :disabled="running !== null || priceReason !== ''"
            :reason="priceReason"
            data-testid="change-price"
            @click="changePrice"
          >
            Change price{{ newPrice ? ` to ${formatEth(newPrice)}` : "" }}
          </AppButton>
        </ActionRow>
      </div>

      <ActionRow>
        <AppButton
          v-if="live.data.value.active"
          kind="danger"
          :busy="running === 'ACTIVE'"
          :disabled="running !== null"
          data-testid="deactivate-product"
          @click="setActive(false)"
        >
          Stop sales
        </AppButton>
        <AppButton
          v-else
          :busy="running === 'ACTIVE'"
          :disabled="running !== null"
          data-testid="activate-product"
          @click="setActive(true)"
          >Resume sales</AppButton
        >
      </ActionRow>
    </template>

    <TransactionProgress :state="tx.state.value" :busy="running !== null" />
    <NoticeBox v-if="notice" tone="warn" title="Not shown yet"
      ><p>{{ notice }}</p></NoticeBox
    >
  </div>
</template>

<style scoped>
.controls,
.price {
  display: grid;
  gap: var(--space-4);
}
</style>
