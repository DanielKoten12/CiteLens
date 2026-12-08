<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, shallowRef, useTemplateRef } from "vue";
import type { ComponentPublicInstance } from "vue";
import { useRouter } from "vue-router";
import ReferenceCard from "@/components/result/ReferenceCard.vue";
import PdfHighlightViewer from "@/components/viewer/PdfHighlightViewer.vue";
import { useDocumentHighlights } from "@/composables/useDocumentHighlights";
import { ApiError } from "@/lib/api";
import { reportUrl } from "@/lib/documents";
import {
  bucketForStatus,
  STATUS_META,
  type Bucket,
  type ReferenceRow,
} from "@/lib/referenceStatus";
import type {
  ApiCitation,
  ApiReference,
  FindingStatus,
  ReviewableFindingStatus,
} from "@/types/api";
import type { HighlightItem } from "@/types/viewer";

const props = defineProps<{ id?: string }>();
const router = useRouter();

const viewer = useTemplateRef<InstanceType<typeof PdfHighlightViewer>>("viewer");
const referenceListEl = useTemplateRef<HTMLElement>("referenceListEl");
const {
  document: documentData,
  references,
  citations,
  highlights,
  loading,
  error,
  updatingReferenceIds,
  load,
  reviewReference,
} = useDocumentHighlights(props.id);

/* ---------- Baris referensi ---------- */

/** Sitasi yang sudah dipasangkan ke referensi, dikelompokkan per id referensi. */
const citationsByReference = computed(() => {
  const grouped = new Map<string, ApiCitation[]>();
  for (const citation of citations.value) {
    const referenceId = citation.reference?.id;
    if (!referenceId) continue;
    const existing = grouped.get(referenceId);
    if (existing) existing.push(citation);
    else grouped.set(referenceId, [citation]);
  }
  return grouped;
});

function rowTitle(reference: ApiReference): string {
  if (reference.title) return reference.title;
  const raw = reference.raw_text.trim();
  return raw.length > 140 ? `${raw.slice(0, 140)}…` : raw;
}

const rows = computed<ReferenceRow[]>(() =>
  references.value.map((reference, position) => {
    const finding = reference.finding;
    const status: FindingStatus = finding?.status ?? "pending";
    return {
      id: reference.id,
      index: position + 1,
      bucket: bucketForStatus(status),
      findingStatus: status,
      title: rowTitle(reference),
      authors: reference.authors,
      year: reference.publication_year,
      doi: reference.doi,
      reason: finding?.reason ?? null,
      confidence: finding?.confidence ?? null,
      isManual: finding?.is_manual === true,
      selectedCandidateId: finding?.selected_candidate_id ?? null,
      candidates: finding?.candidates ?? [],
      citations: citationsByReference.value.get(reference.id) ?? [],
    };
  }),
);

const latestReviewedAt = computed<string | null>(() => {
  let latestMs = Number.NEGATIVE_INFINITY;
  let latestIso: string | null = null;
  for (const reference of references.value) {
    const reviewedAt = reference.finding?.reviewed_at;
    if (!reviewedAt) continue;
    const timestamp = Date.parse(reviewedAt);
    if (!Number.isNaN(timestamp) && timestamp > latestMs) {
      latestMs = timestamp;
      latestIso = reviewedAt;
    }
  }
  return latestIso;
});

const counts = computed(() => {
  const totals = { total: rows.value.length, valid: 0, warning: 0, halu: 0, pending: 0 };
  for (const row of rows.value) totals[row.bucket] += 1;
  return totals;
});

const trustScore = computed(() => {
  if (counts.value.total === 0) return 0;
  // Rasio tampilan (bukan verdict): valid + 50% perlu dicek, sama dengan halaman Profil.
  const weighted = counts.value.valid + counts.value.warning * 0.5;
  return Math.round((weighted / counts.value.total) * 100);
});

// SVG ring math for the trust-score donut.
const RING_RADIUS = 22;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const ringOffset = computed(() => RING_CIRCUMFERENCE * (1 - trustScore.value / 100));

const headerStats = computed(() => {
  const stats: { key: Bucket; count: number }[] = [
    { key: "valid", count: counts.value.valid },
    { key: "warning", count: counts.value.warning },
    { key: "halu", count: counts.value.halu },
  ];
  if (counts.value.pending > 0) stats.push({ key: "pending", count: counts.value.pending });
  return stats;
});

const filters: { key: "all" | Bucket; label: string }[] = [
  { key: "all", label: "Semua" },
  { key: "valid", label: "Valid" },
  { key: "warning", label: "Perlu Dicek" },
  { key: "halu", label: "Tidak Valid" },
  { key: "pending", label: "Belum Dicek" },
];

const activeFilter = shallowRef<"all" | Bucket>("all");
const selectedRefId = shallowRef<string | null>(null);
const expandedIds = reactive(new Set<string>());
const reviewErrors = shallowRef<Record<string, string>>({});
const refItemEls: Record<string, HTMLElement | null> = {};

const filteredReferences = computed(() =>
  activeFilter.value === "all"
    ? rows.value
    : rows.value.filter((row) => row.bucket === activeFilter.value),
);

function setRowRef(id: string, element: Element | ComponentPublicInstance | null) {
  if (element && "$el" in element) {
    refItemEls[id] = element.$el instanceof HTMLElement ? element.$el : null;
    return;
  }
  refItemEls[id] = element instanceof HTMLElement ? element : null;
}

function toggleExpanded(id: string) {
  if (expandedIds.has(id)) expandedIds.delete(id);
  else expandedIds.add(id);
}

async function scrollToRow(id: string, options: { onlyIfClipped?: boolean } = {}) {
  await nextTick();
  const cardEl = refItemEls[id];
  if (!cardEl) return;

  const listEl = referenceListEl.value;
  if (listEl && listEl.scrollHeight > listEl.clientHeight + 1) {
    const listRect = listEl.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    const padding = 8;

    if (options.onlyIfClipped) {
      const topHidden = cardRect.top < listRect.top + padding;
      const bottomHidden = cardRect.bottom > listRect.bottom - padding;
      if (!topHidden && !bottomHidden) return;

      let targetTop = listEl.scrollTop;
      if (topHidden || cardRect.height >= listEl.clientHeight - padding * 2) {
        targetTop += cardRect.top - listRect.top - padding;
      } else {
        targetTop += cardRect.bottom - listRect.bottom + padding;
      }
      const maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
      listEl.scrollTo({ top: Math.min(maxTop, Math.max(0, targetTop)), behavior: "smooth" });
      return;
    }

    const centeredOffset = Math.max(padding, (listEl.clientHeight - cardRect.height) / 2);
    const targetTop = listEl.scrollTop + (cardRect.top - listRect.top) - centeredOffset;
    const maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    listEl.scrollTo({ top: Math.min(maxTop, Math.max(0, targetTop)), behavior: "smooth" });
    return;
  }

  cardEl.scrollIntoView({
    behavior: "smooth",
    block: options.onlyIfClipped ? "nearest" : "center",
  });
}

/** Klik baris referensi: sorot baris + lompat ke halaman PDF-nya. */
function selectReference(id: string) {
  selectedRefId.value = id;
  expandedIds.add(id);
  void scrollToRow(id, { onlyIfClipped: true });
  viewer.value?.scrollToHighlight(id);
}

/** Klik sorotan di PDF: pilih referensi, atau referensi pasangan sebuah sitasi. */
function onViewerSelect(item: Pick<HighlightItem, "id" | "kind">) {
  if (item.kind === "reference") {
    selectedRefId.value = item.id;
    expandedIds.add(item.id);
    void scrollToRow(item.id);
    return;
  }

  const citation = citations.value.find((entry) => entry.id === item.id);
  const referenceId = citation?.reference?.id ?? null;
  // Sitasi tanpa padanan tidak punya baris referensi yang bisa disorot.
  if (!referenceId) return;
  selectedRefId.value = referenceId;
  expandedIds.add(referenceId);
  void scrollToRow(referenceId);
}

async function handleUpdateFinding(payload: {
  referenceId: string;
  status: ReviewableFindingStatus;
  selectedCandidateId: string | null;
  reason: string | null;
}) {
  const { [payload.referenceId]: _cleared, ...rest } = reviewErrors.value;
  reviewErrors.value = rest;

  try {
    await reviewReference(payload.referenceId, {
      status: payload.status,
      selected_candidate_id: payload.selectedCandidateId,
      reason: payload.reason,
    });
  } catch (caught) {
    const message =
      caught instanceof ApiError
        ? caught.detailMessages
        : caught instanceof Error
          ? caught.message
          : "Gagal memperbarui status referensi.";
    reviewErrors.value = { ...reviewErrors.value, [payload.referenceId]: message };
  }
}

/* ---------- Unduh laporan ---------- */

const reportBusy = shallowRef(false);
const reportError = shallowRef("");

async function downloadReport() {
  if (!props.id || reportBusy.value) return;
  reportBusy.value = true;
  reportError.value = "";
  try {
    const url = await reportUrl(props.id, { freshAfter: latestReviewedAt.value });
    window.open(url, "_blank");
  } catch (caught) {
    reportError.value = caught instanceof Error ? caught.message : "Gagal menyiapkan laporan.";
  } finally {
    reportBusy.value = false;
  }
}

/* ---------- Status pemuatan ---------- */

const pdfSrc = computed(() => documentData.value?.file?.url ?? "");
const isProcessing = computed(() => documentData.value?.status === "processing");
const notCompleted = computed(
  () => documentData.value !== null && documentData.value.status !== "completed",
);
const errorMessage = computed(() => {
  if (!error.value) return "";
  return error.value instanceof ApiError ? error.value.detailMessages : error.value.message;
});

function goBack() {
  router.push({ name: "upload" });
}

function goToProcessing() {
  if (props.id) router.push({ name: "processing", params: { id: props.id } });
}

onMounted(() => {
  // Router masih memakai `:id?` (lihat `router/index.ts`); tanpa id tidak ada hasil.
  if (!props.id) {
    router.replace({ name: "upload" });
    return;
  }
  void load();
});
</script>

<template>
  <div class="result-page flex-1 min-h-0 flex flex-col">
    <div class="shrink-0 border-b" :style="{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }">
      <div class="max-w-7xl mx-auto px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-wrap items-center gap-3">
          <button
            class="flex items-center gap-1 text-sm font-semibold"
            :style="{ color: 'var(--muted-foreground)' }"
            @click="goBack"
          >
            <span>&lsaquo;</span> Kembali
          </button>

          <span
            class="flex items-center gap-2 text-sm font-bold px-3 py-1.5 rounded-full"
            :style="{ backgroundColor: 'var(--secondary)', color: 'var(--foreground)' }"
          >
            <span
              class="w-5 h-5 rounded-full flex items-center justify-center text-xs font-extrabold"
              :style="{ backgroundColor: 'var(--foreground)', color: 'var(--card)' }"
              >{{ counts.total }}</span
            >
            Total Referensi
          </span>

          <span
            v-for="stat in headerStats"
            :key="stat.key"
            class="flex items-center gap-2 text-sm font-bold px-3 py-1.5 rounded-full"
            :style="{ backgroundColor: STATUS_META[stat.key].bg, color: STATUS_META[stat.key].fg }"
          >
            <span
              class="w-5 h-5 rounded-full flex items-center justify-center text-xs font-extrabold"
              :style="{ backgroundColor: 'white' }"
              >{{ stat.count }}</span
            >
            {{ STATUS_META[stat.key].label }}
          </span>
        </div>

        <div class="flex items-center gap-4">
          <div class="flex items-center gap-3">
            <svg width="56" height="56" viewBox="0 0 56 56">
              <circle cx="28" cy="28" :r="RING_RADIUS" fill="none" stroke="var(--secondary)" stroke-width="5" />
              <circle
                cx="28"
                cy="28"
                :r="RING_RADIUS"
                fill="none"
                stroke="#d97706"
                stroke-width="5"
                stroke-linecap="round"
                :stroke-dasharray="RING_CIRCUMFERENCE"
                :stroke-dashoffset="ringOffset"
                transform="rotate(-90 28 28)"
              />
              <text x="28" y="32" text-anchor="middle" font-size="13" font-weight="800" fill="var(--foreground)">
                {{ trustScore }}%
              </text>
            </svg>
            <div>
              <p class="text-sm font-bold" :style="{ color: 'var(--foreground)' }">Tingkat Kepercayaan</p>
              <p class="text-xs" :style="{ color: 'var(--muted-foreground)' }">
                {{ counts.valid }} dari {{ counts.total }} referensi valid
              </p>
            </div>
          </div>

          <button
            class="flex items-center gap-2 text-sm font-bold px-5 py-2.5 rounded-full text-white flex-shrink-0 disabled:opacity-60"
            :style="{ backgroundColor: 'var(--primary)' }"
            :disabled="reportBusy || notCompleted || !id"
            @click="downloadReport"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path d="M12 3v12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M7 10l5 5 5-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M3 15v4a2 2 0 002 2h14a2 2 0 002-2v-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            {{ reportBusy ? "Menyiapkan…" : "Unduh Laporan" }}
          </button>
        </div>
      </div>
    </div>

    <div class="result-workspace flex-1 min-h-0 flex flex-col">
      <div v-if="error" class="shrink-0 w-full max-w-7xl mx-auto px-6 pt-4">
        <div
          class="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm"
          :style="{ backgroundColor: STATUS_META.halu.bg, color: STATUS_META.halu.fg }"
        >
          <span>{{ errorMessage }}</span>
          <button class="font-bold underline" @click="load">Coba lagi</button>
        </div>
      </div>

      <div v-else-if="notCompleted" class="shrink-0 w-full max-w-7xl mx-auto px-6 pt-4">
        <div
          class="flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm"
          :style="{ backgroundColor: STATUS_META.pending.bg, color: STATUS_META.pending.fg }"
        >
          <span>Analisis dokumen ini belum selesai, jadi hasilnya belum lengkap.</span>
          <button class="font-bold underline" @click="goToProcessing">Lihat progres</button>
        </div>
      </div>

      <div v-if="reportError" class="shrink-0 w-full max-w-7xl mx-auto px-6 pt-3 text-sm" :style="{ color: STATUS_META.halu.fg }">
        {{ reportError }}
      </div>

      <div class="result-layout flex-1 min-h-0 w-full max-w-7xl mx-auto px-6 py-5 grid grid-cols-1 lg:grid-cols-5 gap-6">
        <section class="lg:col-span-3 flex flex-col min-h-0">
          <div class="document-paper flex-1 min-h-0 flex flex-col">
            <div class="document-toolbar shrink-0">
              <div class="flex items-center gap-2 min-w-0">
                <span class="document-file-icon">PDF</span>
                <div class="min-w-0">
                  <p class="document-file-name truncate">{{ documentData?.name ?? "Dokumen" }}</p>
                  <p class="document-file-meta">Hasil pemeriksaan sitasi</p>
                </div>
              </div>
            </div>

            <PdfHighlightViewer
              v-if="pdfSrc"
              ref="viewer"
              :src="pdfSrc"
              :highlights="highlights"
              :selected-id="selectedRefId"
              class="flex-1 min-h-0 rounded-none border-0 shadow-none"
              @select="onViewerSelect"
            />
            <div v-else class="document-viewer flex-1 min-h-0">
              <div class="document-viewer-empty">
                <p class="font-bold">{{ loading ? "Memuat dokumen…" : "Pratinjau PDF belum tersedia" }}</p>
                <p class="mt-1">File dokumen tidak dapat ditampilkan.</p>
              </div>
            </div>
          </div>
        </section>

        <div class="lg:col-span-2 reference-panel">
          <div class="shrink-0 flex items-center justify-between mb-3">
            <p class="text-xs font-bold tracking-widest" :style="{ color: 'var(--muted-foreground)' }">
              DAFTAR PUSTAKA
            </p>
            <p class="text-xs" :style="{ color: 'var(--muted-foreground)' }">{{ counts.total }} entri</p>
          </div>

          <div class="shrink-0 inline-flex flex-wrap self-start p-1 rounded-full mb-3" :style="{ backgroundColor: 'var(--secondary)' }">
            <button
              v-for="filter in filters"
              :key="filter.key"
              class="text-xs font-bold px-3.5 py-1.5 rounded-full transition-colors"
              :style="{
                backgroundColor: activeFilter === filter.key ? 'var(--card)' : 'transparent',
                color: activeFilter === filter.key ? 'var(--foreground)' : 'var(--muted-foreground)',
                boxShadow: activeFilter === filter.key ? '0 1px 2px rgba(15,22,41,0.08)' : 'none',
              }"
              @click="activeFilter = filter.key"
            >
              {{ filter.label }}
            </button>
          </div>

          <div ref="referenceListEl" class="reference-panel-list flex flex-col gap-3">
            <ReferenceCard
              v-for="reference in filteredReferences"
              :key="reference.id"
              :ref="(el) => setRowRef(reference.id, el)"
              :reference="reference"
              :selected="selectedRefId === reference.id"
              :expanded="expandedIds.has(reference.id)"
              :saving="updatingReferenceIds.has(reference.id)"
              :disabled="isProcessing"
              :review-error="reviewErrors[reference.id] ?? ''"
              @select="selectReference"
              @toggle-expand="toggleExpanded"
              @update-finding="handleUpdateFinding"
            />

            <p v-if="filteredReferences.length === 0" class="text-sm text-center py-8" :style="{ color: 'var(--muted-foreground)' }">
              Tidak ada referensi pada kategori ini.
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
