<script setup lang="ts">
import { computed } from "vue";
import type { PreviewMode } from "@group4/shared";
import { formatBytes } from "@/shared/format";
import { AppButton, FileField, FilePicker, SelectField } from "@/shared/ui";
import { entryProblem, newEntry, previewableKind } from "../model/delivery-entries";
import type { DeliveryEntry } from "../model/delivery-entries";

const props = defineProps<{
  maxFiles: number;
  maxFinal: number;
  maxExample: number;
  disabled?: boolean;
}>();
const entries = defineModel<DeliveryEntry[]>({ required: true });

const full = computed(() => entries.value.length >= props.maxFiles);
const pickError = computed(() => (full.value ? `A delivery can have at most ${props.maxFiles} files` : ""));

function add(files: File[]): void {
  const room = props.maxFiles - entries.value.length;
  entries.value = [...entries.value, ...files.slice(0, Math.max(0, room)).map(newEntry)];
}

function remove(key: string): void {
  entries.value = entries.value.filter((entry) => entry.key !== key);
}

function update(key: string, change: Partial<DeliveryEntry>): void {
  entries.value = entries.value.map((entry) => (entry.key === key ? { ...entry, ...change } : entry));
}

function modeOptions(entry: DeliveryEntry): { value: string; label: string }[] {
  const kind = previewableKind(entry.file);
  const options = [
    { value: "CUSTOM", label: "Use my own example image (watermarked)" },
    { value: "NONE", label: "No preview" },
  ];
  if (kind !== null) {
    options.unshift({
      value: "AUTO",
      label:
        kind === "video"
          ? "Automatic: a short, silent, low-resolution clip with a watermark"
          : "Automatic: a low-resolution copy with a watermark",
    });
  }
  return options;
}
</script>

<template>
  <div class="editor">
    <FilePicker
      label="Delivered files"
      :max-bytes="maxFinal"
      :disabled="disabled || full"
      :error="pickError"
      :note="entries.length === 0 ? 'none chosen' : `${entries.length} of ${maxFiles} chosen`"
      help="Any file type is stored, encrypted; common images, videos, PDF and ZIP are expected. The buyer can download them only once a licence is granted."
      data-testid="delivery-files"
      @pick="add"
    />

    <ol v-if="entries.length > 0" class="entries">
      <li
        v-for="entry in entries"
        :key="entry.key"
        class="entry"
        :data-problem="entryProblem(entry, maxFinal, maxExample) !== '' || undefined"
        data-testid="delivery-entry"
      >
        <div class="entry__head">
          <span class="entry__name">{{ entry.file.name }}</span>
          <span class="muted">{{ formatBytes(entry.file.size) }}</span>
          <AppButton kind="text" :disabled="disabled" @click="remove(entry.key)">Remove</AppButton>
        </div>
        <SelectField
          :model-value="entry.mode"
          label="What the buyer sees before accepting"
          :options="modeOptions(entry)"
          :disabled="disabled"
          data-testid="delivery-entry-mode"
          @update:model-value="(mode: string) => update(entry.key, { mode: mode as PreviewMode })"
        />
        <FileField
          v-if="entry.mode === 'CUSTOM'"
          :model-value="entry.example"
          label="Example image"
          :max-bytes="maxExample"
          accept="image/png,image/jpeg,image/webp,image/gif"
          help="PNG, JPEG, WebP, or GIF. The server shrinks it and adds a watermark."
          :disabled="disabled"
          data-testid="delivery-entry-example"
          @update:model-value="(file: File | null) => update(entry.key, { example: file })"
        />
        <p v-if="entryProblem(entry, maxFinal, maxExample)" class="entry__problem" role="alert">
          {{ entryProblem(entry, maxFinal, maxExample) }}
        </p>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.entries {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.entry {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
  border: var(--border-width) solid var(--color-line);
  border-radius: var(--radius-control);
}

.entry[data-problem] {
  border-color: var(--color-danger);
}

.entry__head {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  min-width: 0;
}

.entry__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-strong);
}

.entry__problem {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-small);
}
</style>
