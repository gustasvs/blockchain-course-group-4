<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { createProductSchema, LICENCE_MODE_LABELS, TEXT_LIMITS } from "@group4/shared";
import type { OrderDto } from "@group4/shared";
import { session } from "@/features/auth";
import { useLoader, useSubmit } from "@/shared/composables";
import {
  AppButton,
  EthAmount,
  EthField,
  FormStack,
  HashValue,
  KeyValueList,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  StateTag,
  TextAreaField,
  TextField,
  UiPanel,
} from "@/shared/ui";
import { productsApi } from "../api/products-api";

const route = useRoute();
const router = useRouter();
const orderId = computed(() => {
  const value = route.query["order"];
  return typeof value === "string" && value !== "" ? value : null;
});

const title = ref("");
const description = ref("");
const priceWei = ref<string | null>(null);
const formError = ref("");
const { submitting, error, submit } = useSubmit();

const order = useLoader(async () => (orderId.value === null ? null : productsApi.sourceOrder(orderId.value)));

// mirrors API and contract resale rule
function ineligibility(source: OrderDto): string {
  if (source.role !== "SELLER")
    return "Only the seller of an order can resell its work. The commissioning buyer cannot.";
  if (source.licenceMode !== "RESALE_PERMITTED")
    return "This order is exclusive. Its work cannot be sold on this platform.";
  if (source.chain === null || source.chain.state !== "SETTLED") return "This order has not settled yet.";
  if (!source.chain.licenceGranted)
    return "This order settled without a licence for the buyer (a refund), so its work cannot be resold.";
  if (source.chain.productPublished)
    return "A product was already published from this order. An order can be the source of one product only.";
  return "";
}

const blocked = computed(() => {
  const user = session.value?.user;
  if (user !== undefined && (user.isArbitrator || user.isTreasury))
    return "Arbitrator and treasury accounts cannot publish products.";
  if (orderId.value === null) return "";
  if (order.data.value === null)
    return order.loading.value ? "Loading the order" : "The source order could not be loaded.";
  return ineligibility(order.data.value);
});

async function create(): Promise<void> {
  formError.value = "";
  const body = {
    sourceType: orderId.value === null ? ("READY" as const) : ("COMMISSION" as const),
    title: title.value,
    description: description.value,
    priceWei: priceWei.value ?? "",
    ...(orderId.value === null ? {} : { sourceOrderId: orderId.value }),
  };
  const parsed = createProductSchema.safeParse(body);
  if (!parsed.success) {
    // schema messages are developer-facing
    const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")));
    const missing = [
      fields.has("title") ? "a title of at least 3 characters" : "",
      fields.has("description") ? "a description" : "",
      fields.has("priceWei") ? "a price above zero" : "",
    ].filter((part) => part !== "");
    formError.value = missing.length > 0 ? `Fill in ${missing.join(", ")}.` : "Check the form and try again.";
    return;
  }
  const created = await submit((key) => productsApi.create(parsed.data, key));
  if (created !== null) await router.push({ name: "my-product", params: { id: created.id } });
}
</script>

<template>
  <PageLayout
    columns
    :title="orderId ? 'Resell commissioned work' : 'New product'"
    :hint="
      orderId
        ? 'A commission settled with resale permitted can be sold again as a product, once, and only by its seller. The product carries exactly the file you delivered; nothing is uploaded again. This creates a draft; you publish it on-chain on the next page.'
        : 'Work you sell at a fixed price to anyone, under the non-exclusive licence. This creates a draft; you add the file and publish it on-chain on the next page.'
    "
  >
    <div class="stack">
      <UiPanel v-if="orderId" label="Source order" data-testid="source-order">
        <LoadingCursor v-if="order.loading.value && !order.data.value" label="Loading the order" />
        <NoticeBox v-else-if="order.error.value" tone="danger" title="Order not available"
          ><p>{{ order.error.value }}</p></NoticeBox
        >
        <KeyValueList v-else-if="order.data.value">
          <dt>Order</dt>
          <dd>
            <RouterLink :to="{ name: 'order', params: { id: order.data.value.id } }">{{
              order.data.value.listing?.title ?? "Commission"
            }}</RouterLink>
          </dd>
          <dt>Buyer</dt>
          <dd>{{ order.data.value.buyerName }} · <HashValue :value="order.data.value.buyerWallet" /></dd>
          <dt>Licence mode</dt>
          <dd>{{ LICENCE_MODE_LABELS[order.data.value.licenceMode] }}</dd>
          <dt>State</dt>
          <dd>
            <StateTag :state="order.data.value.chain?.state ?? order.data.value.displayState" />
          </dd>
          <dt>Price paid</dt>
          <dd><EthAmount :wei="order.data.value.chain?.priceWei" /></dd>
          <dt>Delivered SHA-256</dt>
          <dd>
            <HashValue
              v-if="order.data.value.chain?.contentHash"
              :value="order.data.value.chain.contentHash"
            /><span v-else>-</span>
          </dd>
        </KeyValueList>
      </UiPanel>

      <NoticeBox
        v-if="blocked && !(orderId && order.loading.value)"
        tone="warn"
        title="Cannot create this product"
        data-testid="create-blocked"
      >
        <p>{{ blocked }}</p>
      </NoticeBox>

      <UiPanel label="Details">
        <FormStack @submit="create">
          <TextField
            v-model="title"
            label="Title"
            :maxlength="TEXT_LIMITS.productTitle"
            data-testid="product-title"
          />
          <TextAreaField
            v-model="description"
            label="Description"
            :maxlength="TEXT_LIMITS.productDescription"
            data-testid="product-description"
          />
          <EthField
            v-model="priceWei"
            label="Price"
            help="What a buyer pays. The platform fee is deducted from your share."
            data-testid="product-price"
          />
          <NoticeBox v-if="formError || error" tone="danger" title="Not created"
            ><p>{{ formError || error }}</p>
            <p v-if="orderId !== null && error?.includes('already have a product draft')">
              <RouterLink :to="{ name: 'my-products' }">Open My products</RouterLink> to continue that draft.
            </p></NoticeBox
          >
          <template #actions>
            <AppButton
              kind="primary"
              type="submit"
              :busy="submitting"
              :disabled="blocked !== ''"
              :reason="blocked"
              data-testid="create-product"
            >
              Create draft
            </AppButton>
            <AppButton kind="text" :to="{ name: 'my-products' }">Cancel</AppButton>
          </template>
        </FormStack>
      </UiPanel>
    </div>
  </PageLayout>
</template>

<style scoped>
.stack {
  display: grid;
  gap: var(--space-6);
}

p {
  max-width: var(--measure);
}
</style>
