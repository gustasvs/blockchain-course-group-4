<script setup lang="ts">
import { computed, ref } from "vue";
import { FILE_LIMITS } from "@group4/shared";
import type { ListingDto, ListingMediaDto } from "@group4/shared";
import { errorMessage, fileUrl, newIdempotencyKey } from "@/shared/api/client";
import { runtimeConfig } from "@/shared/config/runtime-config";
import { formatBytes } from "@/shared/format";
import { AppButton, FilePicker, NoticeBox } from "@/shared/ui";
import { listingsApi } from "../api/listings-api";

const props = defineProps<{ listing: ListingDto }>();
// awaited, so buttons stay busy until the page shows the change
const emit = defineEmits<{ changed: [] }>();

const limits = computed(() => runtimeConfig.value?.fileLimits);
const maxBytes = computed(() => limits.value?.maxListingMediaBytes ?? FILE_LIMITS.maxListingMediaBytes);
const maxCount = computed(() => limits.value?.maxListingMedia ?? FILE_LIMITS.maxListingMedia);
const room = computed(() => maxCount.value - props.listing.media.length);

const busy = ref<string | null>(null);
const progress = ref("");
const problems = ref<string[]>([]);

async function upload(files: File[]): Promise<void> {
  problems.value = [];
  const accepted = files.slice(0, Math.max(0, room.value));
  if (accepted.length < files.length) {
    problems.value.push(`Only ${maxCount.value} images and videos fit; the rest were skipped.`);
  }
  busy.value = "upload";
  try {
    for (const [i, file] of accepted.entries()) {
      if (file.size > maxBytes.value) {
        problems.value.push(`${file.name}: larger than ${formatBytes(maxBytes.value)}`);
        continue;
      }
      progress.value = `Uploading ${i + 1} of ${accepted.length}: ${file.name}`;
      try {
        await listingsApi.addMedia(props.listing.id, file, newIdempotencyKey());
      } catch (error) {
        problems.value.push(`${file.name}: ${errorMessage(error)}`);
      }
    }
    emit("changed");
  } finally {
    busy.value = null;
    progress.value = "";
  }
}

async function act(item: ListingMediaDto, action: "cover" | "remove"): Promise<void> {
  problems.value = [];
  busy.value = `${action}:${item.id}`;
  try {
    if (action === "cover") await listingsApi.setCover(props.listing.id, item.id);
    else await listingsApi.removeMedia(props.listing.id, item.id);
    emit("changed");
  } catch (error) {
    problems.value.push(errorMessage(error));
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="manager" data-testid="listing-media">
    <FilePicker
      label="Images and videos"
      action="add images or videos"
      :max-bytes="maxBytes"
      accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/x-msvideo,.mkv"
      :disabled="busy !== null || room <= 0"
      :note="`${listing.media.length} of ${maxCount}`"
      help="Shown publicly on the listing. Images are resized and stripped of metadata; videos are converted to MP4 (up to 60 seconds, 720p). The cover is shown on the market card."
      data-testid="listing-media-add"
      @pick="upload"
    />
    <p v-if="progress" class="muted progress" role="status">{{ progress }}</p>
    <NoticeBox v-if="problems.length > 0" tone="danger" title="Some files were not added">
      <ul class="problems">
        <li v-for="problem in problems" :key="problem">{{ problem }}</li>
      </ul>
    </NoticeBox>

    <p v-if="listing.media.length === 0" class="muted empty">
      No images or videos yet. The market card shows the default image.
    </p>
    <ul v-else class="grid">
      <li
        v-for="item in listing.media"
        :key="item.id"
        class="item"
        :class="{ 'item--cover': item.isCover }"
        data-testid="listing-media-item"
      >
        <div class="item__thumb">
          <img :src="fileUrl('preview', item.thumbFileId)" :alt="item.originalName" loading="lazy" />
          <span v-if="item.kind === 'VIDEO'" class="item__badge">video</span>
          <span v-if="item.isCover" class="item__badge item__badge--cover">cover</span>
        </div>
        <span class="item__name" :title="item.originalName">{{ item.originalName }}</span>
        <div class="item__actions">
          <AppButton
            v-if="!item.isCover"
            kind="text"
            :busy="busy === `cover:${item.id}`"
            :disabled="busy !== null"
            data-testid="listing-media-cover"
            @click="act(item, 'cover')"
            >make cover</AppButton
          >
          <AppButton
            kind="text"
            :busy="busy === `remove:${item.id}`"
            :disabled="busy !== null"
            data-testid="listing-media-remove"
            @click="act(item, 'remove')"
            >Remove</AppButton
          >
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.manager {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.progress,
.empty {
  margin: 0;
  font-size: var(--text-small);
}

.problems {
  margin: 0;
  padding-left: var(--space-4);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.item__thumb {
  position: relative;
  aspect-ratio: 4 / 3;
  border: var(--border-width) solid var(--color-line);
  border-radius: var(--radius-control);
  overflow: hidden;
  background: var(--color-bg);
}

.item--cover .item__thumb {
  border-color: var(--color-text-strong);
}

.item__thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.item__badge {
  position: absolute;
  right: var(--space-1);
  bottom: var(--space-1);
  padding: 0 var(--space-1);
  border-radius: var(--radius-control);
  background: var(--color-scrim);
  color: var(--color-text-strong);
  font-size: var(--text-small);
}

.item__badge--cover {
  right: auto;
  left: var(--space-1);
}

.item__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-small);
  color: var(--color-text-muted);
}

.item__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
