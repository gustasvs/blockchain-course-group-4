<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { TransactionState } from "@/shared/chain";
import { useReveal } from "../panel/reveal";
import HashValue from "./HashValue.vue";

// outcome only: the pressed button shows the wait, so nothing here flashes on a fast run
const props = withDefaults(
  defineProps<{
    state: TransactionState;
    // caller still finishing the action (e.g. waiting for the indexer): hold the outcome until done
    busy?: boolean;
  }>(),
  { busy: false }
);

type Outcome = Exclude<TransactionState["stage"], "idle" | "checking" | "requested" | "sent">;

const HEADINGS: Record<Outcome, string> = {
  rejected: "Not sent",
  mined: "Confirmed",
  reverted: "Failed (reverted)",
  replaced: "Cancelled or replaced",
  uncertain: "Outcome unknown",
};

const isOutcome = (stage: TransactionState["stage"]): stage is Outcome => stage in HEADINGS;
const working = computed(() => props.busy || ["checking", "requested", "sent"].includes(props.state.stage));

// last finished outcome; kept, dimmed, during a retry so the space does not collapse and reopen
const shown = ref<(TransactionState & { stage: Outcome }) | null>(null);
watch(
  [() => props.state, working],
  ([state, busy]) => {
    if (busy) return;
    if (isOutcome(state.stage)) shown.value = { ...state, stage: state.stage };
    else if (state.stage === "idle") shown.value = null;
  },
  { immediate: true }
);

const reveal = useReveal();

// success only for mined
const tone = computed(() => {
  const stage = shown.value?.stage;
  if (stage === "mined") return "ok";
  if (stage === "reverted" || stage === "replaced") return "danger";
  return "warn";
});
</script>

<template>
  <Transition appear :css="false" @appear="reveal.onAppear" @enter="reveal.onEnter" @leave="reveal.onLeave">
    <!-- unpadded wrapper: height animates to zero, caller classes land here -->
    <div v-if="shown" class="reveal">
      <div
        class="progress"
        :class="[`progress--${tone}`, { 'progress--stale': working }]"
        role="status"
        :data-stage="shown.stage"
      >
        <p class="heading">{{ shown.label }}: {{ HEADINGS[shown.stage] }}</p>
        <p class="message">{{ shown.message }}</p>
        <p v-if="shown.hash" class="detail">
          Transaction <HashValue :value="shown.hash" />
          <template v-if="shown.blockNumber !== null"> · block {{ shown.blockNumber }}</template>
        </p>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.progress {
  /* line and heading carry the state colour */
  border: var(--border-width) solid var(--line-section);
  border-radius: var(--radius-panel);
  background: var(--surface-inset);
  padding: var(--space-3) var(--space-4);
  transition:
    border-color var(--duration-slow),
    opacity var(--duration-busy-ease) var(--ease-busy);
}

/* eases like the button, so a fast retry barely dips */
.progress--stale {
  opacity: 0.45;
}

.progress--ok {
  border-color: var(--line-ok);
}

.progress--warn {
  border-color: var(--line-warn);
}

.progress--danger {
  border-color: var(--line-danger);
}

.progress--ok .heading {
  color: var(--color-ok);
}

.progress--warn .heading {
  color: var(--color-warn);
}

.progress--danger .heading {
  color: var(--color-danger);
}

.heading {
  margin: 0 0 var(--space-1);
  font-size: var(--text-small);
  color: var(--color-text-strong);
}

.message,
.detail {
  margin: 0;
}

.detail {
  margin-top: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-small);
}
</style>
