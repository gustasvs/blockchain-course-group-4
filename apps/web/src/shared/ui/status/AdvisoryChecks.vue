<script setup lang="ts">
import type { CheckResultDto } from "@group4/shared";

defineProps<{ checks: CheckResultDto[] }>();
</script>

<template>
  <ul v-if="checks.length > 0" class="checks" aria-label="File warnings">
    <li v-for="check in checks" :key="check.code" class="check" :data-check="check.code">
      {{ check.message }}
    </li>
  </ul>
</template>

<style scoped>
.checks {
  list-style: none;
  margin: 0 0 var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: var(--border-width) solid var(--line-warn);
  border-radius: var(--radius-panel);
  background: var(--surface-inset);
}

.check + .check {
  margin-top: var(--space-2);
}
</style>
