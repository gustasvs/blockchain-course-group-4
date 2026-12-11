<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { resolutionSchema, TEXT_LIMITS } from "@group4/shared";
import type { DisputeDto, LicenceMode, ResolutionPreparedDto } from "@group4/shared";
import { currentWallet } from "@/features/auth";
import { useChainClock, useTransaction } from "@/shared/chain";
import { useRunning, useSubmit, waitForIndexed } from "@/shared/composables";
import { formatEth, formatTime } from "@/shared/format";
import {
  AppButton,
  DeadlineCountdown,
  EthAmount,
  EthField,
  FormStack,
  InfoTip,
  KeyValueList,
  NoticeBox,
  SelectField,
  TextAreaField,
  TransactionProgress,
  UiPanel,
} from "@/shared/ui";
import { disputesApi } from "../api/disputes-api";
import { resolveDisputeTransaction } from "../chain/dispute-transactions";
import { allocationOf, allocationProblem, refundOf } from "../model/resolution";

const props = defineProps<{
  dispute: DisputeDto;
  licenceMode: LicenceMode | null;
  // awaited: busy until the page shows the result
  onResolved?: () => unknown;
}>();

const tx = useTransaction();
const prepare = useSubmit();
const { running, run } = useRunning<"SIGN">();

// empty until chosen
const split = ref("");
const partial = ref<string | null>(null);
const licence = ref("");
const reason = ref("");
const reviewing = ref(false);
const prepared = ref<ResolutionPreparedDto | null>(null);
const formError = ref("");

const priceWei = computed(() => BigInt(props.dispute.priceWei));
const refund = computed(() => refundOf(split.value, partial.value, priceWei.value));
const allocation = computed(() =>
  refund.value === null ? null : allocationOf(priceWei.value, refund.value)
);
const grant = computed(() => licence.value === "GRANT");
const busy = computed(() => running.value !== null);
const clock = useChainClock();
// deadline second itself is allowed
const late = computed(() => {
  const deadline = props.dispute.arbitrationDeadline;
  const now = clock.value.time > 0 ? clock.value.time : props.dispute.chainTime;
  return deadline === null || now > deadline;
});

const SPLIT_OPTIONS = [
  { value: "", label: "Choose how to divide the escrow", disabled: true },
  { value: "FULL_REFUND", label: "Full refund to the buyer" },
  { value: "FULL_PAYMENT", label: "Full payment to the seller" },
  { value: "PARTIAL", label: "Partial: part refunded, the rest paid to the seller" },
];
const licenceOptions = computed(() => [
  { value: "", label: "Choose the licence outcome", disabled: true },
  {
    value: "GRANT",
    label:
      split.value === "FULL_REFUND"
        ? "Grant the licence (not possible with a full refund)"
        : "Grant the licence to the buyer",
    disabled: split.value === "FULL_REFUND",
  },
  { value: "WITHHOLD", label: "Do not grant a licence" },
]);

const partialError = computed(() => {
  if (split.value !== "PARTIAL" || partial.value === null) return "";
  return BigInt(partial.value) >= priceWei.value
    ? `A partial refund is less than the price of ${formatEth(priceWei.value)}`
    : "";
});

const licenceConsequence = computed(() => {
  if (licence.value === "WITHHOLD") {
    return "The buyer gets no licence and cannot download the final file. The seller cannot publish this work for resale from this order.";
  }
  if (licence.value !== "GRANT") return "";
  if (props.licenceMode === "EXCLUSIVE")
    return "The buyer gets the exclusive licence and can download the final file. Resale by the seller stays blocked.";
  if (props.licenceMode === "RESALE_PERMITTED") {
    return "The buyer gets a non-exclusive licence and can download the final file. The seller may publish the work for resale.";
  }
  return "The buyer gets the licence of the signed terms and can download the final file.";
});

// full refund can't grant a licence
watch(split, (value) => {
  if (value === "FULL_REFUND" && licence.value === "GRANT") licence.value = "";
});
// prepared hash is stale
watch([split, partial, licence, reason], () => {
  prepared.value = null;
});

function review(): void {
  formError.value = "";
  if (refund.value === null || partialError.value) {
    formError.value = "Choose how to divide the escrow.";
    return;
  }
  if (licence.value === "") {
    formError.value = "Choose the licence outcome explicitly.";
    return;
  }
  const problem = allocationProblem(priceWei.value, refund.value, grant.value);
  if (problem) {
    formError.value = problem;
    return;
  }
  const parsed = resolutionSchema.safeParse({
    buyerRefundWei: refund.value.toString(),
    grantLicence: grant.value,
    reason: reason.value,
  });
  if (!parsed.success) {
    formError.value = `Write the reasoning, up to ${TEXT_LIMITS.resolutionReason} characters.`;
    return;
  }
  reviewing.value = true;
}

function sign(): void {
  if (refund.value === null) return;
  const buyerRefundWei = refund.value;
  void run("SIGN", async () => {
    if (prepared.value === null) {
      prepared.value = await prepare.submit((key) =>
        disputesApi.prepareResolution(
          props.dispute.id,
          {
            buyerRefundWei: buyerRefundWei.toString(),
            grantLicence: grant.value,
            reason: reason.value.trim(),
          },
          key
        )
      );
      if (prepared.value === null) return;
    }
    const ready = prepared.value;
    // server must match the summary
    if (
      BigInt(ready.buyerRefundWei) !== buyerRefundWei ||
      ready.grantLicence !== grant.value ||
      ready.orderKey !== props.dispute.orderKey
    ) {
      prepare.error.value = "The prepared resolution does not match the form. Reload the page and try again.";
      return;
    }
    const mined = await tx.run(
      resolveDisputeTransaction(
        currentWallet.value,
        ready.orderKey,
        buyerRefundWei,
        ready.grantLicence,
        ready.resolutionHash
      )
    );
    if (mined === null) return;
    await waitForIndexed(mined.blockNumber, () => disputesApi.get(props.dispute.id));
    await props.onResolved?.();
  });
}
</script>

<template>
  <UiPanel label="Resolution" data-testid="resolution-form">
    <p v-if="dispute.arbitrationDeadline !== null" class="deadline">
      Decide before <DeadlineCountdown :deadline="dispute.arbitrationDeadline" />
      <InfoTip
        label="After the arbitration deadline"
        text="After it, anyone can settle with a full refund and the deposit returns to the buyer."
      />
    </p>

    <FormStack v-if="!reviewing" @submit="review">
      <SelectField
        v-model="split"
        label="Division of the escrow"
        :options="SPLIT_OPTIONS"
        data-testid="resolution-split"
      />
      <EthField
        v-if="split === 'PARTIAL'"
        v-model="partial"
        label="Refund to the buyer"
        :help="`Between zero and ${formatEth(priceWei)}; the rest goes to the seller.`"
        :error="partialError"
        data-testid="resolution-refund"
      />
      <SelectField
        v-model="licence"
        label="Licence for the buyer"
        :options="licenceOptions"
        data-testid="resolution-licence"
      />
      <p v-if="licenceConsequence" class="muted consequence">{{ licenceConsequence }}</p>
      <TextAreaField
        v-model="reason"
        label="Reasoning"
        help="Shown to both parties. Stored privately by the server; only its hash goes on-chain."
        :maxlength="TEXT_LIMITS.resolutionReason"
        data-testid="resolution-reason"
      />
      <NoticeBox v-if="formError" tone="danger"
        ><p>{{ formError }}</p></NoticeBox
      >
      <template #actions>
        <AppButton
          type="submit"
          kind="secondary"
          :disabled="late"
          reason="The arbitration deadline has passed"
          data-testid="review-resolution"
          >Review the decision</AppButton
        >
      </template>
    </FormStack>

    <div v-else class="review">
      <h3 class="sub">What the transaction settles</h3>
      <KeyValueList v-if="allocation" data-testid="resolution-summary">
        <dt>Order price in escrow</dt>
        <dd><EthAmount :wei="priceWei" /></dd>
        <dt>Refund to the buyer</dt>
        <dd><EthAmount :wei="allocation.buyerRefundWei" strong data-testid="summary-refund" /></dd>
        <dt>Seller's gross share</dt>
        <dd><EthAmount :wei="allocation.sellerGrossWei" /></dd>
        <dt>Platform fee</dt>
        <dd><EthAmount :wei="allocation.feeWei" /> (taken from the seller's share)</dd>
        <dt>Credit to the seller</dt>
        <dd><EthAmount :wei="allocation.sellerNetWei" strong data-testid="summary-seller" /></dd>
        <dt>Licence</dt>
        <dd class="strong" data-testid="summary-licence">
          {{ grant ? "Granted to the buyer" : "Not granted" }}
        </dd>
        <dt>What that means</dt>
        <dd>{{ licenceConsequence }}</dd>
        <dt>Dispute deposit</dt>
        <dd>
          <EthAmount :wei="dispute.depositWei" strong data-testid="summary-deposit" /> credited to you,
          whichever side the decision favours
        </dd>
        <dt>Reasoning</dt>
        <dd class="reason">{{ reason.trim() }}</dd>
      </KeyValueList>
      <div class="actions">
        <AppButton
          kind="primary"
          :busy="busy"
          :disabled="late"
          reason="The arbitration deadline has passed"
          data-testid="sign-resolution"
          @click="sign"
        >
          Sign and send the resolution
        </AppButton>
        <InfoTip
          label="About sending the resolution"
          text="The decision is final once mined. All amounts become withdrawal credit; nobody's wallet is paid directly."
        />
        <AppButton kind="text" :disabled="busy" data-testid="change-resolution" @click="reviewing = false"
          >Change</AppButton
        >
      </div>
      <NoticeBox v-if="prepare.error.value" tone="danger" title="Not sent"
        ><p>{{ prepare.error.value }}</p></NoticeBox
      >
      <TransactionProgress :state="tx.state.value" :busy="busy" />
    </div>

    <template v-if="dispute.resolutionDrafts.length > 0">
      <h3 class="sub">
        Prepared earlier
        <InfoTip
          label="About prepared resolutions"
          text="Prepared resolutions do nothing until one is sent and mined. Only the first mined one counts."
        />
      </h3>
      <ul class="drafts">
        <li v-for="draft in dispute.resolutionDrafts" :key="draft.resolutionHash">
          <span>{{ formatTime(draft.createdAt) }}</span> · refund <EthAmount :wei="draft.buyerRefundWei" /> ·
          {{ draft.grantLicence ? "licence granted" : "no licence" }}
        </li>
      </ul>
    </template>
  </UiPanel>
</template>

<style scoped>
.deadline {
  margin: 0 0 var(--space-4);
  max-width: var(--measure);
}

.consequence {
  margin: 0;
  max-width: var(--measure);
}

.review {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.review p {
  margin: 0;
  max-width: var(--measure);
}

.reason {
  white-space: pre-wrap;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4);
}

.sub {
  margin: var(--space-6) 0 var(--space-2);
  font-size: var(--text-small);
  font-weight: var(--weight-regular);
  color: var(--color-text-muted);
}

.review .sub {
  margin-top: 0;
}

.drafts {
  margin: var(--space-2) 0 0;
  padding-left: var(--space-6);
  font-size: var(--text-small);
}
</style>
