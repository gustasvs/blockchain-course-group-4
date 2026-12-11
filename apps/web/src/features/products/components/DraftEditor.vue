<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { patchProductSchema, TEXT_LIMITS } from "@group4/shared";
import type { ProductDto } from "@group4/shared";
import { useSubmit } from "@/shared/composables";
import { AppButton, EthField, FormStack, NoticeBox, TextAreaField, TextField } from "@/shared/ui";
import { productsApi } from "../api/products-api";

const props = defineProps<{ product: ProductDto }>();
const emit = defineEmits<{ saved: [product: ProductDto]; dirty: [dirty: boolean] }>();

const title = ref(props.product.title);
const description = ref(props.product.description);
const priceWei = ref<string | null>(props.product.priceWei);
const formError = ref("");
const saved = ref(false);
const { submitting, error, submit } = useSubmit();

const dirty = computed(
  () =>
    title.value !== props.product.title ||
    description.value !== props.product.description ||
    priceWei.value !== props.product.priceWei
);
watch(
  dirty,
  (value) => {
    if (value) saved.value = false;
    emit("dirty", value);
  },
  { immediate: true }
);

let synced = fieldsOf(props.product);

function fieldsOf(product: ProductDto): { title: string; description: string; priceWei: string | null } {
  return { title: product.title, description: product.description, priceWei: product.priceWei };
}

watch(
  () => props.product.version,
  () => {
    const unsaved =
      title.value !== synced.title ||
      description.value !== synced.description ||
      priceWei.value !== synced.priceWei;
    synced = fieldsOf(props.product);
    if (unsaved) return;
    title.value = synced.title;
    description.value = synced.description;
    priceWei.value = synced.priceWei;
  }
);

async function save(): Promise<void> {
  formError.value = "";
  const parsed = patchProductSchema.safeParse({
    title: title.value,
    description: description.value,
    priceWei: priceWei.value ?? "",
  });
  if (!parsed.success) {
    saved.value = false;
    const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")));
    const missing = [
      fields.has("title") ? "a title of at least 3 characters" : "",
      fields.has("description") ? "a description" : "",
      fields.has("priceWei") ? "a price above zero" : "",
    ].filter((part) => part !== "");
    formError.value = missing.length > 0 ? `Fill in ${missing.join(", ")}.` : "Check the form and try again.";
    return;
  }
  const updated = await submit(() => productsApi.patch(props.product.id, parsed.data, props.product.version));
  // replaced when the attempt ends, so a retry does not collapse and reopen it
  saved.value = updated !== null;
  if (updated === null) return;
  title.value = updated.title;
  description.value = updated.description;
  priceWei.value = updated.priceWei;
  emit("saved", updated);
}
</script>

<template>
  <FormStack @submit="save">
    <TextField
      v-model="title"
      label="Title"
      :maxlength="TEXT_LIMITS.productTitle"
      data-testid="draft-title"
    />
    <TextAreaField
      v-model="description"
      label="Description"
      :maxlength="TEXT_LIMITS.productDescription"
      data-testid="draft-description"
    />
    <EthField
      v-model="priceWei"
      label="Price"
      help="The price the product is published with. After publication it changes only on-chain."
      data-testid="draft-price"
    />
    <NoticeBox v-if="formError || error" tone="danger" title="Not saved"
      ><p>{{ formError || error }}</p></NoticeBox
    >
    <NoticeBox v-else-if="saved" tone="ok" title="Saved"
      ><p>The draft was updated. Review it again before publishing.</p></NoticeBox
    >
    <p v-else-if="dirty" class="unsaved">You have unsaved changes.</p>
    <template #actions>
      <AppButton type="submit" :busy="submitting" data-testid="save-draft">Save draft</AppButton>
    </template>
  </FormStack>
</template>

<style scoped>
.unsaved {
  margin: 0;
  color: var(--color-warn);
}
</style>
