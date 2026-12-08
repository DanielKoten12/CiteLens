import type {
  ApiCitation,
  Candidate,
  FindingStatus,
  ReviewableFindingStatus,
} from "@/types/api";

/**
 * Bucket hanya untuk tampilan. Verdict tetap milik backend
 * (`reference_findings.status`); frontend tidak memutuskan valid/invalid.
 */
export type Bucket = "valid" | "warning" | "halu" | "pending";

export interface ReferenceRow {
  id: string;
  index: number;
  bucket: Bucket;
  findingStatus: FindingStatus;
  title: string;
  authors: string | null;
  year: number | null;
  doi: string | null;
  reason: string | null;
  confidence: number | null;
  isManual: boolean;
  selectedCandidateId: string | null;
  candidates: Candidate[];
  citations: ApiCitation[];
}

export interface StatusMeta {
  label: string;
  bg: string;
  fg: string;
}

export interface ReviewStatusOption {
  value: ReviewableFindingStatus;
  label: string;
  description: string;
  bucket: Exclude<Bucket, "pending">;
}

export const STATUS_BUCKET: Record<FindingStatus, Bucket> = {
  valid: "valid",
  suspicious: "warning",
  invalid: "halu",
  not_found: "halu",
  pending: "pending",
};

export const STATUS_META: Record<Bucket, StatusMeta> = {
  valid: { label: "Valid", bg: "#dcfce7", fg: "#15803d" },
  warning: { label: "Perlu Dicek", bg: "#fef3c7", fg: "#b45309" },
  halu: { label: "Tidak Valid", bg: "#fee2e2", fg: "#b91c1c" },
  pending: { label: "Belum Dicek", bg: "#e2e8f0", fg: "#475569" },
};

export const FINDING_STATUS_LABEL: Record<FindingStatus, string> = {
  valid: "Valid",
  suspicious: "Perlu Dicek",
  invalid: "Tidak Valid",
  not_found: "Tidak Ditemukan",
  pending: "Belum Dicek",
};

export const REVIEW_STATUS_OPTIONS: readonly ReviewStatusOption[] = [
  {
    value: "valid",
    label: "Valid",
    description: "Referensi sesuai & terverifikasi",
    bucket: "valid",
  },
  {
    value: "suspicious",
    label: "Perlu Dicek",
    description: "Ada perbedaan atau perlu tinjauan lanjut",
    bucket: "warning",
  },
  {
    value: "invalid",
    label: "Tidak Valid",
    description: "Metadata atau DOI referensi keliru",
    bucket: "halu",
  },
  {
    value: "not_found",
    label: "Tidak Ditemukan",
    description: "Tidak ada di sumber eksternal (kategori Tidak Valid)",
    bucket: "halu",
  },
];

/**
 * `citation.status` sudah mencakup `unresolved` di `docs/API_SPEC.md` §2.6, tetapi
 * `types/api.ts` belum memuatnya, jadi dipetakan sebagai Record<string, string>.
 */
export const CITATION_STATUS_LABEL: Record<string, string> = {
  valid: "valid",
  unreliable: "tidak reliabel",
  pending: "menunggu",
  hallucination: "tanpa padanan",
  unresolved: "belum pasti",
};

export function bucketForStatus(status: FindingStatus): Bucket {
  return STATUS_BUCKET[status];
}

export function statusMetaFor(status: FindingStatus): StatusMeta {
  return STATUS_META[STATUS_BUCKET[status]];
}

export function hexToRgba(hex: string, alpha: number): string {
  const parsed = hex.replace("#", "");
  const r = parseInt(parsed.substring(0, 2), 16);
  const g = parseInt(parsed.substring(2, 4), 16);
  const b = parseInt(parsed.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
