import { api } from "@/lib/api";
import type {
  ApiCitation,
  ApiDocument,
  ApiFinding,
  ApiReference,
  ApiReport,
  DocumentStatusData,
  Envelope,
  Paginated,
  ReferenceFindingReview,
  ReviewableFindingStatus,
} from "@/types/api";

/**
 * Ubah objek parameter jadi query string. Parameter bertipe `object`
 * (bukan Record<string, unknown>) supaya interface seperti PageParams
 * diterima TypeScript. Nilai undefined / null / "" dilewati.
 */
function qs(params: object = {}): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  }
  const str = s.toString();
  return str ? `?${str}` : "";
}

interface PageParams {
  page?: number;
  per_page?: number; // default 15, maks 100
}

export const documentsApi = {
  /* ----- Dokumen ----- */

  /** POST /documents (multipart). Balasan 202; analisis berjalan asinkron. */
  upload(file: File, name?: string) {
    const fd = new FormData();
    fd.append("file", file);
    if (name) fd.append("name", name);
    return api<Envelope<ApiDocument>>("/documents", {
      method: "POST",
      body: fd,
    });
  },

  list: (p?: PageParams & { status?: string; q?: string; sort?: string }) =>
    api<Paginated<ApiDocument>>(`/documents${qs(p)}`),

  get: (id: string) => api<Envelope<ApiDocument>>(`/documents/${id}`),

  /** Endpoint polling ringan. Batas 120 request/menit/pengguna. */
  status: (id: string) =>
    api<Envelope<DocumentStatusData>>(`/documents/${id}/status`),

  /** Hanya untuk dokumen berstatus failed, selain itu 409. */
  retry: (id: string) =>
    api<Envelope<ApiDocument>>(`/documents/${id}/retry`, { method: "POST" }),

  remove: (id: string) => api<null>(`/documents/${id}`, { method: "DELETE" }),

  /** Hapus seluruh riwayat milik pengguna. */
  purge: () => api<null>("/documents", { method: "DELETE" }),

  /* ----- Referensi, sitasi, temuan per dokumen ----- */

  references: (
    id: string,
    p?: PageParams & { status?: string; has_doi?: boolean },
  ) => api<Paginated<ApiReference>>(`/documents/${id}/references${qs(p)}`),

  citations: (
    id: string,
    p?: PageParams & { status?: string; reference_id?: string },
  ) => api<Paginated<ApiCitation>>(`/documents/${id}/citations${qs(p)}`),

  findings: (
    id: string,
    p?: PageParams & { type?: string; severity?: string },
  ) => api<Paginated<ApiFinding>>(`/documents/${id}/findings${qs(p)}`),

  /* ----- Detail + review manual ----- */

  reference: (id: string) => api<Envelope<ApiReference>>(`/references/${id}`),

  citation: (id: string) => api<Envelope<ApiCitation>>(`/citations/${id}`),

  /** PATCH /references/{id}/finding. status: valid|suspicious|invalid|not_found */
  reviewReference: (
    id: string,
    body: {
      status: ReviewableFindingStatus;
      selected_candidate_id?: string | null;
      reason?: string | null;
    },
  ) =>
    api<Envelope<ReferenceFindingReview>>(`/references/${id}/finding`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  /** Pasangkan sitasi ke referensi (satu dokumen), atau null untuk melepas. */
  pairCitation: (id: string, referenceId: string | null) =>
    api<Envelope<unknown>>(`/citations/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ researched_document_reference_id: referenceId }),
    }),

  /* ----- Laporan PDF ----- */

  /** Hanya untuk dokumen completed, selain itu 409. */
  createReport: (docId: string) =>
    api<Envelope<ApiReport>>(`/documents/${docId}/reports`, { method: "POST" }),

  reports: (docId: string) =>
    api<Paginated<ApiReport>>(`/documents/${docId}/reports`),

  report: (id: string) => api<Envelope<ApiReport>>(`/reports/${id}`),

  removeReport: (id: string) =>
    api<null>(`/reports/${id}`, { method: "DELETE" }),
};

/**
 * URL laporan PDF yang siap diunduh untuk dokumen `completed`.
 * Pakai laporan yang sudah selesai bila belum ada tinjauan manual setelahnya;
 * kalau belum ada atau sudah usang setelah review, buat lalu tunggu prosesnya.
 */
export async function reportUrl(
  documentId: string,
  options: { freshAfter?: string | null } = {},
): Promise<string> {
  const existing = await documentsApi.reports(documentId);
  const cutoff = options.freshAfter ? Date.parse(options.freshAfter) : Number.NaN;
  const ready = existing.data.find((report) => {
    if (report.status !== "completed" || !report.download_url) return false;
    if (Number.isNaN(cutoff)) return true;
    const generatedAt = report.generated_at ? Date.parse(report.generated_at) : Number.NaN;
    return !Number.isNaN(generatedAt) && generatedAt >= cutoff;
  });
  if (ready?.download_url) return ready.download_url;

  const created = await documentsApi.createReport(documentId);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const { data } = await documentsApi.report(created.data.id);
    if (data.status === "completed" && data.download_url) return data.download_url;
    if (data.status === "failed") {
      throw new Error(data.error ?? "Pembuatan laporan gagal.");
    }
  }

  throw new Error("Laporan belum siap. Coba lagi beberapa saat lagi.");
}
