<script setup lang="ts">
import { computed, ref } from "vue";
import type { ProductDto } from "@group4/shared";
import { currentWallet, session } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useTransaction } from "@/shared/chain";
import { useRunning, waitForIndexed } from "@/shared/composables";
import { formatEth } from "@/shared/format";
import {
  ActionRow,
  AppButton,
  EthAmount,
  HashValue,
  InfoTip,
  KeyValueList,
  NoticeBox,
  TransactionProgress,
  UiPanel,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import { buyProductCall } from "../chain/product-chain";
import type { LiveProduct } from "../chain/product-chain";

const props = defineProps<{ product: ProductDto; live: LiveProduct; licensedOnChain: boolean }>();
const emit = defineEmits<{ purchased: [product: ProductDto, txHash: string]; changed: [] }>();

const tx = useTransaction();
const { running, run } = useRunning<"BUY">();
const open = ref(false);
const notice = ref("");

// empty when buying is allowed
const blocked = computed(() => {
  const user = session.value?.user;
  if (user === undefined) return "Log in to buy this product.";
  if (props.product.isCreator || props.live.creator === user.wallet)
    return "You cannot buy your own product.";
  if (user.isArbitrator || user.isTreasury) return "Arbitrator and treasury accounts cannot buy products.";
  if (props.product.owned || props.licensedOnChain) return "You already hold a licence for this product.";
  if (!props.live.active) return "The creator has paused sales of this product.";
  if (!props.product.fileAvailable)
    return "The server does not hold this product's file, so it is not sold here.";
  return "";
});

function buy(): void {
  const productKey = props.product.productKey;
  if (productKey === null) return;
  // replaced only when this attempt ends, so a retry does not collapse and reopen it
  void run("BUY", async () => {
    notice.value = await purchase(productKey);
  });
}

// the notice to show, empty if none
async function purchase(productKey: string): Promise<string> {
  // stale price fails simulation before wallet opens
  const mined = await tx.run({
    label: "Buy the product",
    expectedWallet: currentWallet.value,
    ...buyProductCall(productKey, props.live.priceWei),
  });
  if (mined === null) {
    if (tx.state.value.stage === "reverted") emit("changed");
    return "";
  }
  try {
    const indexed = await waitForIndexed(mined.blockNumber, () => productsApi.get(props.product.id));
    if (indexed !== null && indexed.owned) {
      emit("purchased", indexed, mined.hash);
      return "";
    }
    return "Your purchase went through. It can take a few seconds to show here; reload the page if the download does not appear.";
  } catch (caught) {
    return errorMessage(caught);
  }
}
</script>

<template>
  <UiPanel label="Buy" data-testid="checkout">
    <template v-if="blocked">
      <AppButton
        v-if="!session"
        kind="primary"
        :to="{ name: 'login', query: { next: `/products/${product.id}` } }"
        data-testid="login-to-buy"
        >Log in to buy</AppButton
      >
      <AppButton v-else kind="primary" disabled :reason="blocked" data-testid="buy-product"
        >Buy for {{ formatEth(live.priceWei) }}</AppButton
      >
    </template>

    <AppButton v-else-if="!open" kind="primary" data-testid="buy-product" @click="open = true"
      >Buy for {{ formatEth(live.priceWei) }}</AppButton
    >

    <div v-else class="summary" data-testid="checkout-summary">
      <KeyValueList>
        <dt>Seller</dt>
        <dd>{{ product.creatorName }} · <HashValue :value="product.creatorWallet" /></dd>
        <dt>You pay</dt>
        <dd><EthAmount :wei="live.priceWei" strong data-testid="checkout-price" /> plus network gas</dd>
        <dt>File SHA-256</dt>
        <dd><HashValue v-if="product.contentHash" :value="product.contentHash" /><span v-else>-</span></dd>
      </KeyValueList>
      <ActionRow>
        <AppButton kind="primary" :busy="running !== null" data-testid="confirm-purchase" @click="buy">
          Pay {{ formatEth(live.priceWei) }}
        </AppButton>
        <InfoTip label="What you get">
          The licence is recorded on-chain for your wallet, and the clean file can be downloaded from this
          page. There is no refund: a product purchase settles at once and has no dispute process.
        </InfoTip>
        <AppButton
          kind="text"
          :disabled="running !== null"
          data-testid="cancel-purchase"
          @click="open = false"
          >Cancel</AppButton
        >
      </ActionRow>
    </div>

    <TransactionProgress :state="tx.state.value" :busy="running !== null" />
    <NoticeBox v-if="notice" tone="warn" title="Not shown yet" data-testid="checkout-notice"
      ><p>{{ notice }}</p></NoticeBox
    >
  </UiPanel>
</template>

<style scoped>
.summary {
  display: grid;
  gap: var(--space-4);
}

.summary p {
  margin: 0;
}
</style>
