<script setup lang="ts">
import { computed, ref } from "vue";
import { currentWallet, session } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { forgetPending, pendingTransactions, resumePending, useTransaction } from "@/shared/chain";
import type { PendingTransaction } from "@/shared/chain";
import { useLoader, useRunning, waitForIndexed } from "@/shared/composables";
import { runtimeConfig } from "@/shared/config/runtime-config";
import { formatEth, formatPercentBps, formatTime } from "@/shared/format";
import type { Column } from "@/shared/ui";
import {
  ActionRow,
  AppButton,
  DataTable,
  EthAmount,
  HashValue,
  InfoTip,
  KeyValueList,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  TransactionProgress,
  UiPanel,
} from "@/shared/ui";
import { balanceApi } from "../api/balance-api";
import { readCredit, withdrawCall } from "../chain/withdraw-chain";

const balance = useLoader(() => balanceApi.get());
// contract is authoritative, API totals only explain
const live = useLoader(async () => (currentWallet.value === null ? null : readCredit(currentWallet.value)));
const tx = useTransaction();
const { running, run } = useRunning<"WITHDRAW">();
const withdrawn = ref<bigint | null>(null);
const notice = ref("");
const checkingPending = ref(false);
const fee = computed(() => formatPercentBps(runtimeConfig.value?.feeBps ?? 0));

const credit = computed<bigint | null>(() => {
  if (live.data.value !== null) return live.data.value;
  const fromApi = balance.data.value?.creditWei;
  return fromApi === null || fromApi === undefined ? null : BigInt(fromApi);
});

const withdrawReason = computed(() => {
  if (credit.value === null) return "The credit could not be read from the contract";
  if (credit.value === 0n) return "There is no credit to withdraw";
  return "";
});

const withdrawLabel = computed(() =>
  credit.value !== null && credit.value > 0n ? `Withdraw ${formatEth(credit.value)}` : "Withdraw"
);

function withdraw(): void {
  const wallet = currentWallet.value;
  const amount = credit.value;
  if (wallet === null || amount === null || withdrawReason.value !== "") return;
  // earlier results are replaced when this attempt ends, not on press
  void run("WITHDRAW", async () => {
    const mined = await tx.run({
      label: "Withdraw your credit",
      expectedWallet: wallet,
      ...withdrawCall(wallet),
    });
    if (mined === null) {
      withdrawn.value = null;
      notice.value = "";
      await live.reload();
      return;
    }
    try {
      await live.reload();
      const indexed = await waitForIndexed(mined.blockNumber, () => balanceApi.get());
      if (indexed !== null) balance.data.value = indexed;
      withdrawn.value = amount;
      notice.value =
        indexed === null || indexed.indexedBlock < mined.blockNumber
          ? "The totals below can take a few seconds to update."
          : "";
    } catch (caught) {
      withdrawn.value = null;
      notice.value = errorMessage(caught);
    }
  });
}

async function recheckPending(): Promise<void> {
  checkingPending.value = true;
  try {
    await resumePending(currentWallet.value);
  } finally {
    checkingPending.value = false;
  }
}

const PENDING_COLUMNS: Column[] = [
  { key: "label", label: "Action" },
  { key: "hash", label: "Transaction" },
  { key: "sent", label: "Sent" },
  { key: "outcome", label: "Outcome" },
  { key: "dismiss", label: "" },
];
const pendingKey = (row: PendingTransaction) => row.hash;
const OUTCOME_TEXT = { mined: "Confirmed", reverted: "Failed (reverted)" } as const;
</script>

<template>
  <PageLayout
    columns
    title="Balance"
    hint="Payments to you are not sent to your wallet directly. The contract keeps them as credit, and you move the whole credit to your wallet with one withdrawal."
  >
    <div class="stack">
      <UiPanel label="Withdrawable credit" data-testid="balance-panel">
        <LoadingCursor
          v-if="credit === null && (live.loading.value || balance.loading.value)"
          label="Reading the contract"
        />
        <NoticeBox v-else-if="credit === null" tone="danger" title="The credit could not be read">
          <p>{{ live.error.value || balance.error.value || "The node is not reachable." }}</p>
        </NoticeBox>
        <template v-else>
          <p class="amount" data-testid="balance-credit"><EthAmount :wei="credit" strong /></p>
          <ActionRow class="actions">
            <AppButton
              kind="primary"
              :busy="running !== null"
              :disabled="withdrawReason !== ''"
              :reason="withdrawReason"
              data-testid="withdraw"
              @click="withdraw"
            >
              {{ withdrawLabel }}
            </AppButton>
            <InfoTip label="About withdrawing">
              The whole credit moves to your wallet
              <HashValue v-if="currentWallet" :value="currentWallet" /> in one transaction.

              <p>You pay the network gas.</p>
            </InfoTip>
          </ActionRow>
        </template>
        <TransactionProgress class="progress-gap" :state="tx.state.value" :busy="running !== null" />
        <NoticeBox
          v-if="withdrawn !== null"
          class="progress-gap"
          tone="ok"
          title="Withdrawn"
          data-testid="withdraw-confirmed"
        >
          <p>{{ formatEth(withdrawn) }} is now in your wallet.</p>
        </NoticeBox>
        <NoticeBox v-if="notice" class="progress-gap" tone="warn" title="Note"
          ><p>{{ notice }}</p></NoticeBox
        >
      </UiPanel>

      <UiPanel label="Credit history">
        <template #hint>
          <p>Where credit comes from:</p>
          <ul>
            <li>
              As a seller: the price of a settled order or a product sale, less the platform fee of
              {{ fee }}.
            </li>
            <li>
              As a buyer: a refund after non-delivery, an arbitrator's decision, or an arbitration timeout,
              and your dispute deposit back on a timeout.
            </li>
            <li v-if="session?.user.isArbitrator">
              As an arbitrator: the whole dispute deposit of every case you decide in time.
            </li>
            <li v-if="session?.user.isTreasury">
              As the treasury: the platform fee of every settlement and product sale.
            </li>
          </ul>
        </template>
        <KeyValueList v-if="balance.data.value">
          <dt>Credited so far</dt>
          <dd>
            <EthAmount :wei="balance.data.value.creditedTotalWei" data-testid="balance-credited" />
          </dd>
          <dt>Withdrawn so far</dt>
          <dd>
            <EthAmount :wei="balance.data.value.withdrawnTotalWei" data-testid="balance-withdrawn" />
          </dd>
        </KeyValueList>
      </UiPanel>

      <UiPanel
        v-if="pendingTransactions.length > 0"
        label="Transactions not yet confirmed"
        hint="Transactions this browser sent from your wallet and has not yet seen mined, for example because the tab was closed. They are checked against the chain whenever you load the application."
        data-testid="pending-transactions"
      >
        <template #actions>
          <AppButton kind="text" :busy="checkingPending" data-testid="recheck-pending" @click="recheckPending"
            >Check again</AppButton
          >
        </template>

        <DataTable
          :columns="PENDING_COLUMNS"
          :rows="pendingTransactions"
          :row-key="pendingKey"
          caption="Pending transactions"
        >
          <template #cell-label="{ row }">{{ row.label }}</template>
          <template #cell-hash="{ row }"><HashValue :value="row.hash" /></template>
          <template #cell-sent="{ row }">{{ formatTime(new Date(row.sentAt).toISOString()) }}</template>
          <template #cell-outcome="{ row }">
            <span :data-testid="`pending-outcome-${row.hash}`" :data-outcome="row.outcome ?? 'pending'">
              {{ row.outcome ? OUTCOME_TEXT[row.outcome] : "No receipt yet" }}
              <InfoTip
                v-if="row.outcome === 'reverted'"
                label="About a reverted transaction"
                text="It did not happen: the chain rejected it and nothing changed."
              />
            </span>
          </template>
          <template #cell-dismiss="{ row }">
            <AppButton
              kind="text"
              size="table"
              :data-testid="`dismiss-pending-${row.hash}`"
              @click="forgetPending(row.hash)"
              >Dismiss</AppButton
            >
          </template>
        </DataTable>
      </UiPanel>
    </div>
  </PageLayout>
</template>

<style scoped>
/* panels join the page grid directly */
.stack {
  display: contents;
}

.amount {
  margin: 0;
  font-size: var(--text-title);
}

.actions,
.progress-gap {
  margin-top: var(--space-4);
}
</style>
