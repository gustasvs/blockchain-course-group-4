<script setup lang="ts">
import { computed, ref } from "vue";
import { createReportSchema, REPORT_CATEGORIES, TEXT_LIMITS } from "@group4/shared";
import type { ReportCategory, ReportTargetType } from "@group4/shared";
import { session } from "@/features/auth";
import { useSubmit } from "@/shared/composables";
import { AppButton, FormStack, NoticeBox, SelectField, TextAreaField, UiDialog } from "@/shared/ui";
import { moderationApi } from "../api/moderation-api";
import { CATEGORY_LABELS } from "../model/labels";

const props = defineProps<{
  targetType: ReportTargetType;
  targetId: string;
  ownerWallet?: string;
}>();

const open = ref(false);
const category = ref("");
const reason = ref("");
const formError = ref("");
const sent = ref(false);
const { submitting, error, submit } = useSubmit();

const visible = computed(() => session.value !== null && session.value.user.wallet !== props.ownerWallet);
const options = computed(() => [
  { value: "", label: "Choose a category", disabled: true },
  ...REPORT_CATEGORIES.map((value) => ({ value, label: CATEGORY_LABELS[value] })),
]);
const noun = computed(() => (props.targetType === "LISTING" ? "listing" : "product"));

function isCategory(value: string): value is ReportCategory {
  return (REPORT_CATEGORIES as readonly string[]).includes(value);
}

async function send(): Promise<void> {
  formError.value = "";
  const parsed = createReportSchema.safeParse({
    targetType: props.targetType,
    targetId: props.targetId,
    category: isCategory(category.value) ? category.value : undefined,
    reason: reason.value,
  });
  if (!parsed.success) {
    formError.value =
      category.value === ""
        ? "Choose a category."
        : `Describe the problem in up to ${TEXT_LIMITS.reportReason} characters.`;
    return;
  }
  const result = await submit((key) => moderationApi.report(parsed.data, key));
  if (result === null) return;
  sent.value = true;
  category.value = "";
  reason.value = "";
}

function close(): void {
  open.value = false;
  sent.value = false;
}
</script>

<template>
  <span v-if="visible" class="report">
    <AppButton kind="text" data-testid="report-open" @click="open = true">Report</AppButton>
    <UiDialog :open="open" :title="`Report this ${noun}`" @close="close">
      <NoticeBox v-if="sent" tone="ok" title="Report sent" data-testid="report-sent">
        <p>A moderator will look at it.</p>
      </NoticeBox>
      <FormStack v-else @submit="send">
        <SelectField
          v-model="category"
          label="Category"
          :options="options"
          :disabled="submitting"
          data-testid="report-category"
        />
        <TextAreaField
          v-model="reason"
          label="What is wrong"
          help="The moderator reads this. Do not include personal data."
          :maxlength="TEXT_LIMITS.reportReason"
          :rows="4"
          :disabled="submitting"
          data-testid="report-reason"
        />
        <NoticeBox v-if="formError || error" tone="danger" title="Not sent"
          ><p>{{ formError || error }}</p></NoticeBox
        >
        <template #actions>
          <AppButton type="submit" kind="secondary" :busy="submitting" data-testid="report-submit"
            >Send report</AppButton
          >
        </template>
      </FormStack>
      <template #actions>
        <AppButton kind="text" data-testid="report-close" @click="close">Close</AppButton>
      </template>
    </UiDialog>
  </span>
</template>
