<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { createListingSchema, LICENCE_MODE_LABELS, patchListingSchema, TEXT_LIMITS } from "@group4/shared";
import type { ListingDto, ListingStatus } from "@group4/shared";
import { ApiError } from "@/shared/api/client";
import { useLoader, useRunning, useSubmit } from "@/shared/composables";
import {
  AppButton,
  CheckboxField,
  EthField,
  FormStack,
  LoadingCursor,
  NoticeBox,
  PageLayout,
  SelectField,
  TextAreaField,
  TextField,
  UiPanel,
} from "@/shared/ui";
import { session } from "@/features/auth";
import { listingsApi } from "../api/listings-api";
import ListingMediaManager from "../components/ListingMediaManager.vue";
import { LICENCE_EXPLANATIONS } from "../model/listing-modes";

const route = useRoute();
const router = useRouter();

const editId = computed(() =>
  route.name === "listing-edit" && typeof route.params["id"] === "string" ? route.params["id"] : null
);
const isNew = computed(() => editId.value === null);
// one-off hint after creating: dropped from the URL so a reload does not show it again
const createdNote = ref(false);
watch(
  () => route.query["created"],
  (created) => {
    if (created !== "1") return;
    createdNote.value = true;
    void router.replace({ query: {} });
  },
  { immediate: true }
);

interface ListingForm {
  title: string;
  description: string;
  offersExclusive: boolean;
  offersResale: boolean;
  exclusivePriceWei: string | null;
  resalePriceWei: string | null;
  status: string;
}

function emptyForm(): ListingForm {
  return {
    title: "",
    description: "",
    offersExclusive: false,
    offersResale: false,
    exclusivePriceWei: null,
    resalePriceWei: null,
    status: "DRAFT",
  };
}

const form = reactive<ListingForm>(emptyForm());
const errors = ref<Record<string, string>>({});
const conflict = ref(false);

const existing = useLoader(async () => (editId.value === null ? null : listingsApi.get(editId.value)), false);

function fill(listing: ListingDto): void {
  form.title = listing.title;
  form.description = listing.description;
  form.offersExclusive = listing.offersExclusive;
  form.offersResale = listing.offersResale;
  form.exclusivePriceWei = listing.exclusivePriceWei;
  form.resalePriceWei = listing.resalePriceWei;
  form.status = listing.status;
}

async function loadExisting(): Promise<void> {
  conflict.value = false;
  const listing = await existing.reload();
  if (listing) fill(listing);
}

// shared by edit and new routes
watch(
  editId,
  (id) => {
    errors.value = {};
    if (id === null) Object.assign(form, emptyForm());
    else void loadExisting();
  },
  { immediate: true }
);

const isOwner = computed(
  () =>
    isNew.value ||
    (existing.data.value !== null && existing.data.value.creatorWallet === session.value?.user.wallet)
);
const isReserved = computed(
  () => session.value !== null && (session.value.user.isArbitrator || session.value.user.isTreasury)
);

// published can't return to draft
const statusOptions = computed(() => {
  const current: ListingStatus | undefined = isNew.value ? undefined : existing.data.value?.status;
  const published = { value: "ACTIVE", label: "Published: shown in the market, open to requests" };
  if (current === "ACTIVE" || current === "INACTIVE") {
    return [published, { value: "INACTIVE", label: "Inactive: hidden from the market, no new requests" }];
  }
  return [{ value: "DRAFT", label: "Draft: only you can see it" }, published];
});

function body() {
  return {
    title: form.title,
    description: form.description,
    offersExclusive: form.offersExclusive,
    offersResale: form.offersResale,
    exclusivePriceWei: form.offersExclusive ? form.exclusivePriceWei : null,
    resalePriceWei: form.offersResale ? form.resalePriceWei : null,
    status: form.status,
  };
}

const FIELD_MESSAGES: Record<string, string> = {
  title: "Enter a title of at least 3 characters.",
  description: "Enter a description.",
  exclusivePriceWei: "Enter a price above zero.",
  resalePriceWei: "Enter a price above zero.",
};

// same schema as the api
function validate() {
  const result = isNew.value ? createListingSchema.safeParse(body()) : patchListingSchema.safeParse(body());
  const found: Record<string, string> = {};
  if (!result.success) {
    for (const issue of result.error.issues) {
      const key = typeof issue.path[0] === "string" ? issue.path[0] : "modes";
      found[key] ??= FIELD_MESSAGES[key] ?? issue.message;
    }
  }
  errors.value = found;
  return result.success ? result.data : null;
}

const { error, submit } = useSubmit();
// busy through the navigation, the result
const { running, run } = useRunning<"SAVE">();

function save(): void {
  const input = validate();
  if (input === null) return;
  void run("SAVE", async () => {
    const saved = await submit(async (key) => {
      try {
        let result: ListingDto;
        if (editId.value === null) {
          if (input.status === "INACTIVE") throw new Error("A new listing is either a draft or published");
          result = await listingsApi.create({ ...input, status: input.status }, key);
        } else result = await listingsApi.update(editId.value, input, existing.data.value?.version ?? 0);
        conflict.value = false;
        return result;
      } catch (caught) {
        // set when the attempt ends, so a retry does not collapse and reopen the notice
        conflict.value = caught instanceof ApiError && caught.code === "VERSION_CONFLICT";
        throw caught;
      }
    });
    if (saved === null) return;
    // a new listing continues to its edit page, where images and videos can be added
    if (editId.value === null) {
      await router.replace({ name: "listing-edit", params: { id: saved.id }, query: { created: "1" } });
    } else await router.push({ name: "my-listings" });
  });
}

// media changes keep the form as typed
async function reloadMedia(): Promise<void> {
  createdNote.value = false;
  await existing.reload();
}

const blockedReason = computed(() => {
  if (isReserved.value) return "Arbitrator and treasury accounts cannot trade";
  return "";
});
</script>

<template>
  <PageLayout
    columns
    :title="isNew ? 'New listing' : 'Edit listing'"
    hint="The prices are indicative: you quote the final price in each offer. Requests already sent keep the listing as it was when they were sent."
  >
    <LoadingCursor
      v-if="!isNew && existing.loading.value && existing.data.value === null"
      label="Loading listing"
    />
    <NoticeBox v-else-if="!isNew && existing.error.value" tone="danger" title="Listing not available"
      ><p>{{ existing.error.value }}</p></NoticeBox
    >
    <NoticeBox v-else-if="!isOwner" tone="danger" title="Not your listing"
      ><p>Only the creator of a listing can change it.</p></NoticeBox
    >

    <template v-else>
      <NoticeBox v-if="isReserved" tone="warn" title="This account cannot sell">
        <p>Arbitrator and treasury wallets cannot publish listings.</p>
      </NoticeBox>

      <UiPanel>
        <FormStack @submit="save">
          <TextField
            v-model="form.title"
            label="Title"
            :maxlength="TEXT_LIMITS.listingTitle"
            :error="errors['title']"
            data-testid="listing-title"
          />
          <TextAreaField
            v-model="form.description"
            label="Description"
            :rows="8"
            :maxlength="TEXT_LIMITS.listingDescription"
            :error="errors['description']"
            :help="`What you make, what you deliver, and in which format. Up to ${TEXT_LIMITS.listingDescription} characters.`"
            data-testid="listing-description-input"
          />

          <fieldset class="modes">
            <legend class="modes__legend">Licence modes you offer</legend>
            <div class="mode">
              <CheckboxField
                v-model="form.offersExclusive"
                :label="LICENCE_MODE_LABELS.EXCLUSIVE"
                :help="`${LICENCE_EXPLANATIONS.EXCLUSIVE.buyer} ${LICENCE_EXPLANATIONS.EXCLUSIVE.creator}`"
                data-testid="listing-offers-exclusive"
              />
              <EthField
                v-if="form.offersExclusive"
                v-model="form.exclusivePriceWei"
                label="Indicative exclusive price"
                :error="errors['exclusivePriceWei']"
                data-testid="listing-exclusive-price"
              />
            </div>
            <div class="mode">
              <CheckboxField
                v-model="form.offersResale"
                :label="LICENCE_MODE_LABELS.RESALE_PERMITTED"
                :help="`${LICENCE_EXPLANATIONS.RESALE_PERMITTED.buyer} ${LICENCE_EXPLANATIONS.RESALE_PERMITTED.creator}`"
                data-testid="listing-offers-resale"
              />
              <EthField
                v-if="form.offersResale"
                v-model="form.resalePriceWei"
                label="Indicative resale-permitted price"
                :error="errors['resalePriceWei']"
                data-testid="listing-resale-price"
              />
            </div>
            <p v-if="errors['modes']" class="modes__error" role="alert">{{ errors["modes"] }}</p>
          </fieldset>

          <SelectField
            v-model="form.status"
            label="Visibility"
            :options="statusOptions"
            :error="errors['status']"
            data-testid="listing-status"
          />

          <NoticeBox v-if="error" tone="danger" title="Not saved">
            <p>{{ error }}</p>
            <AppButton v-if="conflict" kind="text" data-testid="listing-reload" @click="loadExisting"
              >reload the listing (discards your changes)</AppButton
            >
          </NoticeBox>

          <template #actions>
            <AppButton
              kind="primary"
              type="submit"
              :busy="running !== null"
              :disabled="blockedReason !== ''"
              :reason="blockedReason"
              data-testid="listing-save"
              >{{ isNew ? "Create listing" : "Save changes" }}</AppButton
            >
            <AppButton kind="text" :to="{ name: 'my-listings' }">Cancel</AppButton>
          </template>
        </FormStack>
      </UiPanel>

      <UiPanel label="Images and videos">
        <NoticeBox v-if="createdNote" tone="ok" title="Listing created" class="created-note">
          <p>
            Add images and videos here, and choose which one is the cover on the market card.
            <AppButton kind="text" @click="createdNote = false">Dismiss</AppButton>
          </p>
        </NoticeBox>
        <ListingMediaManager
          v-if="!isNew && existing.data.value"
          :listing="existing.data.value"
          @changed="reloadMedia"
        />
        <p v-else class="muted media-note">Available after the listing is created.</p>
      </UiPanel>
    </template>
  </PageLayout>
</template>

<style scoped>
.modes {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.modes__legend {
  padding: 0;
  margin-bottom: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-small);
}

.mode {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.created-note {
  margin-bottom: var(--space-4);
}

.media-note {
  margin: 0;
  font-size: var(--text-small);
}

.modes__error {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-small);
}
</style>
