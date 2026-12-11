<script setup lang="ts">
import { computed } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import { DevAccountSwitcher, currentWallet, logout, roleLabel, session, switching } from "@/features/auth";
import { disputesNeedingAction, refreshDisputeAttention } from "@/features/disputes";
import { openReports, refreshReportAttention } from "@/features/moderation";
import { ordersNeedingAction, refreshOrderAttention } from "@/features/orders";
import { FOOTER_NOTE } from "@/features/site";
import { chainClock, pendingTransactions, useChainClock, walletMatches, walletState } from "@/shared/chain";
import { useAttentionRefresh } from "@/shared/composables";
import { runtimeConfig } from "@/shared/config/runtime-config";
import {
  AppButton,
  AppFooter,
  BackdropFigure,
  NoticeBox,
  SideNav,
  SideNavGroup,
  SideNavItem,
} from "@/shared/ui";
import type { SideNavSide } from "@/shared/ui";

// "end" mirrors the layout to the right
const NAV_SIDE: SideNavSide = "start";

const route = useRoute();
const router = useRouter();
const config = runtimeConfig;
useChainClock();

const network = computed(() =>
  config.value === null ? "" : `${config.value.mode} · chain ${config.value.chainId}`
);
const warning = computed(() => {
  // wallet already moved on, by intent
  if (switching.value) return "";
  if (session.value === null || walletMatches(currentWallet.value)) return "";
  if (walletState.address !== currentWallet.value) {
    return "The wallet now shows another account than the one you logged in with. Switch back in the wallet, or log in again.";
  }
  return `The wallet is on another network. Switch it to chain ${config.value?.chainId ?? ""}.`;
});
const openPending = computed(
  () => pendingTransactions.value.filter((entry) => entry.outcome === undefined).length
);
const user = computed(() => session.value?.user ?? null);

// nav counts: things waiting on this account
useAttentionRefresh(
  () =>
    user.value === null ? null : `${user.value.wallet}:${user.value.isArbitrator}:${user.value.isModerator}`,
  [refreshOrderAttention, refreshDisputeAttention, refreshReportAttention]
);
const waitingLabel = (count: number) => `${count} ${count === 1 ? "needs" : "need"} your action`;
const sells = computed(() => user.value !== null && !user.value.isArbitrator && !user.value.isTreasury);

async function leave(): Promise<void> {
  await logout();
  await router.push({ name: "landing" });
}
</script>

<template>
  <!-- pose unknown before first navigation -->
  <BackdropFigure
    :dim="route.meta.backdrop !== 'full'"
    :forward="route.matched.length === 0 ? null : route.name === 'landing'"
  />

  <SideNav
    :side="NAV_SIDE"
    :home="{ name: 'landing' }"
    :role="roleLabel"
    :address="currentWallet"
    :network="network"
    :deployment-id="config?.deploymentId ?? ''"
    :warning="warning"
    :dev-wallet="config?.useDevWallet ?? false"
  >
    <!-- always visible, no hover needed -->
    <template #session>
      <DevAccountSwitcher v-if="config?.useDevWallet" />
      <AppButton v-if="user" kind="text" data-testid="logout" @click="leave">log out</AppButton>
      <AppButton v-else-if="!config?.useDevWallet" kind="text" :to="{ name: 'login' }">log in</AppButton>
    </template>

    <SideNavGroup icon="market" label="market">
      <SideNavItem
        :to="{ name: 'market' }"
        icon="commission"
        label="commissions"
        :match="['market', 'listing', 'listing-request']"
      />
      <SideNavItem
        :to="{ name: 'products' }"
        icon="product"
        label="products"
        :match="['products', 'product']"
      />
    </SideNavGroup>
    <template v-if="user">
      <SideNavGroup icon="buying" label="buying" :count="ordersNeedingAction">
        <SideNavItem
          :to="{ name: 'orders' }"
          icon="orders"
          label="my orders"
          :match="['orders', 'order', 'agreement-record']"
          :count="ordersNeedingAction"
          :count-label="waitingLabel(ordersNeedingAction)"
          count-badge
          data-testid="nav-orders"
        />
        <SideNavItem :to="{ name: 'purchases' }" icon="purchases" label="purchases" :match="['purchases']" />
      </SideNavGroup>
      <SideNavGroup v-if="sells" icon="selling" label="selling">
        <SideNavItem
          :to="{ name: 'my-listings' }"
          icon="listings"
          label="my listings"
          :match="['my-listings', 'listing-new', 'listing-edit']"
        />
        <SideNavItem
          :to="{ name: 'my-products' }"
          icon="stack"
          label="my products"
          :match="['my-products', 'product-new', 'my-product']"
        />
      </SideNavGroup>
      <SideNavItem
        :to="{ name: 'disputes' }"
        icon="disputes"
        label="disputes"
        :match="['disputes', 'dispute']"
        :count="disputesNeedingAction"
        :count-label="waitingLabel(disputesNeedingAction)"
        count-badge
        data-testid="nav-disputes"
      />
      <SideNavItem
        :to="{ name: 'balance' }"
        icon="balance"
        label="balance"
        :match="['balance']"
        :count="openPending"
        :count-label="`${openPending} pending`"
      />
      <SideNavItem
        v-if="user.isModerator"
        :to="{ name: 'moderation-reports' }"
        icon="reports"
        label="reports"
        :match="['moderation-reports']"
        :count="openReports"
        :count-label="`${openReports} open`"
        count-badge
        data-testid="nav-reports"
      />
      <SideNavItem
        v-if="user.isModerator"
        :to="{ name: 'moderation-audit' }"
        icon="reports"
        label="audit log"
        :match="['moderation-audit']"
        data-testid="nav-audit-log"
      />
      <SideNavItem :to="{ name: 'my-profile' }" icon="profile" label="profile" :match="['my-profile']" />
    </template>
    <SideNavItem :to="{ name: 'about' }" icon="about" label="about" :match="['about']" />

    <template #foot>
      <SideNavItem v-if="user" icon="logout" label="log out" data-testid="nav-logout" @click="leave" />
      <SideNavItem v-else :to="{ name: 'login' }" icon="login" label="log in" :match="['login']" />
    </template>
  </SideNav>

  <div class="shell" :class="`shell--${NAV_SIDE}`">
    <div v-if="warning" class="banner">
      <NoticeBox tone="danger" title="[ WALLET MISMATCH ]">
        <p>{{ warning }}</p>
      </NoticeBox>
    </div>
    <div v-if="config?.sync.halted" class="banner">
      <NoticeBox tone="danger" title="[ UNAVAILABLE ] This deployment is no longer served">
        <p>
          {{ config.sync.haltedReason }}. The chain was reset or replaced. The operator has to run the reset
          command; until then nothing here can be trusted or changed.
        </p>
      </NoticeBox>
    </div>
    <div v-else-if="!chainClock.reachable" class="banner">
      <NoticeBox tone="warn" title="[ NODE UNREACHABLE ] The blockchain node does not answer">
        States and deadlines on this page may be out of date. Transactions cannot be sent until the node is
        back.
      </NoticeBox>
    </div>

    <RouterView :key="route.meta.keepOnQuery ? route.path : route.fullPath" />

    <AppFooter :about="{ name: 'about' }" :note="FOOTER_NOTE" />
  </div>
</template>

<style scoped>
/* expanded bar overlays, only the rail takes room */
.shell {
  position: relative;
  z-index: var(--z-content);
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  padding-block-start: var(--session-band);
}

.shell--start {
  padding-inline-start: var(--sidebar-rail-width);
}

.shell--end {
  padding-inline-end: var(--sidebar-rail-width);
}

.shell > :deep(main) {
  flex: 1;
  width: 100%;
}

.banner {
  width: 100%;
  margin-block-start: var(--space-4);
  padding-inline: var(--page-gutter);
}

@media (max-width: 720px) {
  /* rail becomes a drawer, top bar instead */
  .shell {
    padding-block-start: var(--bar-height);
  }

  .shell--start,
  .shell--end {
    padding-inline: 0;
  }
}

@media print {
  .shell {
    padding: 0;
  }
}
</style>
