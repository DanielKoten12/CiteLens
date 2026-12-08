<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import { Check, Pencil } from "lucide-vue-next";
import ReferenceStatusMenu from "@/components/result/ReferenceStatusMenu.vue";
import { metadataSourceLabel } from "@/lib/metadataSources";
import {
  CITATION_STATUS_LABEL,
  FINDING_STATUS_LABEL,
  hexToRgba,
  REVIEW_STATUS_OPTIONS,
  STATUS_META,
} from "@/lib/referenceStatus";
import type { ReferenceRow } from "@/lib/referenceStatus";
import type { Candidate, ReviewableFindingStatus } from "@/types/api";

const props = withDefaults(
  defineProps<{
    reference: ReferenceRow;
    selected?: boolean;
    expanded?: boolean;
    saving?: boolean;
    disabled?: boolean;
    reviewError?: string;
  }>(),
  {
    selected: false,
    expanded: false,
    saving: false,
    disabled: false,
    reviewError: "",
  },
);

const emit = defineEmits<{
  select: [id: string];
  toggleExpand: [id: string];
  updateFinding: [
    payload: {
      referenceId: string;
      status: ReviewableFindingStatus;
      selectedCandidateId: string | null;
      reason: string | null;
    },
  ];
}>();

const editingReason = shallowRef(false);
const reasonDraft = shallowRef("");
const showAllCandidates = shallowRef(false);
const pendingReasonSave = shallowRef(false);

const activeMeta = computed(() => STATUS_META[props.reference.bucket]);
const activeFindingLabel = computed(() => FINDING_STATUS_LABEL[props.reference.findingStatus]);

const pickedCandidate = computed<Candidate | null>(() => {
  const candidates = props.reference.candidates;
  if (!candidates.length) return null;
  return (
    candidates.find((candidate) => candidate.id === props.reference.selectedCandidateId) ??
    candidates[0] ??
    null
  );
});

const extraCandidatesCount = computed(() =>
  Math.max(0, props.reference.candidates.length - 1),
);

const cardStyle = computed(() => ({
  borderLeftColor: activeMeta.value.fg,
  borderTopColor: "var(--border)",
  borderRightColor: "var(--border)",
  borderBottomColor: "var(--border)",
  backgroundColor: "var(--card)",
  outline: props.selected ? `2px solid ${activeMeta.value.fg}` : "none",
  outlineOffset: "1px",
}));

const indexBadgeStyle = computed(() => ({
  backgroundColor: hexToRgba(activeMeta.value.fg, 0.18),
  color: activeMeta.value.fg,
}));

watch(
  () => props.reference.reason,
  (nextReason) => {
    if (!editingReason.value) {
      reasonDraft.value = nextReason ?? "";
    }
  },
  { immediate: true },
);

watch(
  () => props.saving,
  (isSaving, wasSaving) => {
    if (wasSaving && !isSaving && pendingReasonSave.value) {
      pendingReasonSave.value = false;
      if (!props.reviewError) {
        editingReason.value = false;
      }
    }
  },
);

function submitStatusChange(nextStatus: ReviewableFindingStatus) {
  if (props.saving || props.disabled || nextStatus === props.reference.findingStatus) return;
  emit("updateFinding", {
    referenceId: props.reference.id,
    status: nextStatus,
    selectedCandidateId: props.reference.selectedCandidateId,
    reason: props.reference.reason,
  });
}

function startEditReason() {
  if (props.saving || props.disabled || props.reference.findingStatus === "pending") return;
  reasonDraft.value = props.reference.reason ?? "";
  editingReason.value = true;
}

function cancelEditReason() {
  editingReason.value = false;
  reasonDraft.value = props.reference.reason ?? "";
}

function saveReason() {
  if (props.saving || props.disabled || props.reference.findingStatus === "pending") return;
  const trimmed = reasonDraft.value.trim();
  pendingReasonSave.value = true;
  emit("updateFinding", {
    referenceId: props.reference.id,
    status: props.reference.findingStatus,
    selectedCandidateId: props.reference.selectedCandidateId,
    reason: trimmed || null,
  });
}

function selectCandidate(candidateId: string) {
  if (props.saving || props.disabled) return;
  if (candidateId === props.reference.selectedCandidateId) return;
  const nextStatus: ReviewableFindingStatus =
    props.reference.findingStatus === "pending" ? "valid" : props.reference.findingStatus;
  emit("updateFinding", {
    referenceId: props.reference.id,
    status: nextStatus,
    selectedCandidateId: candidateId,
    reason: props.reference.reason,
  });
}
</script>

<template>
  <div
    class="rounded-xl border-l-4 border border-t border-r border-b overflow-hidden cursor-pointer"
    :style="cardStyle"
    @click="emit('select', reference.id)"
  >
    <div class="p-4">
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-start gap-2.5 min-w-0">
          <span
            class="flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-extrabold mt-0.5"
            :style="indexBadgeStyle"
          >
            {{ reference.index }}
          </span>
          <p class="text-sm font-bold leading-snug" :style="{ color: 'var(--foreground)' }">
            {{ reference.title }}
          </p>
        </div>

        <ReferenceStatusMenu
          :status="reference.findingStatus"
          :disabled="disabled"
          :loading="saving"
          @select="submitStatusChange"
        />
      </div>

      <p v-if="reference.authors" class="text-xs mt-2 ml-8" :style="{ color: 'var(--muted-foreground)' }">
        {{ reference.authors }}
      </p>
      <p v-if="reference.year" class="text-xs ml-8" :style="{ color: 'var(--muted-foreground)' }">
        {{ reference.year }}
      </p>
      <div class="mt-1 ml-8 flex flex-wrap items-center gap-x-2 gap-y-1">
        <a
          v-if="reference.doi"
          :href="`https://doi.org/${reference.doi}`"
          target="_blank"
          rel="noopener"
          class="text-xs inline-flex items-center gap-1 hover:underline"
          :style="{ color: 'var(--accent)' }"
          @click.stop
        >
          ↗ {{ reference.doi }}
        </a>
        <span v-else class="text-xs" :style="{ color: 'var(--muted-foreground)' }">
          Tanpa DOI di daftar pustaka
        </span>

        <span
          v-if="reference.isManual"
          class="manual-tag text-[10px] font-bold px-2 py-0.5 rounded-full"
        >
          Ditinjau manual
        </span>
      </div>

      <p
        v-if="reviewError"
        role="alert"
        class="mt-2 ml-8 text-xs font-medium"
        :style="{ color: STATUS_META.halu.fg }"
      >
        {{ reviewError }}
      </p>

      <button
        type="button"
        class="w-full mt-3 flex items-center justify-between text-xs font-semibold px-3 py-2 rounded-lg"
        :style="{ backgroundColor: 'var(--secondary)', color: 'var(--foreground)' }"
        @click.stop="emit('toggleExpand', reference.id)"
      >
        <span class="flex items-center gap-1.5">ⓘ Lihat hasil validasi</span>
        <span
          :style="{
            transform: expanded ? 'rotate(180deg)' : 'none',
            transition: 'transform 0.15s',
          }"
        >
          ⌄
        </span>
      </button>

      <div
        v-if="expanded"
        class="mt-2 text-xs rounded-lg px-3 py-2.5"
        :style="{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }"
        @click.stop
      >
        <p class="font-semibold" :style="{ color: activeMeta.fg }">
          {{ activeMeta.label }} &middot; status: {{ activeFindingLabel }}
          <span v-if="reference.findingStatus !== 'pending' && reference.confidence !== null">
            &middot; keyakinan {{ Math.round(reference.confidence * 100) }}%
          </span>
          <span v-if="reference.isManual">&middot; ditinjau manual</span>
        </p>

        <div class="mt-2.5 pt-2.5" :style="{ borderTop: '1px solid var(--border)' }">
          <p class="text-[11px] font-bold mb-1.5" :style="{ color: 'var(--muted-foreground)' }">
            Ubah status manual
          </p>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="option in REVIEW_STATUS_OPTIONS"
              :key="option.value"
              type="button"
              class="quick-status-btn inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold border transition-all disabled:opacity-55 disabled:cursor-not-allowed"
              :disabled="disabled || saving"
              :style="{
                backgroundColor:
                  reference.findingStatus === option.value
                    ? STATUS_META[option.bucket].bg
                    : 'var(--card)',
                color:
                  reference.findingStatus === option.value
                    ? STATUS_META[option.bucket].fg
                    : 'var(--muted-foreground)',
                borderColor:
                  reference.findingStatus === option.value
                    ? STATUS_META[option.bucket].fg
                    : 'var(--border)',
              }"
              @click="submitStatusChange(option.value)"
            >
              <Check v-if="reference.findingStatus === option.value" class="w-3 h-3" aria-hidden="true" />
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="mt-2.5">
          <div v-if="!editingReason" class="flex items-start justify-between gap-2">
            <p class="leading-relaxed">
              {{ reference.reason || "Belum ada alasan dari backend." }}
            </p>
            <button
              v-if="reference.findingStatus !== 'pending'"
              type="button"
              class="inline-flex items-center gap-1 flex-shrink-0 text-[11px] font-semibold hover:underline disabled:opacity-50"
              :style="{ color: 'var(--accent)' }"
              :disabled="disabled || saving"
              @click="startEditReason"
            >
              <Pencil class="w-3 h-3" aria-hidden="true" />
              Edit catatan
            </button>
          </div>

          <div v-else class="flex flex-col gap-2">
            <textarea
              v-model="reasonDraft"
              rows="2"
              maxlength="2000"
              placeholder="Tulis alasan atau catatan tinjauan manual (opsional)..."
              class="reason-textarea w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
            />
            <div class="flex items-center justify-end gap-2">
              <button
                type="button"
                class="px-2.5 py-1 rounded-md border text-[11px] font-semibold"
                :style="{
                  backgroundColor: 'var(--card)',
                  borderColor: 'var(--border)',
                  color: 'var(--foreground)',
                }"
                @click="cancelEditReason"
              >
                Batal
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-md text-[11px] font-bold text-white disabled:opacity-60"
                :style="{ backgroundColor: 'var(--primary)' }"
                :disabled="disabled || saving"
                @click="saveReason"
              >
                {{ saving ? "Menyimpan..." : "Simpan catatan" }}
              </button>
            </div>
          </div>
        </div>

        <div
          v-if="pickedCandidate"
          class="mt-2.5 pt-2.5"
          :style="{ borderTop: '1px solid var(--border)' }"
        >
          <div class="flex items-center justify-between gap-2">
            <p class="font-semibold">
              Kandidat teratas &middot; {{ metadataSourceLabel(pickedCandidate.source) }}
            </p>
            <button
              v-if="extraCandidatesCount > 0"
              type="button"
              class="text-[11px] font-semibold hover:underline"
              :style="{ color: 'var(--accent)' }"
              @click="showAllCandidates = !showAllCandidates"
            >
              {{ showAllCandidates ? "Sembunyikan kandidat lain" : `Lihat ${extraCandidatesCount} kandidat lain` }}
            </button>
          </div>

          <p v-if="pickedCandidate.title" class="mt-0.5">{{ pickedCandidate.title }}</p>
          <p v-if="pickedCandidate.authors" class="mt-0.5">{{ pickedCandidate.authors }}</p>
          <p
            v-if="pickedCandidate.publication_name || pickedCandidate.publication_year"
            class="mt-0.5"
          >
            {{ pickedCandidate.publication_name }}
            <span v-if="pickedCandidate.publication_year">({{ pickedCandidate.publication_year }})</span>
          </p>
          <a
            v-if="pickedCandidate.doi"
            :href="`https://doi.org/${pickedCandidate.doi}`"
            target="_blank"
            rel="noopener"
            class="mt-1 inline-flex items-center gap-1 hover:underline"
            :style="{ color: 'var(--accent)' }"
          >
            ↗ {{ pickedCandidate.doi }}
          </a>
          <p v-if="pickedCandidate.match_reason" class="mt-1">
            {{ pickedCandidate.match_reason }}
          </p>

          <div
            v-if="showAllCandidates && extraCandidatesCount > 0"
            class="mt-2 flex flex-col gap-1.5"
          >
            <div
              v-for="candidate in reference.candidates"
              :key="candidate.id"
              class="rounded-md border px-2.5 py-2"
              :style="{
                backgroundColor: 'var(--card)',
                borderColor:
                  candidate.id === reference.selectedCandidateId
                    ? 'var(--accent)'
                    : 'var(--border)',
              }"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold">
                  #{{ candidate.rank }} &middot; {{ metadataSourceLabel(candidate.source) }}
                  ({{ Math.round(candidate.confidence * 100) }}%)
                </span>
                <span
                  v-if="candidate.id === reference.selectedCandidateId"
                  class="text-[10px] font-bold"
                  :style="{ color: 'var(--accent)' }"
                >
                  Dipilih
                </span>
                <button
                  v-else
                  type="button"
                  class="text-[11px] font-bold hover:underline disabled:opacity-50"
                  :style="{ color: 'var(--accent)' }"
                  :disabled="disabled || saving"
                  @click="selectCandidate(candidate.id)"
                >
                  Pilih kandidat
                </button>
              </div>
              <p v-if="candidate.title" class="mt-0.5">{{ candidate.title }}</p>
            </div>
          </div>
        </div>

        <ul v-if="reference.citations.length" class="mt-2 flex flex-col gap-1">
          <li v-for="citation in reference.citations" :key="citation.id">
            &bull; {{ citation.citation_text }}
            <span :style="{ color: 'var(--muted-foreground)' }">
              ({{ CITATION_STATUS_LABEL[citation.status] ?? citation.status }})
            </span>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.manual-tag {
  background: var(--secondary);
  color: var(--secondary-foreground);
}

.quick-status-btn {
  cursor: pointer;
}

.reason-textarea {
  background: var(--card);
  color: var(--foreground);
  border-color: var(--border);
}

.reason-textarea:focus {
  border-color: var(--ring);
}
</style>
