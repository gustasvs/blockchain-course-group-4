<script setup lang="ts">
import { computed, ref } from "vue";
import type { ProductArtifactsDto, ProductDto } from "@group4/shared";
import { useSubmit } from "@/shared/composables";
import { runtimeConfig } from "@/shared/config/runtime-config";
import { formatBytes, sha256OfFile } from "@/shared/format";
import {
  AdvisoryChecks,
  AppButton,
  FileField,
  FormStack,
  HashValue,
  InfoTip,
  KeyValueList,
  NoticeBox,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import { sameHash } from "../model/product-view";

const props = defineProps<{ product: ProductDto }>();
const emit = defineEmits<{ uploaded: [matched: boolean] }>();

const limits = computed(() => runtimeConfig.value?.fileLimits);
const finalFile = ref<File | null>(null);
const previewFile = ref<File | null>(null);
const browserHash = ref<string | null>(null);
const result = ref<ProductArtifactsDto | null>(null);
const { submitting, error, submit } = useSubmit();
const hashing = ref(false);
const hashError = ref("");

const tooLarge = computed(() => {
  const max = limits.value;
  if (max === undefined) return false;
  return (
    (finalFile.value?.size ?? 0) > max.maxFinalFileBytes ||
    (previewFile.value?.size ?? 0) > max.maxPreviewSourceBytes
  );
});

async function upload(): Promise<void> {
  const final = finalFile.value;
  if (final === null || tooLarge.value || hashing.value || submitting.value) return;
  result.value = null;
  hashError.value = "";
  hashing.value = true;
  try {
    browserHash.value = await sha256OfFile(final);
  } catch {
    hashError.value = "The file could not be read. Choose it again.";
    return;
  } finally {
    hashing.value = false;
  }
  const preview = previewFile.value;
  const uploaded = await submit((key) => productsApi.uploadArtifacts(props.product.id, final, preview, key));
  if (uploaded !== null) {
    result.value = uploaded;
    emit("uploaded", sameHash(uploaded.contentHash, browserHash.value));
  }
}
</script>

<template>
  <div class="upload">
    <template v-if="product.finalFile">
      <p>
        Current file: {{ product.finalFile.name }} · {{ product.finalFile.mime }} ·
        {{ formatBytes(product.finalFile.sizeBytes) }}
      </p>
      <KeyValueList>
        <dt>Server SHA-256</dt>
        <dd><HashValue :value="product.finalFile.sha256" data-testid="draft-file-hash" /></dd>
        <dt>Preview</dt>
        <dd>{{ product.previewFileId ? "Generated with a watermark" : "None" }}</dd>
      </KeyValueList>
      <AdvisoryChecks :checks="product.checks" />
    </template>

    <FormStack @submit="upload">
      <FileField
        v-model="finalFile"
        label="Product file"
        :max-bytes="limits?.maxFinalFileBytes ?? Number.MAX_SAFE_INTEGER"
        help="The exact file buyers download. It is stored encrypted and never changed. PNG, JPEG, PDF, or ZIP are expected; other types are stored but flagged."
        data-testid="artifact-final"
      />
      <FileField
        v-model="previewFile"
        label="Preview source"
        accept="image/png,image/jpeg"
        optional
        :max-bytes="limits?.maxPreviewSourceBytes ?? Number.MAX_SAFE_INTEGER"
        :help="`A PNG or JPEG of at most ${limits ? Math.round(limits.maxPreviewPixels / 1_000_000) : 20} megapixels. The server makes a watermarked copy for the public page. It is not checked against the product file.`"
        data-testid="artifact-preview"
      />
      <NoticeBox v-if="error || hashError" tone="danger" title="Not uploaded"
        ><p>{{ hashError || error }}</p></NoticeBox
      >
      <template #actions>
        <AppButton
          type="submit"
          :busy="submitting || hashing"
          :disabled="finalFile === null || tooLarge"
          :reason="finalFile === null ? 'Choose the product file first' : 'A file is over its size limit'"
          data-testid="upload-artifacts"
        >
          Upload and check
        </AppButton>
        <InfoTip
          v-if="product.finalFile"
          label="About uploading again"
          text="Uploading again replaces both files in this draft."
        />
      </template>
    </FormStack>

    <template v-if="result">
      <NoticeBox
        v-if="sameHash(result.contentHash, browserHash)"
        tone="ok"
        title="Hash confirmed"
        data-testid="artifact-hash-result"
        data-match="true"
      >
        <p>
          The server stored exactly the file you picked. SHA-256
          <HashValue :value="result.contentHash" />.
        </p>
      </NoticeBox>
      <NoticeBox
        v-else
        tone="danger"
        title="Hash mismatch"
        data-testid="artifact-hash-result"
        data-match="false"
      >
        <p>
          The server reports <HashValue :value="result.contentHash" />, but this browser computed
          <HashValue v-if="browserHash" :value="browserHash" />. Do not publish; upload the file again.
        </p>
      </NoticeBox>
      <AdvisoryChecks :checks="result.checks" data-testid="artifact-checks" />
    </template>
  </div>
</template>

<style scoped>
.upload {
  display: grid;
  gap: var(--space-4);
}

.upload p {
  margin: 0;
}
</style>
