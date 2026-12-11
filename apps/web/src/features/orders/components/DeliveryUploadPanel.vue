<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { deliveryContentHash, FILE_LIMITS } from "@group4/shared";
import type { DeliveryDraftDto, DeliveryDto, OrderDto, UploadDeliveryDto } from "@group4/shared";
import { currentWallet } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useTransaction } from "@/shared/chain";
import { useRunning, useSubmit } from "@/shared/composables";
import { formatBytes, formatDuration, formatTime, sha256OfFile } from "@/shared/format";
import {
  ActionRow,
  AdvisoryChecks,
  AppButton,
  DeadlineCountdown,
  FormStack,
  HashValue,
  InfoTip,
  KeyValueList,
  NoticeBox,
  SelectField,
  TransactionProgress,
  UiDialog,
  UiPanel,
} from "@/shared/ui";
import { runtimeConfig } from "@/shared/config/runtime-config";
import { ordersApi } from "../api/orders-api";
import { submitDeliveryTx } from "../chain/order-chain";
import { entryProblem } from "../model/delivery-entries";
import type { DeliveryEntry } from "../model/delivery-entries";
import type { ActionMap } from "../model/order-actions";
import DeliveryFileList from "./DeliveryFileList.vue";
import DeliveryFilesEditor from "./DeliveryFilesEditor.vue";
import HashOnlySubmit from "./HashOnlySubmit.vue";

const props = defineProps<{
  order: OrderDto;
  delivery: DeliveryDto | null;
  actions: ActionMap;
  primary: boolean;
  // awaited: busy until the page shows the result
  onChanged?: () => unknown;
  onMined?: (blockNumber: number) => unknown;
}>();

const limits = computed(() => runtimeConfig.value?.fileLimits);
const maxFinal = computed(() => limits.value?.maxFinalFileBytes ?? FILE_LIMITS.defaultMaxFinalFileBytes);
const maxPreview = computed(() => limits.value?.maxPreviewSourceBytes ?? FILE_LIMITS.maxPreviewSourceBytes);
const maxFiles = computed(() => limits.value?.maxDeliveryFiles ?? FILE_LIMITS.maxDeliveryFiles);

const entries = ref<DeliveryEntry[]>([]);
const upload = useSubmit();
const tx = useTransaction();
const { running, run } = useRunning<"UPLOAD" | "SUBMIT" | "SUBMIT_HASHES" | "REMOVE">();
// by delivery id
const browserHashes = ref<Record<string, string>>({});
const lastUpload = ref<UploadDeliveryDto | null>(null);
const selectedId = ref("");
const removeError = ref("");

const uploadAction = computed(() => props.actions.UPLOAD_DELIVERY);
const submitAction = computed(() => props.actions.SUBMIT_DELIVERY);
const onChain = computed(() => props.delivery?.onChain ?? null);
const drafts = computed<DeliveryDraftDto[]>(() => props.delivery?.drafts ?? []);
const fileMissing = computed(
  () => props.delivery?.checks.some((check) => check.code === "FILE_MISSING") ?? false
);
const reviewSeconds = computed(() => Number(props.order.offer?.terms.reviewDuration ?? 0));

// newest unless one was picked
watch(
  drafts,
  (list) => {
    if (!list.some((draft) => draft.deliveryId === selectedId.value))
      selectedId.value = list[list.length - 1]?.deliveryId ?? "";
  },
  { immediate: true }
);

const selected = computed(() => drafts.value.find((draft) => draft.deliveryId === selectedId.value) ?? null);
const draftOptions = computed(() =>
  drafts.value.map((draft) => ({
    value: draft.deliveryId,
    label:
      draft.files.length > 1
        ? `${draft.files.length} files · ${formatBytes(draft.files.reduce((sum, f) => sum + f.file.sizeBytes, 0))} · ${formatTime(draft.createdAt)}`
        : `${draft.finalFile.name} · ${formatBytes(draft.finalFile.sizeBytes)} · ${formatTime(draft.createdAt)}`,
  }))
);
const selectedBrowserHash = computed(() =>
  selected.value === null ? null : (browserHashes.value[selected.value.deliveryId] ?? null)
);
const hashMismatch = computed(
  () =>
    selected.value !== null &&
    selectedBrowserHash.value !== null &&
    selectedBrowserHash.value !== selected.value.contentHash
);

const hasProblem = computed(() =>
  entries.value.some((entry) => entryProblem(entry, maxFinal.value, maxPreview.value) !== "")
);
const uploadReason = computed(() => {
  if (uploadAction.value?.enabled === false) return uploadAction.value.reason;
  if (entries.value.length === 0) return "Choose the files to deliver first";
  if (hasProblem.value) return "Fix the files marked in red first";
  return "";
});
const submitReason = computed(() => {
  if (submitAction.value?.enabled === false) return submitAction.value.reason;
  if (selected.value === null) return "Upload the file first, or submit a hash without upload below";
  if (hashMismatch.value) return "These files do not match the upload. Upload them again.";
  return "";
});
// one primary at a time
const primaryIsSubmit = computed(
  () => props.primary && submitAction.value !== undefined && selected.value !== null
);

const onChainMismatch = ref<string | null>(null);
const confirmingSubmit = ref(false);

function send(): void {
  const picked = entries.value;
  if (picked.length === 0 || uploadReason.value !== "") return;
  void run("UPLOAD", async () => {
    // same rule as the server: one file's SHA-256, or the SHA-256 of the list
    const localHash = deliveryContentHash(await Promise.all(picked.map((entry) => sha256OfFile(entry.file))));
    onChainMismatch.value =
      onChain.value !== null && onChain.value.contentHash !== localHash ? localHash : null;
    const result = await upload.submit((key) => ordersApi.uploadDelivery(props.order.id, picked, key));
    if (result === null) return;
    browserHashes.value = { ...browserHashes.value, [result.deliveryId]: localHash };
    lastUpload.value = result;
    selectedId.value = result.deliveryId;
    entries.value = [];
    await props.onChanged?.();
  });
}

function submitSelected(): void {
  confirmingSubmit.value = false;
  const draft = selected.value;
  if (draft === null || submitReason.value !== "") return;
  void run("SUBMIT", async () => {
    const mined = await tx.run(
      submitDeliveryTx(props.order, draft.contentHash, draft.manifestHash, currentWallet.value)
    );
    if (mined !== null) await props.onMined?.(mined.blockNumber);
  });
}

function submitHashes(contentHash: string, manifestHash: string): void {
  if (submitAction.value?.enabled !== true) return;
  void run("SUBMIT_HASHES", async () => {
    const mined = await tx.run(submitDeliveryTx(props.order, contentHash, manifestHash, currentWallet.value));
    if (mined !== null) await props.onMined?.(mined.blockNumber);
  });
}

function removeDraft(draft: DeliveryDraftDto): void {
  removeError.value = "";
  void run("REMOVE", async () => {
    try {
      await ordersApi.removeDraft(props.order.id, draft.deliveryId);
      await props.onChanged?.();
    } catch (error) {
      removeError.value = errorMessage(error);
    }
  });
}
</script>

<template>
  <UiPanel label="Your delivery" data-testid="delivery-upload">
    <template v-if="submitAction" #hint>
      The buyer sees only watermarked, low-resolution previews until they accept. Uploading changes nothing
      on-chain: the review window of
      {{ formatDuration(reviewSeconds) }} starts when you submit the delivery.
    </template>
    <template v-if="submitAction">
      <p v-if="order.chain">
        <DeadlineCountdown :deadline="order.chain.deliveryDeadline" label="Delivery deadline" />
      </p>
    </template>
    <template v-else-if="fileMissing">
      <NoticeBox tone="warn" title="The buyer cannot download this">
        <p>No stored files match this delivery. Upload exactly the same files again.</p>
      </NoticeBox>
      <p v-if="onChain">On-chain content hash <HashValue :value="onChain.contentHash" /></p>
    </template>
    <p v-else>Delivery submitted. Only exactly the files you submitted count.</p>

    <FormStack v-if="uploadAction" @submit="send">
      <DeliveryFilesEditor
        v-model="entries"
        :max-files="maxFiles"
        :max-final="maxFinal"
        :max-example="maxPreview"
        :disabled="running !== null"
      />
      <NoticeBox v-if="upload.error.value" tone="danger" title="Upload failed"
        ><p>{{ upload.error.value }}</p></NoticeBox
      >
      <NoticeBox v-if="onChainMismatch" tone="warn" title="These are not the files you submitted">
        <p>They differ from the submitted delivery, so they will not clear the warning.</p>
      </NoticeBox>
      <template #actions>
        <AppButton
          :kind="primary && !primaryIsSubmit ? 'primary' : 'secondary'"
          type="submit"
          :busy="running === 'UPLOAD'"
          :disabled="uploadReason !== '' || running !== null"
          :reason="uploadReason"
          data-testid="upload-delivery"
        >
          Upload
        </AppButton>
      </template>
    </FormStack>
  </UiPanel>

  <UiPanel v-if="submitAction && drafts.length > 0" label="Send to the buyer">
    <SelectField
      v-if="drafts.length > 1"
      v-model="selectedId"
      label="Upload to submit"
      :options="draftOptions"
      data-testid="delivery-draft"
    />
    <template v-if="selected">
      <p class="muted note">This is what the buyer will see before accepting.</p>
      <DeliveryFileList :files="selected.files" />
      <AdvisoryChecks v-if="selected.files.length === 1" :checks="selected.checks" />
      <KeyValueList>
        <dt>File check</dt>
        <dd
          data-testid="upload-hash-match"
          :data-result="selectedBrowserHash === null ? 'unknown' : hashMismatch ? 'mismatch' : 'match'"
        >
          <template v-if="selectedBrowserHash === null"
            ><span class="muted">Not checked: uploaded earlier</span></template
          >
          <template v-else-if="hashMismatch"
            ><span class="bad">Does not match your files.</span> Upload them again.</template
          >
          <template v-else><span class="good">Matches</span>: the server stored exactly your files</template>
        </dd>
      </KeyValueList>
      <details class="technical">
        <summary>Technical details</summary>
        <KeyValueList>
          <dt>Content hash</dt>
          <dd><HashValue :value="selected.contentHash" /></dd>
          <dt>Your browser's SHA-256</dt>
          <dd><HashValue v-if="selectedBrowserHash" :value="selectedBrowserHash" /><span v-else>-</span></dd>
          <dt>Manifest hash</dt>
          <dd><HashValue :value="selected.manifestHash" /></dd>
        </KeyValueList>
      </details>
    </template>
    <ActionRow>
      <AppButton
        :kind="primaryIsSubmit ? 'primary' : 'secondary'"
        :busy="running === 'SUBMIT'"
        :disabled="submitReason !== '' || running !== null"
        :reason="submitReason"
        data-testid="submit-delivery"
        @click="confirmingSubmit = true"
      >
        Submit the delivery
      </AppButton>
      <InfoTip
        v-if="selected"
        label="About submitting the delivery"
        :text="`Submitting is final: it records these files on-chain and starts the buyer's ${formatDuration(reviewSeconds)} review window. One submission per order.`"
      />
      <AppButton
        v-if="selected && !selected.confirmed"
        kind="text"
        :busy="running === 'REMOVE'"
        :disabled="running !== null"
        data-testid="remove-draft"
        @click="removeDraft(selected)"
      >
        Delete this upload
      </AppButton>
    </ActionRow>
    <NoticeBox v-if="removeError" tone="danger" title="Not deleted"
      ><p>{{ removeError }}</p></NoticeBox
    >
    <UiDialog :open="confirmingSubmit" title="Submit the delivery?" @close="confirmingSubmit = false">
      <p>
        This is final and can be done once per order. The buyer's {{ formatDuration(reviewSeconds) }} review
        window starts now.
      </p>
      <template #actions>
        <ActionRow>
          <AppButton kind="primary" data-testid="confirm-submit-delivery" @click="submitSelected"
            >Submit</AppButton
          >
          <AppButton kind="text" @click="confirmingSubmit = false">Not yet</AppButton>
        </ActionRow>
      </template>
    </UiDialog>
  </UiPanel>

  <HashOnlySubmit
    v-if="submitAction"
    :order="order"
    :enabled="submitAction.enabled && running === null"
    :busy="running === 'SUBMIT_HASHES'"
    :reason="submitAction.reason ?? ''"
    @submit="submitHashes"
  />

  <TransactionProgress :state="tx.state.value" :busy="running === 'SUBMIT' || running === 'SUBMIT_HASHES'" />
  <NoticeBox
    v-if="!submitAction && lastUpload && lastUpload.checks.length > 0"
    tone="warn"
    title="The server noted something about your upload"
  >
    <AdvisoryChecks :checks="lastUpload.checks" />
  </NoticeBox>
</template>

<style scoped>
.note {
  margin: 0 0 var(--space-3);
  font-size: var(--text-small);
}

.good {
  color: var(--color-ok);
}

.bad {
  color: var(--color-danger);
}

.technical {
  margin-top: var(--space-3);
}

.technical summary {
  cursor: pointer;
  color: var(--color-text-strong);
}
</style>
