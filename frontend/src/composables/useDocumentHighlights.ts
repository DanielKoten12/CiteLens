import { computed, shallowRef } from "vue";
import { ApiError } from "@/lib/api";
import { documentsApi } from "@/lib/documents";
import {
  mockCitations,
  mockDocument,
  mockFindings,
  mockPage,
  mockReferences,
} from "@/mocks";
import type {
  ApiCitation,
  ApiDocument,
  ApiFinding,
  ApiReference,
  Paginated,
  ReviewableFindingStatus,
} from "@/types/api";
import type { HighlightItem } from "@/types/viewer";

type HighlightSource = {
  get: (id: string) => Promise<{ data: ApiDocument }>;
  references: (id: string, params?: { page?: number; per_page?: number }) => Promise<Paginated<ApiReference>>;
  citations: (
    id: string,
    params?: { page?: number; per_page?: number; reference_id?: string },
  ) => Promise<Paginated<ApiCitation>>;
  findings: (id: string, params?: { page?: number; per_page?: number }) => Promise<Paginated<ApiFinding>>;
  reference: (id: string) => Promise<{ data: ApiReference }>;
  citation: (id: string) => Promise<{ data: ApiCitation }>;
};

type CachedHighlightsData = {
  document: ApiDocument | null;
  references: ApiReference[];
  citations: ApiCitation[];
};

const cache = new Map<string, CachedHighlightsData>();

function wait(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function withRateLimitRetry<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429 || attempt === 2) throw error;
      await wait(1100);
    }
  }
  throw new Error("Permintaan API gagal setelah percobaan ulang.");
}

async function allPages<T>(
  request: (page: number) => Promise<Paginated<T>>,
): Promise<T[]> {
  const items: T[] = [];
  let page = 1;
  let lastPage = 1;

  do {
    const response = await withRateLimitRetry(() => request(page));
    items.push(...response.data);
    lastPage = response.meta.last_page;
    page += 1;
  } while (page <= lastPage);

  return items;
}

async function mapWithConcurrency<T, R>(
  values: T[],
  limit: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;

  async function worker() {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(values[index]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

function createMockSource(): HighlightSource {
  return {
    get: async () => ({ data: mockDocument }),
    references: async () => mockPage(mockReferences.map(({ locations: _locations, ...reference }) => reference)),
    citations: async (_id, params) => {
      const items = mockCitations.map(({ locations: _locations, ...citation }) => citation);
      return mockPage(
        params?.reference_id
          ? items.filter((citation) => citation.reference?.id === params.reference_id)
          : items,
      );
    },
    findings: async () => mockPage(mockFindings),
    reference: async (id) => ({
      data: mockReferences.find((reference) => reference.id === id) ?? mockReferences[0],
    }),
    citation: async (id) => ({
      data: mockCitations.find((citation) => citation.id === id) ?? mockCitations[0],
    }),
  };
}

function createApiSource(): HighlightSource {
  return documentsApi;
}

function locationsByEntity(findings: ApiFinding[]) {
  const references = new Map<string, ApiFinding["locations"]>();
  const citations = new Map<string, ApiFinding["locations"]>();
  for (const finding of findings) {
    if (finding.reference_id) references.set(finding.reference_id, finding.locations);
    if (finding.citation_id) citations.set(finding.citation_id, finding.locations);
  }
  return { references, citations };
}

function frontendFileUrl(document: ApiDocument): ApiDocument {
  if (!document.file?.url) return document;

  try {
    const url = new URL(document.file.url, window.location.origin);
    if (url.pathname.startsWith("/storage/")) {
      return {
        ...document,
        file: { ...document.file, url: `${url.pathname}${url.search}` },
      };
    }
  } catch {
    // Keep the backend URL unchanged if it is not a valid absolute/relative URL.
  }

  return document;
}

export type ReviewReferencePayload = {
  status: ReviewableFindingStatus;
  selected_candidate_id?: string | null;
  reason?: string | null;
};

export function useDocumentHighlights(
  documentId?: string,
  options: { mock?: boolean } = {},
) {
  const documentState = shallowRef<ApiDocument | null>(null);
  const referencesState = shallowRef<ApiReference[]>([]);
  const citationsState = shallowRef<ApiCitation[]>([]);
  const loadingState = shallowRef(false);
  const errorState = shallowRef<ApiError | Error | null>(null);
  const updatingReferenceIdsState = shallowRef<Set<string>>(new Set());
  const cacheKey = options.mock ? "mock" : documentId ?? "";

  const highlights = computed<HighlightItem[]>(() => [
    ...referencesState.value.map((reference) => ({
      id: reference.id,
      kind: "reference" as const,
      status: reference.finding?.status ?? "pending",
      locations: reference.locations ?? [],
    })),
    ...citationsState.value.map((citation) => ({
      id: citation.id,
      kind: "citation" as const,
      status: citation.status,
      locations: citation.locations ?? [],
    })),
  ]);

  function syncCache() {
    if (!cacheKey) return;
    cache.set(cacheKey, {
      document: documentState.value,
      references: referencesState.value,
      citations: citationsState.value,
    });
  }

  function setUpdating(referenceId: string, active: boolean) {
    const next = new Set(updatingReferenceIdsState.value);
    if (active) next.add(referenceId);
    else next.delete(referenceId);
    updatingReferenceIdsState.value = next;
  }

  async function load() {
    if (!cacheKey) {
      errorState.value = new Error("ID dokumen tidak tersedia.");
      return;
    }

    const cached = cache.get(cacheKey);
    if (cached) {
      documentState.value = cached.document;
      referencesState.value = cached.references;
      citationsState.value = cached.citations;
      return;
    }

    loadingState.value = true;
    errorState.value = null;
    try {
      const source = options.mock ? createMockSource() : createApiSource();
      const id = options.mock ? "mock-document" : documentId!;
      const [documentResponse, referenceItems, citationItems, findingItems] = await Promise.all([
        withRateLimitRetry(() => source.get(id)),
        allPages((page) => source.references(id, { page, per_page: 100 })),
        allPages((page) => source.citations(id, { page, per_page: 100 })),
        allPages((page) => source.findings(id, { page, per_page: 100 })),
      ]);

      const locations = locationsByEntity(findingItems);

      // TODO: hapus fallback detail ini jika endpoint list sudah memuat locations.
      const referenceDetails = await mapWithConcurrency(
        referenceItems.filter((reference) => !reference.locations?.length),
        4,
        (reference) => withRateLimitRetry(() => source.reference(reference.id)),
      );
      const citationDetails = await mapWithConcurrency(
        citationItems.filter((citation) => !citation.locations?.length),
        4,
        (citation) => withRateLimitRetry(() => source.citation(citation.id)),
      );
      const detailReferences = new Map(referenceDetails.map(({ data }) => [data.id, data]));
      const detailCitations = new Map(citationDetails.map(({ data }) => [data.id, data]));

      const enrichedReferences = referenceItems.map((reference) => {
        const detail = detailReferences.get(reference.id);
        const findingLocations = locations.references.get(reference.id);
        return {
          ...reference,
          // Detail membawa `finding.candidates` + `citations`; list hanya ringkasannya.
          ...(detail ?? {}),
          finding: detail?.finding ?? reference.finding,
          locations: findingLocations?.length
            ? findingLocations
            : reference.locations?.length
              ? reference.locations
              : detail?.locations ?? [],
        };
      });
      const enrichedCitations = citationItems.map((citation) => {
        const detail = detailCitations.get(citation.id);
        const findingLocations = locations.citations.get(citation.id);
        return {
          ...citation,
          locations: findingLocations?.length
            ? findingLocations
            : citation.locations?.length
              ? citation.locations
              : detail?.locations ?? [],
        };
      });

      documentState.value = frontendFileUrl(documentResponse.data);
      referencesState.value = enrichedReferences;
      citationsState.value = enrichedCitations;
      syncCache();
    } catch (caught) {
      errorState.value = caught instanceof ApiError || caught instanceof Error
        ? caught
        : new Error("Gagal memuat data dokumen.");
    } finally {
      loadingState.value = false;
    }
  }

  async function reviewReference(referenceId: string, body: ReviewReferencePayload) {
    if (!cacheKey || updatingReferenceIdsState.value.has(referenceId)) return;

    setUpdating(referenceId, true);
    try {
      if (options.mock) {
        const now = new Date().toISOString();
        referencesState.value = referencesState.value.map((reference) => {
          if (reference.id !== referenceId) return reference;
          const existing = reference.finding;
          return {
            ...reference,
            finding: {
              id: existing?.id ?? `manual-${referenceId}`,
              status: body.status,
              confidence: existing?.confidence ?? null,
              reason: body.reason ?? existing?.reason ?? null,
              selected_candidate_id:
                body.selected_candidate_id !== undefined
                  ? body.selected_candidate_id
                  : (existing?.selected_candidate_id ?? null),
              is_manual: true,
              reviewed_by: existing?.reviewed_by ?? "mock-user",
              reviewed_at: now,
              candidates: existing?.candidates,
            },
          };
        });
        syncCache();
        return;
      }

      const { data: reviewed } = await documentsApi.reviewReference(referenceId, body);

      referencesState.value = referencesState.value.map((reference) => {
        if (reference.id !== referenceId) return reference;
        const existing = reference.finding;
        return {
          ...reference,
          finding: {
            id: reviewed.id,
            status: reviewed.status,
            confidence: reviewed.confidence,
            reason: reviewed.reason,
            selected_candidate_id: reviewed.selected_candidate_id,
            is_manual: reviewed.is_manual,
            reviewed_by: reviewed.reviewed_by,
            reviewed_at: reviewed.reviewed_at,
            candidates: existing?.candidates,
          },
        };
      });

      const hasPairedCitations = citationsState.value.some(
        (citation) => citation.reference?.id === referenceId,
      );
      if (hasPairedCitations && documentId) {
        const refreshed = await allPages((page) =>
          withRateLimitRetry(() =>
            documentsApi.citations(documentId, {
              page,
              per_page: 100,
              reference_id: referenceId,
            }),
          ),
        );
        const byId = new Map(refreshed.map((citation) => [citation.id, citation]));
        citationsState.value = citationsState.value.map((citation) => {
          const fresh = byId.get(citation.id);
          if (!fresh) return citation;
          return {
            ...citation,
            ...fresh,
            locations: fresh.locations?.length ? fresh.locations : citation.locations,
          };
        });
      }

      syncCache();
    } finally {
      setUpdating(referenceId, false);
    }
  }

  return {
    document: computed(() => documentState.value),
    references: computed(() => referencesState.value),
    citations: computed(() => citationsState.value),
    highlights,
    loading: computed(() => loadingState.value),
    error: computed(() => errorState.value),
    updatingReferenceIds: computed(() => updatingReferenceIdsState.value),
    load,
    reviewReference,
  };
}
