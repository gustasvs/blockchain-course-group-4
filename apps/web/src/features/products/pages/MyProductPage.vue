<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { ProductDto } from "@group4/shared";
import { session } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useLoader } from "@/shared/composables";
import { formatTime } from "@/shared/format";
import {
  AdvisoryChecks,
  AppButton,
  EthAmount,
  HashValue,
  InfoTip,
  KeyValueList,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  StateTag,
  UiDialog,
  UiPanel,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import ArtifactUpload from "../components/ArtifactUpload.vue";
import DraftEditor from "../components/DraftEditor.vue";
import ProductPreview from "../components/ProductPreview.vue";
import PublishedControls from "../components/PublishedControls.vue";
import PublishPanel from "../components/PublishPanel.vue";
import { productState, SOURCE_LABELS } from "../model/product-view";

const route = useRoute();
const router = useRouter();
const id = computed(() => String(route.params["id"]));
const loader = useLoader(() => productsApi.get(id.value));
const product = computed(() => loader.data.value);
watch(id, () => void loader.reload());

// false after a hash mismatch
const uploadMatched = ref(true);
const published = ref(false);
const publishing = ref(false);
const draftDirty = ref(false);
const confirmDelete = ref(false);
const deleting = ref(false);
const deleteError = ref("");

const publishBlocked = computed(() => {
  const current = product.value;
  if (current === null) return "";
  const user = session.value?.user;
  if (user !== undefined && (user.isArbitrator || user.isTreasury))
    return "Arbitrator and treasury accounts cannot publish products.";
  if (current.finalFile === null)
    return current.sourceType === "READY"
      ? "Upload the product file first"
      : "The delivered file of the source order is not stored here";
  if (!uploadMatched.value) return "The uploaded file did not match. Upload it again.";
  if (draftDirty.value) return "Save your changes to the details first";
  return "";
});

function replace(updated: ProductDto): void {
  loader.data.value = updated;
}

function onUploaded(matched: boolean): void {
  uploadMatched.value = matched;
  void loader.reload();
}

function onPublished(updated: ProductDto): void {
  published.value = true;
  publishing.value = false;
  replace(updated);
}

async function remove(): Promise<void> {
  deleting.value = true;
  deleteError.value = "";
  try {
    await productsApi.remove(id.value);
    await router.push({ name: "my-products" });
  } catch (caught) {
    deleteError.value = errorMessage(caught);
  } finally {
    deleting.value = false;
  }
}

// not version: finalizing bumps it
const draftFingerprint = computed(() => {
  const draft = product.value;
  if (draft === null || draft === undefined) return "";
  return [
    draft.title,
    draft.description,
    draft.priceWei,
    draft.finalFile?.sha256 ?? "",
    draft.previewFileId ?? "",
  ].join("|");
});
</script>

<template>
  <LoadingCursor v-if="!product && loader.loading.value" label="Loading product" />
  <PageLayout v-else-if="!product" title="Manage product">
    <NoticeBox tone="danger" title="Product not available"
      ><p>{{ loader.error.value || "This product does not exist." }}</p></NoticeBox
    >
  </PageLayout>
  <PageLayout v-else-if="!product.isCreator" title="Manage product">
    <NoticeBox tone="danger" title="Not your product"
      ><p>Only the creator can manage this product.</p></NoticeBox
    >
  </PageLayout>

  <PageLayout v-else :title="product.title">
    <template #lead>
      <p>{{ SOURCE_LABELS[product.sourceType] }}</p>
    </template>
    <template #actions>
      <AppButton
        v-if="product.status === 'PUBLISHED'"
        kind="text"
        :to="{ name: 'product', params: { id: product.id } }"
        data-testid="view-public-product"
        >Public page</AppButton
      >
      <AppButton kind="text" :to="{ name: 'my-products' }">My products</AppButton>
    </template>

    <div class="stack">
      <NoticeBox v-if="published" tone="ok" title="Published" data-testid="product-published">
        <p>
          {{ product.hidden ? "Published, but hidden from the catalogue." : "Your product is now for sale." }}
        </p>
      </NoticeBox>
      <NoticeBox
        v-if="product.status === 'PUBLISHED' && !product.fileAvailable"
        tone="warn"
        title="Not shown in the catalogue"
      >
        <p>The product file is missing on the server, so buyers cannot find it.</p>
      </NoticeBox>
      <NoticeBox
        v-else-if="product.status === 'PUBLISHED' && !product.metadataAvailable"
        tone="warn"
        title="Details may not match"
      >
        <p>
          The server has no matching title and description for this product, so it may not show correctly.
        </p>
      </NoticeBox>
      <NoticeBox
        v-if="product.hidden"
        tone="danger"
        title="Hidden from the catalogue"
        data-testid="product-hidden"
      >
        <p>
          Buyers who hold a licence keep it.
          <InfoTip
            label="Why it is hidden"
            text="Its file matches a commission delivery without a resale-permitted licence, or a moderator hid it after a report. If you think this is wrong, write to the contact address on the About page."
          />
        </p>
      </NoticeBox>

      <template v-if="product.status === 'DRAFT'">
        <UiPanel label="1 Details">
          <DraftEditor :product="product" @saved="replace" @dirty="draftDirty = $event" />
        </UiPanel>

        <UiPanel
          label="2 File and preview"
          :hint="
            product.sourceType === 'READY'
              ? undefined
              : 'A commissioned product uses the file you delivered in its source order. Nothing is uploaded; the contract checks that the hashes are the delivered ones.'
          "
        >
          <ArtifactUpload v-if="product.sourceType === 'READY'" :product="product" @uploaded="onUploaded" />
          <template v-else>
            <KeyValueList v-if="product.finalFile">
              <dt>Delivered file</dt>
              <dd>{{ product.finalFile.name }}</dd>
              <dt>SHA-256</dt>
              <dd><HashValue :value="product.finalFile.sha256" /></dd>
              <dt>Source order</dt>
              <dd>
                <RouterLink
                  v-if="product.sourceOrderId"
                  :to="{ name: 'order', params: { id: product.sourceOrderId } }"
                  >Open the order</RouterLink
                >
              </dd>
            </KeyValueList>
            <NoticeBox v-else tone="warn" title="File missing"
              ><p>The delivered file of the source order is not stored here.</p></NoticeBox
            >
          </template>
          <ProductPreview :file-id="product.previewFileId" class="preview" />
        </UiPanel>

        <UiPanel label="3 Review and publish">
          <PublishPanel
            :key="draftFingerprint"
            :product="product"
            :blocked-reason="publishBlocked"
            @published="onPublished"
            @publishing="publishing = $event"
          />
        </UiPanel>

        <UiPanel
          label="Delete"
          hint="A draft can be deleted until it is published. A published product cannot be deleted, only taken off sale."
        >
          <AppButton
            kind="danger"
            :disabled="publishing"
            reason="The product is being published"
            data-testid="delete-draft"
            @click="confirmDelete = true"
            >Delete draft</AppButton
          >
        </UiPanel>
      </template>

      <template v-else>
        <UiPanel
          label="Sales"
          hint="Changes apply to new sales only. Everyone who bought a licence keeps it and can still download the file, whatever the price or state."
        >
          <PublishedControls
            v-if="product.productKey"
            :product="product"
            :product-key="product.productKey"
            @changed="replace"
          />
        </UiPanel>
        <UiPanel label="Preview">
          <AdvisoryChecks :checks="product.checks" />
          <ProductPreview :file-id="product.previewFileId" />
        </UiPanel>
      </template>
    </div>

    <template #side>
      <UiPanel label="Product">
        <KeyValueList>
          <dt>State</dt>
          <dd data-testid="my-product-state"><StateTag :state="productState(product)" /></dd>
          <dt>Price</dt>
          <dd><EthAmount :wei="product.priceWei" strong /></dd>
          <dt>Published</dt>
          <dd>{{ product.publishedAt === null ? "Not yet" : formatTime(product.publishedAt) }}</dd>
          <dt>File SHA-256</dt>
          <dd>
            <HashValue
              v-if="product.contentHash ?? product.finalFile?.sha256"
              :value="product.contentHash ?? product.finalFile?.sha256 ?? ''"
            />
            <span v-else>-</span>
          </dd>
          <dt>Product key</dt>
          <dd><HashValue v-if="product.productKey" :value="product.productKey" /><span v-else>-</span></dd>
        </KeyValueList>
      </UiPanel>
    </template>

    <UiDialog :open="confirmDelete" title="Delete this draft?" @close="confirmDelete = false">
      <p>The draft and its uploaded files are removed. This cannot be undone.</p>
      <NoticeBox v-if="deleteError" tone="danger" title="Not deleted"
        ><p>{{ deleteError }}</p></NoticeBox
      >
      <template #actions>
        <AppButton kind="danger" :busy="deleting" data-testid="confirm-delete-draft" @click="remove"
          >Delete draft</AppButton
        >
        <AppButton kind="text" @click="confirmDelete = false">Keep it</AppButton>
      </template>
    </UiDialog>
  </PageLayout>
</template>

<style scoped>
.stack {
  display: grid;
  gap: var(--space-6);
}

.stack p {
  margin: 0 0 var(--space-4);
  max-width: var(--measure);
}

.preview {
  margin-top: var(--space-4);
}
</style>
