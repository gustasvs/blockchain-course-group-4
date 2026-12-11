<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { OrderAction, OrderDto } from "@group4/shared";
import { currentWallet } from "@/features/auth";
import { errorMessage, newIdempotencyKey } from "@/shared/api/client";
import { isUserRejection, useTransaction } from "@/shared/chain";
import type { TransactionState } from "@/shared/chain";
import { useLoader, useRunning } from "@/shared/composables";
import { runtimeConfig } from "@/shared/config/runtime-config";
import {
  ActionRow,
  AppButton,
  EthAmount,
  InfoTip,
  LoadingCursor,
  NoticeBox,
  TransactionProgress,
  UiDialog,
  UiPanel,
} from "@/shared/ui";
import { ordersApi } from "../api/orders-api";
import { fundOrderTx, invalidateOrderTx, signOfferTerms } from "../chain/order-chain";
import type { ActionMap } from "../model/order-actions";
import { checkSigningPayload } from "../model/verify-signing-payload";
import SigningSummary from "./SigningSummary.vue";

const props = defineProps<{
  order: OrderDto;
  actions: ActionMap;
  primary: OrderAction | null;
  // listeners as props so they can be awaited: the button stays busy until the page shows the result
  onChanged?: () => unknown;
  onMined?: (blockNumber: number) => unknown;
}>();

const payload = useLoader(() => ordersApi.signingPayload(props.order.id));
const tx = useTransaction();
const { running, run } = useRunning<"SIGN_OFFER" | "FUND" | "INVALIDATE_OFFER">();
const signing = ref<TransactionState>({
  stage: "idle",
  label: "Sign the offer",
  hash: null,
  blockNumber: null,
  message: "",
});
const confirmCancel = ref(false);
let signatureKey = newIdempotencyKey();

// other party may sign meanwhile
watch(
  () => `${String(props.order.offer?.signed.buyer)}:${String(props.order.offer?.signed.seller)}`,
  () => void payload.reload()
);

const checks = computed(() => {
  const config = runtimeConfig.value;
  return payload.data.value === null || config === null
    ? []
    : checkSigningPayload(payload.data.value, props.order, config);
});
const failedChecks = computed(() => checks.value.filter((check) => !check.ok));
const busy = computed(() => running.value !== null);
const kindOf = (action: OrderAction) => (props.primary === action ? "primary" : "secondary");

const signAction = computed(() => props.actions.SIGN_OFFER);
const fundAction = computed(() => props.actions.FUND);
const invalidateAction = computed(() => props.actions.INVALIDATE_OFFER);

// only lasting reasons: a busy button animates instead, and text appearing beside it reflows the row
function reasonFor(enabled: boolean | undefined, reason: string | undefined): string {
  if (enabled === false) return reason ?? "";
  if (failedChecks.value.length > 0) return "The terms did not pass the checks above";
  return "";
}

function sign(): void {
  const data = payload.data.value;
  if (data === null || failedChecks.value.length > 0) return;
  void run("SIGN_OFFER", async () => {
    // in-between stages are not shown, the button is
    signing.value = { ...signing.value, stage: "requested", message: "" };
    let signature: string;
    try {
      signature = await signOfferTerms(data);
    } catch (error) {
      signing.value = {
        ...signing.value,
        stage: "rejected",
        message: isUserRejection(error) ? "You declined to sign. Nothing was saved." : errorMessage(error),
      };
      return;
    }
    signing.value = { ...signing.value, stage: "sent", message: "" };
    try {
      await ordersApi.submitSignature(props.order.id, data.offerHash, signature, signatureKey);
      signatureKey = newIdempotencyKey();
      signing.value = {
        ...signing.value,
        stage: "mined",
        message: "Your signature is saved with the offer.",
      };
      await Promise.all([payload.reload(), props.onChanged?.()]);
    } catch (error) {
      signing.value = {
        ...signing.value,
        stage: "uncertain",
        message: `The signature was made but not saved: ${errorMessage(error)}`,
      };
    }
  });
}

function fund(): void {
  const data = payload.data.value;
  const { buyer, seller } = data?.signatures ?? { buyer: null, seller: null };
  if (data === null || buyer === null || seller === null || failedChecks.value.length > 0) return;
  void run("FUND", async () => {
    const mined = await tx.run(fundOrderTx(data, buyer, seller, currentWallet.value));
    if (mined !== null) await props.onMined?.(mined.blockNumber);
  });
}

function invalidate(): void {
  confirmCancel.value = false;
  void run("INVALIDATE_OFFER", async () => {
    const mined = await tx.run(invalidateOrderTx(props.order, currentWallet.value));
    if (mined !== null) await props.onMined?.(mined.blockNumber);
  });
}
</script>

<template>
  <LoadingCursor v-if="payload.loading.value && !payload.data.value" label="Loading the terms" />
  <NoticeBox v-else-if="payload.error.value" tone="danger" title="The terms could not be loaded"
    ><p>{{ payload.error.value }}</p></NoticeBox
  >
  <template v-else-if="payload.data.value">
    <SigningSummary :order="order" :payload="payload.data.value" />

    <UiPanel label="Checked in your browser">
      <ul class="checks" data-testid="payload-checks">
        <li v-for="check in checks" :key="check.label" :class="check.ok ? 'ok' : 'bad'">
          <span>[ {{ check.ok ? "OK" : "MISMATCH" }} ]</span> {{ check.label }}
        </li>
      </ul>
      <NoticeBox v-if="failedChecks.length > 0" tone="danger" title="Do not sign">
        <p>
          These terms do not match what this page expects. Signing and funding are blocked. Reload the page;
          if it stays, contact the platform.
        </p>
      </NoticeBox>
    </UiPanel>

    <UiPanel v-if="signAction || fundAction || invalidateAction" label="Sign and fund">
      <ActionRow>
        <AppButton
          v-if="signAction"
          :kind="kindOf('SIGN_OFFER')"
          :busy="running === 'SIGN_OFFER'"
          :disabled="!signAction.enabled || busy || failedChecks.length > 0"
          :reason="reasonFor(signAction.enabled, signAction.reason)"
          data-testid="sign-offer"
          @click="sign"
        >
          Sign the offer
        </AppButton>
        <InfoTip
          v-if="signAction"
          label="About signing"
          text="Signing costs nothing and sends no transaction. Your wallet signature is your electronic signature on these terms."
        />
        <AppButton
          v-if="fundAction"
          :kind="kindOf('FUND')"
          :busy="running === 'FUND'"
          :disabled="!fundAction.enabled || busy || failedChecks.length > 0"
          :reason="reasonFor(fundAction.enabled, fundAction.reason)"
          data-testid="fund-order"
          @click="fund"
        >
          Fund the order
        </AppButton>
        <InfoTip v-if="fundAction" label="About funding">
          Funding sends exactly <EthAmount :wei="payload.data.value.summary.priceWei" strong /> plus gas into
          escrow. The delivery deadline starts at the funding block.
        </InfoTip>
        <AppButton
          v-if="invalidateAction"
          kind="danger"
          :busy="running === 'INVALIDATE_OFFER'"
          :disabled="!invalidateAction.enabled || busy"
          :reason="invalidateAction.reason"
          data-testid="invalidate-offer"
          @click="confirmCancel = true"
        >
          Cancel the offer on-chain
        </AppButton>
      </ActionRow>
      <TransactionProgress class="progress-gap" :state="signing" :busy="running === 'SIGN_OFFER'" />
      <TransactionProgress
        class="progress-gap"
        :state="tx.state.value"
        :busy="running === 'FUND' || running === 'INVALIDATE_OFFER'"
      />
    </UiPanel>
  </template>

  <UiDialog :open="confirmCancel" title="Cancel the offer on-chain" @close="confirmCancel = false">
    <p>
      This transaction permanently invalidates the offer. Nobody can fund it afterwards, even with both
      signatures.
    </p>
    <template #actions>
      <ActionRow>
        <AppButton kind="danger" data-testid="confirm-invalidate" @click="invalidate"
          >Cancel the offer</AppButton
        >
        <AppButton kind="text" @click="confirmCancel = false">Keep it</AppButton>
      </ActionRow>
    </template>
  </UiDialog>
</template>

<style scoped>
.checks {
  margin: 0 0 var(--space-3);
  padding: 0;
  list-style: none;
  font-size: var(--text-small);
}

/* panel flows by margins, not gap */
.progress-gap {
  margin-top: var(--space-4);
}

.ok {
  color: var(--color-ok);
}

.bad {
  color: var(--color-danger);
}
</style>
