<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { ZERO_HASH } from "@group4/shared";
import type { FinalizeProductDto, ProductDto } from "@group4/shared";
import { currentWallet } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useTransaction } from "@/shared/chain";
import { useRunning, useSubmit, waitForIndexed } from "@/shared/composables";
import { runtimeConfig } from "@/shared/config/runtime-config";
import { formatPercentBps } from "@/shared/format";
import {
  ActionRow,
  AppButton,
  EthAmount,
  HashValue,
  InfoTip,
  KeyValueList,
  NoticeBox,
  TransactionProgress,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import { publishProductCall } from "../chain/product-chain";
import { checkFinalizedTerms, sameHash } from "../model/product-view";

const props = defineProps<{ product: ProductDto; blockedReason: string }>();
const emit = defineEmits<{ published: [product: ProductDto]; publishing: [active: boolean] }>();

const finalized = ref<FinalizeProductDto | null>(null);
const notice = ref("");
const { error, submit } = useSubmit();
const tx = useTransaction();
const { running, run } = useRunning<"FINALIZE" | "PUBLISH">();
const config = runtimeConfig;
let alive = true;
onUnmounted(() => {
  alive = false;
});

const problems = computed(() => {
  const terms = finalized.value;
  const deploymentId = config.value?.deploymentId;
  if (terms === null || deploymentId === undefined || currentWallet.value === null) return [];
  const found = checkFinalizedTerms(terms, deploymentId, currentWallet.value);
  if (
    props.product.finalFile !== null &&
    !sameHash(terms.terms.contentHash, props.product.finalFile.sha256)
  ) {
    found.push("The uploaded file does not match these terms. Upload it again and review again.");
  }
  if (terms.terms.priceWei !== props.product.priceWei)
    found.push("The price in the terms is not the draft's price. Review again.");
  return found;
});

// earlier results are cleared when the new one arrives, not on press
function finalize(): void {
  void run("FINALIZE", async () => {
    const result = await submit((key) => productsApi.finalize(props.product.id, key));
    tx.reset();
    notice.value = "";
    finalized.value = result;
  });
}

function publish(): void {
  const terms = finalized.value;
  if (terms === null || problems.value.length > 0) return;
  emit("publishing", true);
  void run("PUBLISH", async () => {
    notice.value = await publishTerms(terms);
  });
}

// the notice to show, empty if none
async function publishTerms(terms: FinalizeProductDto): Promise<string> {
  const label = terms.sourceOrderKey === null ? "Publish the product" : "Publish the commissioned product";
  try {
    const mined = await tx.run({
      label,
      expectedWallet: currentWallet.value,
      ...publishProductCall(terms),
    });
    if (mined === null) {
      if (alive) emit("publishing", false);
      return "";
    }
    const indexed = await waitForIndexed(mined.blockNumber, () => productsApi.get(props.product.id));
    if (indexed !== null && indexed.status === "PUBLISHED") {
      emit("published", indexed);
      return "";
    }
    void keepChecking();
    return "Your product is published. It can take a few seconds to show here.";
  } catch (caught) {
    if (alive) emit("publishing", false);
    return errorMessage(caught);
  }
}

async function keepChecking(): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (alive && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (!alive) return;
    const latest = await productsApi.get(props.product.id).catch(() => null);
    if (latest?.status === "PUBLISHED") {
      notice.value = "";
      emit("published", latest);
      return;
    }
  }
  if (alive) emit("publishing", false);
}
</script>

<template>
  <div class="publish">
    <template v-if="finalized === null">
      <NoticeBox v-if="error" tone="danger" title="Not reviewed"
        ><p>{{ error }}</p></NoticeBox
      >
      <ActionRow>
        <AppButton
          :busy="running === 'FINALIZE'"
          :disabled="blockedReason !== ''"
          :reason="blockedReason"
          data-testid="finalize-product"
          @click="finalize"
        >
          Review
        </AppButton>
        <InfoTip
          label="About reviewing"
          text="Reviewing locks in the title, description, file, and preview for publishing. Once published, only the price and whether the product is for sale can change. If you edit the draft after reviewing, review again."
        />
      </ActionRow>
    </template>

    <template v-else>
      <p>Check the details before publishing:</p>
      <KeyValueList data-testid="publish-summary">
        <dt>Price</dt>
        <dd><EthAmount :wei="finalized.terms.priceWei" strong /></dd>
        <dt>Platform fee</dt>
        <dd>{{ formatPercentBps(config?.feeBps ?? 0) }} of each sale, deducted from your share</dd>
        <dt>Licence</dt>
        <dd>Non-exclusive, version {{ config?.licenceTemplates.nonExclusive.version ?? 1 }}</dd>
        <dt>
          Source
          <InfoTip
            v-if="finalized.sourceOrderKey"
            label="Resale rule"
            text="Only the order's seller can publish it, after the order is settled with a resale-permitted licence, with exactly the delivered file, and only once per order."
          />
        </dt>
        <dd>{{ finalized.sourceOrderKey ? "A commission you delivered" : "Ready-made work" }}</dd>
      </KeyValueList>
      <details class="technical">
        <summary>Technical details</summary>
        <KeyValueList>
          <dt>Creator</dt>
          <dd><HashValue :value="finalized.terms.creator" /></dd>
          <dt>Licence hash</dt>
          <dd><HashValue :value="finalized.terms.licenceTemplateHash" /></dd>
          <dt>File SHA-256</dt>
          <dd><HashValue :value="finalized.terms.contentHash" /></dd>
          <dt>Preview hash</dt>
          <dd>
            <HashValue
              v-if="finalized.terms.previewHash !== ZERO_HASH"
              :value="finalized.terms.previewHash"
            /><span v-else>No preview</span>
          </dd>
          <dt>Manifest hash</dt>
          <dd><HashValue :value="finalized.terms.manifestHash" /></dd>
          <dt>Metadata hash</dt>
          <dd><HashValue :value="finalized.terms.metadataHash" /></dd>
          <template v-if="finalized.sourceOrderKey">
            <dt>Source order</dt>
            <dd><HashValue :value="finalized.sourceOrderKey" /></dd>
          </template>
          <dt>Product key</dt>
          <dd><HashValue :value="finalized.productKey" /></dd>
        </KeyValueList>
      </details>
      <NoticeBox
        v-if="problems.length > 0"
        tone="danger"
        title="Something does not match"
        data-testid="publish-problems"
      >
        <ul>
          <li v-for="problem in problems" :key="problem">{{ problem }}</li>
        </ul>
      </NoticeBox>
      <NoticeBox v-else tone="ok" title="Checked">
        <p>Your browser checked the file, price, and licence, and they match.</p>
      </NoticeBox>

      <ActionRow>
        <AppButton
          kind="primary"
          :busy="running === 'PUBLISH'"
          :disabled="running !== null || problems.length > 0 || blockedReason !== ''"
          :reason="problems.length > 0 ? 'Something does not match' : blockedReason"
          data-testid="publish-product"
          @click="publish"
        >
          Publish for sale
        </AppButton>
        <AppButton
          kind="text"
          :busy="running === 'FINALIZE'"
          :disabled="running !== null"
          data-testid="refinalize-product"
          @click="finalize"
          >Review again</AppButton
        >
      </ActionRow>
    </template>

    <TransactionProgress :state="tx.state.value" :busy="running === 'PUBLISH'" />
    <NoticeBox v-if="notice" tone="warn" title="Not shown yet"
      ><p>{{ notice }}</p></NoticeBox
    >
  </div>
</template>

<style scoped>
.publish {
  display: grid;
  gap: var(--space-4);
}

.publish p {
  margin: 0;
  max-width: var(--measure);
}

ul {
  margin: 0;
  padding-left: var(--space-6);
}

.technical summary {
  cursor: pointer;
  color: var(--color-text-strong);
  margin-bottom: var(--space-3);
}
</style>
