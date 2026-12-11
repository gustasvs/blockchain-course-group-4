<script setup lang="ts">
import { ref, watch } from "vue";
import type { ProductDto, ProductSourceType } from "@group4/shared";
import { session } from "@/features/auth";
import { errorMessage } from "@/shared/api/client";
import { useLoader, useTypedSearch } from "@/shared/composables";
import {
  ActionRow,
  AppButton,
  CardGrid,
  EmptyState,
  FormStack,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  SelectField,
  TextField,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";
import ProductCard from "../components/ProductCard.vue";

const query = ref("");
const source = ref<"" | ProductSourceType>("");
const items = ref<ProductDto[]>([]);
const nextCursor = ref<string | null>(null);
const moreError = ref("");
const loadingMore = ref(false);

const SOURCE_OPTIONS = [
  { value: "", label: "All products" },
  { value: "READY", label: "Ready-made work" },
  { value: "COMMISSION", label: "Commissioned work, resold" },
];

function search(cursor?: string) {
  return productsApi.search({
    q: query.value.trim() || undefined,
    sourceType: source.value || undefined,
    cursor,
  });
}

const loader = useLoader(() => search());
// loader only holds the latest search
watch(loader.data, (page) => {
  if (page === null) return;
  items.value = page.items;
  nextCursor.value = page.nextCursor;
});

// text debounced, kind and enter immediate
const typed = useTypedSearch(query, () => void loader.reload());
watch(source, typed.now);

async function loadMore(): Promise<void> {
  if (nextCursor.value === null) return;
  loadingMore.value = true;
  moreError.value = "";
  try {
    const page = await search(nextCursor.value);
    items.value = [...items.value, ...page.items];
    nextCursor.value = page.nextCursor;
  } catch (caught) {
    moreError.value = errorMessage(caught);
  } finally {
    loadingMore.value = false;
  }
}
</script>

<template>
  <PageLayout
    title="Products"
    hint="Finished work for sale at a fixed price. A purchase is paid on-chain and gives you a non-exclusive licence and the file at once. There is no refund or dispute for products."
  >
    <template v-if="session" #actions>
      <AppButton kind="text" :to="{ name: 'my-products' }">My products</AppButton>
    </template>

    <FormStack class="filters" @submit="typed.now">
      <div class="filters__row">
        <TextField
          v-model="query"
          label="Search"
          type="search"
          :maxlength="100"
          placeholder="Type to search titles and descriptions"
          data-testid="product-search"
        />
        <SelectField
          v-model="source"
          label="Kind"
          :options="SOURCE_OPTIONS"
          data-testid="product-source-filter"
        />
      </div>
    </FormStack>

    <NoticeBox v-if="loader.error.value" tone="danger" title="Products could not be loaded">
      <p>{{ loader.error.value }}</p>
    </NoticeBox>
    <!-- first load only, later searches keep old results -->
    <LoadingCursor v-else-if="loader.data.value === null" label="Loading products" />
    <Transition v-else name="appear">
      <EmptyState v-if="items.length === 0" data-testid="product-empty">No products found</EmptyState>
      <CardGrid v-else data-testid="product-list">
        <ProductCard v-for="product in items" :key="product.id" :product="product" />
      </CardGrid>
    </Transition>

    <ActionRow v-if="nextCursor !== null" class="more">
      <AppButton :busy="loadingMore" data-testid="product-load-more" @click="loadMore">Show more</AppButton>
    </ActionRow>
    <NoticeBox v-if="moreError" tone="danger" title="More products could not be loaded"
      ><p>{{ moreError }}</p></NoticeBox
    >
  </PageLayout>
</template>

<style scoped>
.filters {
  margin-bottom: var(--space-6);
}

.filters__row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--space-4);
}

.more {
  margin-top: var(--space-6);
}

@media (max-width: 720px) {
  .filters__row {
    grid-template-columns: 1fr;
  }
}
</style>
