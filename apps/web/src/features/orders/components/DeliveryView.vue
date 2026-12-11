<script setup lang="ts">
import { computed } from "vue";
import type { DeliveryDto, OrderDto } from "@group4/shared";
import {
  ActionRow,
  AdvisoryChecks,
  AppButton,
  HashValue,
  InfoTip,
  KeyValueList,
  NoticeBox,
  UiPanel,
} from "@/shared/ui";
import type { ActionMap } from "../model/order-actions";
import DeliveryFileList from "./DeliveryFileList.vue";
import FileHashCheck from "./FileHashCheck.vue";

const props = defineProps<{
  order: OrderDto;
  delivery: DeliveryDto;
  actions: ActionMap;
  primary: boolean;
}>();

const onChain = computed(() => props.delivery.onChain);
const confirmed = computed(() => props.delivery.confirmed);
const fileMissing = computed(() => props.delivery.checks.some((check) => check.code === "FILE_MISSING"));
const download = computed(() => props.actions.DOWNLOAD_FINAL);
const showDownload = computed(() => confirmed.value !== null && props.delivery.canDownloadFinal);
const files = computed(() => confirmed.value?.files ?? []);
const several = computed(() => files.value.length > 1);
const canSeeDownloads = computed(
  () => showDownload.value && (props.order.role !== "BUYER" || download.value !== undefined)
);
</script>

<template>
  <UiPanel label="Delivery" data-testid="delivery-view">
    <div data-testid="delivery-checks">
      <AdvisoryChecks :checks="delivery.checks" />
    </div>
    <NoticeBox
      v-if="fileMissing"
      tone="warn"
      title="It seems no file was uploaded"
      data-testid="file-missing"
    >
      <p>
        The seller submitted a content hash, but no uploaded file matches it. There is no preview and nothing
        to download.
        <template v-if="order.role === 'BUYER'">
          You can still accept, or open a dispute before the review deadline.</template
        >
      </p>
    </NoticeBox>

    <template v-if="confirmed">
      <DeliveryFileList
        :files="files"
        :can-download="canSeeDownloads"
        :hash-check="order.role === 'BUYER' && download?.enabled === true"
        :primary="primary"
      />
    </template>

    <KeyValueList v-if="onChain">
      <dt>
        Content hash (on-chain)
        <InfoTip
          label="About the content hash"
          :text="
            several
              ? 'SHA-256 of the list of the files\' SHA-256s, in order. Each file\'s own SHA-256 is in the manifest. A hash proves which bytes were delivered, not their quality.'
              : 'SHA-256 of the file. A hash proves which bytes were delivered. It does not prove quality or that they match the preview.'
          "
        />
      </dt>
      <dd><HashValue :value="onChain.contentHash" /></dd>
      <dt>Manifest hash (on-chain)</dt>
      <dd>
        <HashValue :value="onChain.manifestHash" />
        <span v-if="confirmed && !confirmed.manifestMatchesChain" class="warn">
          · differs from the stored manifest</span
        >
      </dd>
    </KeyValueList>

    <template v-if="download && !showDownload">
      <ActionRow class="actions">
        <AppButton
          kind="secondary"
          disabled
          :reason="download.enabled ? 'No stored files match this delivery' : download.reason"
          data-testid="download-final"
        >
          Download the clean {{ several ? "files" : "file" }}
        </AppButton>
      </ActionRow>
    </template>
    <FileHashCheck
      v-if="onChain && order.role === 'BUYER' && download?.enabled && !several"
      :expected="onChain.contentHash"
    />
  </UiPanel>
</template>

<style scoped>
.actions {
  margin-top: var(--space-3);
}

.warn {
  color: var(--color-warn);
}
</style>
