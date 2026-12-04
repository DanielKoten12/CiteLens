# Architecture — Dafpus Cek

This document describes the system's components, responsibility boundaries, data flow and
deployment topology. The **public contract** is `docs/API_SPEC.md`; the **domain schema** is
`docs/DB_SCHEMA.md`. Where this document and those disagree, the canonical specs win.

---

## 1. System context

```text
┌──────────────┐        REST / JSON (public, /api/v1)        ┌─────────────────────┐
│  Vue 3 SPA   │ ─────────────────────────────────────────▶ │   Laravel API       │
│  (CiteLens)  │ ◀───────────────────────────────────────── │  auth · orchestration│
└──────────────┘                                            │  scoring · reports  │
                                                            └──────────┬──────────┘
                                                                       │
                        ┌──────────────────────────────┬───────────────┼───────────────────┐
                        ▼                              ▼               ▼                   ▼
                 MySQL / Postgres              Queue worker     FastAPI inference   Metadata sources
                 (docs/DB_SCHEMA.md)          (async pipeline)  (internal network)   Crossref · Garuda ·
                                                                                     Semantic Scholar · OpenAlex
                                                                                     (outbound HTTP)
                                                                      │
                                                          ┌───────────┴───────────┐
                                                          ▼                       ▼
                                                       GROBID                   SBERT
                                                (refs + citations +        (sentence
                                                 coordinates)              embeddings)
```

- **Laravel is the source of truth.** It owns auth, persistence, orchestration, scoring and all
  public endpoints.
- **FastAPI (`inference/`) is an internal inference server only.** It is not part of the public
  contract and must never be called by the browser.
- **Crossref**, the **Garuda** catalogue page, **Semantic Scholar** and **OpenAlex** are fetched
  outbound by Laravel only (queue workers), as ordered metadata chains: Crossref is primary and
  authoritative; Garuda (parsed HTML, no API), Semantic Scholar and OpenAlex are supplemental
  fallbacks. DOI resolution runs Crossref → Semantic Scholar → OpenAlex.

---

## 2. Responsibility boundaries

| Concern | Owner | Notes |
|---|---|---|
| Auth, authorization, persistence, document lifecycle | Laravel | Sanctum tokens; ownership scoped queries |
| Orchestration, status/progress | Laravel | Queue job + `analysis_*` columns |
| Metadata-source lookups (Crossref, Garuda, Semantic Scholar, OpenAlex), DOI resolution, candidate ranking/scoring | Laravel | Never from the frontend |
| String similarity (Jaro-Winkler, Levenshtein), exact matching | Laravel | Scoring stays server-side |
| Document parsing, reference/citation extraction, coordinates | FastAPI + GROBID | Internal |
| Semantic embeddings (SBERT) | FastAPI + SBERT | Internal, batched |
| API response formatting, manual review, report orchestration | Laravel | spatie/laravel-data DTOs (`backend/app/Data/`) |
| Rendering verdicts, highlights, history | Vue SPA | Never decides validity |

Hard rules:

1. GROBID/SBERT functionality is never exposed as public API endpoints.
2. The frontend never accesses the database, GROBID, SBERT or any metadata source directly.
3. The frontend never decides whether a reference is valid; it renders Laravel's verdicts.
4. Scoring and citation-status derivation are implemented **once**, server-side.

---

## 3. Technology stack

| Layer | Technology |
|---|---|
| Frontend | Vue 3 + TypeScript, Vite 6, Pinia, vue-router, Tailwind 4, shadcn-vue (`reka-ui`), `pdfjs-dist` |
| Backend | PHP 8.3+ (local CLI 8.5), Laravel 13, spatie/laravel-data 4 (DTOs), Laravel Sanctum, Pest 5, Pint |
| Database | MySQL/Postgres (target); SQLite for local dev and tests |
| Queue | Laravel queue (`QUEUE_CONNECTION=database` by default; `sync` in tests) |
| Inference | Python 3.14, FastAPI (`fastapi[standard]`), uv-managed; GROBID, PyMuPDF + SBERT |
| Reports | `gotenberg/gotenberg-php` 2.x (HTML→PDF) over a Guzzle PSR-18 client; Blade template rendered to HTML in Laravel |
| External | Crossref REST API; Garuda search page (HTML fallback, no public API); Semantic Scholar Graph API; OpenAlex Works API (both key-gated) |

---

## 4. Repository layout

```text
/
├── docs/                      # canonical specs + this architecture/requirements set
├── frontend/                  # Vue 3 SPA ("CiteLens")
│   └── src/{views,components,stores,router,types,lib}
├── backend/                   # Laravel application
│   ├── routes/{web.php,api.php}
│   ├── app/{Http,Models,Services,Jobs,Providers,Exceptions}
│   ├── config/
│   └── database/{migrations,factories,seeders}
└── inference/                 # FastAPI internal inference service
    ├── src/inference/         # main.py, config.py, schemas.py, api/, grobid/
    └── tests/                 # pytest (hermetic MockTransport; opt-in integration)
```

Backend entry points: `backend/bootstrap/app.php` (middleware/exception bootstrap),
`backend/routes/api.php` (API routes under `/api/v1`). The FastAPI entry point is
`inference.main:app` (`inference/src/inference/main.py`).

---

## 5. Backend layered design

```text
routes/api.php
      │
      ▼
Http/Controllers/Api/*            ← transport: request → resource + HTTP status
      │  (FormRequest validation)   (Http/Requests/*)
      ▼
Services/*                        ← orchestration, transactions, domain rules
      │
      ├── Models/* (Eloquent)      ← persistence + relationships
      ├── Jobs/* (queued)          ← async analysis / report generation
      └── Inference client         ← HTTP to FastAPI (internal)
```

Conventions:

- **Form Requests** own validation and map failures to the canonical error envelope
  (e.g. `UploadDocumentRequest` maps `Max` → `413 PAYLOAD_TOO_LARGE`, `Mimes`/`Mimetypes` →
  `415 UNSUPPORTED_MEDIA_TYPE`, else `422 VALIDATION_ERROR`).
- **Services** own transactions and cross-model invariants. `DocumentUploadService` writes the
  document + file transactionally and cleans up the stored file if the DB write fails.
- **Data DTOs** (`app/Data/`, **`spatie/laravel-data`**) own response shaping
  (`ResearchedDocumentDetailData`, `FilePreviewData`, etc.) so the envelope stays consistent.
  Name DTOs by entity and role — `EntitySummaryData` (lists), `EntityDetailData` (detail/action
  responses), `EntityPreviewData` (related data embedded in another DTO) — and only add one when
  an endpoint needs it. Use injectors, casts, castables, transformer when needed instead of manual
  logic inside a FromModel static function.
- **Exceptions** render the canonical envelope next to their definition
  (`DocumentUploadFailedException::render()`).

## 6. Frontend design

- `<script setup>` + Composition API; Pinia stores for state; typed models in `src/types/`.
- Routing + auth guard in `src/router/index.ts` (`public` routes for login/register/forgot;
  everything else requires auth).
- API access belongs in stores/services — **not** inside view markup.
- The document viewer uses `pdfjs-dist`; highlight boxes come from backend location records
  (`pdf_points_top_left` coordinate system, 1-based pages).
- **Current status:** `src/stores/auth.ts` is a mock (no API calls yet) and `src/types/index.ts`
  uses prototype types (`valid | warning | halu`, numeric ids, `trustScore`) that predate the API
  contract. Treat them as disposable UI scaffolding; map to canonical UUIDs/enums when wiring the
  API. The API base URL is not wired yet — use a `VITE_API_BASE_URL`-style variable when it is.

---

## 7. Analysis pipeline

Upload and analysis start are intentionally combined in `POST /api/v1/documents`.

```text
POST /documents
  1. store PDF + create researched_documents (status=pending, step=queued) + files row
  2. dispatch AnalyzeDocumentJob → respond 202 immediately
       │
       ▼  (queue worker)
  3. FastAPI POST /v1/extract (GROBID)
        → insert references + reference locations
        → insert citations + citation locations
  4. per reference: ordered metadata chains (Laravel)
        → DOI resolution: Crossref → Semantic Scholar → OpenAlex (first answer wins;
          all-miss = invalid, unanswerable + unconfirmed = pending)
        → bibliographic search: Crossref (always) → Garuda → Semantic Scholar → OpenAlex,
          stopping at the first plausible title (+DOI) match
        → merge/dedupe across sources; insert ranked reference_finding_candidates (`source`)
  5. scoring (Laravel): Jaro-Winkler + Levenshtein + SBERT embeddings
        → confidence, selected_candidate_id → upsert reference_findings
  6. resolve citations → set researched_document_citations.researched_document_reference_id
        → unpaired citations surface as hallucination
  7. compute summary counts → status=completed
  8. on unrecoverable error → status=failed + analysis_error
```

The worker updates `analysis_progress` (0–100) and `analysis_step` as it advances. The canonical
step sequence is:
`queued → extracting → persisting → crossref_validation → embedding → scoring → resolving_citations → generating_report → completed`.

Clients poll `GET /documents/{id}/status` (~2 s, backing off to 5 s after 30 s) and stop on
`completed`/`failed`. Progress must never be produced synchronously inside the upload request.

### 7.1 Scoring model

The matching algorithm combines several signals; weights/thresholds are configurable and tuned
via the evaluation metrics in `docs/TEST_PLAN.md`.

| Signal | Method | Applied to |
|---|---|---|
| Exact match | equality | DOI, year |
| Character similarity | Levenshtein (normalised) | journal/source names |
| Author similarity | Jaro-Winkler | author names |
| Semantic title similarity | SBERT embeddings + cosine similarity | titles |
| Metadata agreement | field-by-field comparison | authors, year, source |

A DOI that resolves but whose metadata conflicts with the entry must be distinguishable from a
DOI that does not resolve at all (case 1 vs. case 2 in `PRODUCT_REQUIREMENTS.md`). SBERT output is
only one indicator and must be combined with the other signals — it is never sufficient on its
own.

Scoring is **source-agnostic** (D-09-11): a candidate's `source` determines provenance, merge order
and the reason wording, never its score. The ordered chains decide *where* to look and *when to
stop*, not how good a match is. Candidate merge/dedupe is DOI-first, then normalized title, and a
DOI-bearing record replaces an equivalent DOI-less one so a local-catalogue hit cannot shadow the
same publication's DOI. The final persisted list is capped after ranking
(`analysis.metadata.max_candidates_per_reference`).

Outage policy is per source (`analysis.metadata.failure_policies`, env-overridable): `fatal` fails
the document on the first failure of a run; `degrade` records the failure, skips the source and can
never turn "we could not check" into `not_found`/`invalid`. Optional sources get a per-document
request budget, a shared cache/throttle and a cache-backed circuit breaker.

---

## 8. Async processing and state transitions

```text
pending ──▶ processing ──▶ completed
                    └────▶ failed ──(retry)──▶ pending
```

- Terminal `completed` includes documents that have findings.
- `POST /documents/{document}/retry` is valid **only** from `failed`; otherwise `409 CONFLICT`.
- Reports follow `pending → processing → completed | failed`, are generated **on demand for
  completed documents only** and stored as PDF; a document may have multiple reports and a failed
  report is regenerated with another `POST` (no queue-level retry). See
  `docs/API_SPEC.md` §8.

### 8.1 Report generation pipeline

Report generation is asynchronous and orchestrated by `GenerateDocumentReportJob` (payload: report
id, `tries = 1`, `WithoutOverlapping` per report):

```text
pending ──▶ processing ──▶ completed
                    └────▶ failed

ReportDataBuilder → ReportTemplateRenderer (Blade → HTML) → ReportRenderer (Gotenberg: HTML → PDF)
        → DocumentFileManager::storePdf (reports.disk) → ReportStateService::markCompleted
```

- `ReportStateService` is the only writer of `status`/`error`/`file_id`/`generated_at`; the job and
  its `failed()` hook call it.
- `ReportRenderer` is the internal seam; the production implementation is
  `GotenbergReportRenderer` calling the internal Gotenberg service (private network only).
- `files.disk` records the disk each stored object lives on, so report PDFs on `reports.disk` and
  document uploads on `filesystems.default` are deleted/URL-resolved per row.

Tests configure `QUEUE_CONNECTION=sync` (see `backend/phpunit.xml`); production uses the database
queue. Code must not assume either.

---

## 9. Data model (overview)

Canonical schema: `docs/DB_SCHEMA.md` (first DBML block). All PKs are UUID v4; deletion is a hard
cascade.

```text
users
 └── researched_documents ── files (polymorphic: fileable_type/fileable_id)
        ├── researched_document_references
        │      ├── researched_document_reference_locations
        │      └── reference_findings
        │             └── reference_finding_candidates
        ├── researched_document_citations (nullable → reference)
        │      └── researched_document_citation_locations
        └── generated_document_reports ── files
```

Key rules:

- **Citation status is derived, never stored.** Compute it in one shared place (accessor/resource)
  from the pairing + paired reference finding status. Manual review therefore immediately changes
  every dependent citation's status.
- **Locations** store 1-based page numbers and bounding boxes in `pdf_points_top_left`; do not
  change coordinate semantics casually.
- **Findings** carry the verdict + audit fields; **candidates** carry the ranked alternatives.
- **Files** are polymorphic and record the private `disk` they live on (`files.disk`); every URL and
  deletion resolves the disk from the row (D-06-02). Reports link their stored PDF through
  `generated_document_reports.file_id` (FK, `nullOnDelete`).

---

## 10. Inference service contract (internal)

Base URL `http://inference:8000` (private network, no auth in v1). Defined in `API_SPEC.md` §9.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | `{ status, grobid, sbert }` liveness |
| POST | `/v1/extract` | Multipart PDF → references + citations + coordinates (GROBID) |
| POST | `/v1/embeddings` | Batch texts → vectors (SBERT) |

The service currently reports `status`/`grobid`; `sbert` arrives with the embeddings slice.
Batch embedding requests (e.g. 32 texts) to bound latency/memory. Metadata consolidation is not
delegated to GROBID — Laravel controls validation so results stay reproducible. Failures surface
to the pipeline as `INFERENCE_UNAVAILABLE`.

---

## 11. Configuration and environment

- Backend template: `backend/.env.example` (DB, session, queue, cache, mail). `backend/.env` is
  git-ignored — never read or commit it.
- External services are configured through Laravel config (`backend/config/services.php`) plus
  `.env.example` placeholders (e.g. `CROSSREF_API_KEY=<configured through environment>`).
- The metadata chain **order** lives only in `backend/config/analysis.php`
  (`analysis.metadata.primary_sources` / `fallback_sources` / `doi_resolvers`) and is not
  env-overridable. Enablement, failure policy (`METADATA_FAILURE_POLICY_*`) and budgets are.
- Semantic Scholar and OpenAlex are key-gated (`SEMANTIC_SCHOLAR_API_KEY`,
  `OPENALEX_API_KEY`): without a key the source is disabled. Keys travel in request headers,
  never in URLs or logs.
- Frontend API base URL should come from a `VITE_*` variable, not a hardcoded URL.
- Inference is uv-managed (`pyproject.toml`, `uv.lock`, `.python-version` = 3.14).

Never commit secrets, tokens or credentials.

---

## 12. Deployment topology

| Component | Network exposure |
|---|---|
| Vue SPA | Public (static hosting) |
| Laravel API | Public, behind HTTPS; `/api/v1` |
| Queue worker | Private; same codebase, `queue:work` |
| Database | Private |
| FastAPI inference | **Private only** (not internet-facing) |
| Crossref, Garuda, Semantic Scholar, OpenAlex | Outbound HTTPS from workers; metadata only (Garuda is parsed HTML, no API; OpenAlex content downloads are out of scope) |

Report and document files are stored on a private disk; access is via signed/temporary URLs
(`FilePreviewData->url`).

### 12.1 Docker Compose stack

The repository implements this topology with Compose files at the repo root (runbook:
`docker/README.md`):

- `compose.yaml` — development stack (multi-arch GROBID `0.9.1-crf`, bind-mounted sources,
  Vite dev server, php-fpm + nginx);
- `compose.full.yaml` — overlay that swaps in the amd64-only GROBID `0.9.1-full` image when the
  higher reference-parsing accuracy is wanted (emulated on arm64 hosts);
- `compose.remote-grobid.yaml` — dev/demo overlay that skips the local GROBID container and points
  `inference` at a hosted GROBID (`REMOTE_GROBID_URL`), so no multi-GB image is needed. It moves
  uploaded documents outside the private network; not a production shape (`docs/SECURITY.md` §7);
- `compose.prod.yaml` — production-shaped overlay (built `prod` targets, no bind mounts, SPA baked
  into nginx, non-root inference service, config/view caches warmed at start);
- `compose.debug.yaml` — opt-in overlay publishing PostgreSQL/GROBID/inference/Gotenberg on
  `127.0.0.1` only.

Only the Laravel edge (`web`) and the SPA are published by default; GROBID, the inference service,
Gotenberg and the database never receive public ports (`docs/SECURITY.md` §7). Semantic scoring is
disabled by default in the container environment (`SCORING_SEMANTIC_ENABLED=false`); SBERT
(`POST /v1/embeddings`) is implemented, but the model download and image size have not been
validated in Docker yet (see `docker/README.md` §5).

---

## 13. Current implementation status

Verified against the repository:

- **Backend** is a Laravel 13 app. Present: the `User`, `ResearchedDocument`, `File` models plus
  the domain models `ResearchedDocumentReference(-Location)`, `ResearchedDocumentCitation(-Location)`,
  `ReferenceFinding(-Candidate)` and `GeneratedDocumentReport` with factories; canonical enums
  (`app/Enums/`, `docs/API_SPEC.md` §2.6); the canonical domain migration (`create_initial_tables`)
  plus the OQ-14 unique-index migration; the shared response/error-envelope layer
  (`ApiResponse`, `ApiError`, `ApiException` + `ApiExceptionRenderer`, per-resource 404/409/503
  exceptions); the `OwnedResourceFinder` ownership scoping; the `documents`/`document-status`
  rate limiters; Crossref/inference/scoring config placeholders plus `config/analysis.php`; the
  `DocumentTree`/`Fixtures` test harness; the enforced morph map; Sanctum auth
  (`AuthController`, `AuthService`, `RegisterRequest` / `LoginRequest`, `AuthenticationData` /
  `UserDetailData`, `ErrorResponseData`, `InvalidCredentialsException`) with the `/auth/*` routes;
  the upload slice (`UploadController`, `UploadDocumentRequest`, `DocumentUploadService`,
  `DocumentUploadFailedException`); and the **full `/documents` lifecycle** (`DocumentController` +
  `ListDocumentsRequest`; `DocumentQueryService`, `DocumentSummaryService`,
  `DocumentLifecycleService`, `DocumentAnalysisStateService`, `DocumentAnalysisResetService`,
  `DocumentDeletionService`, `DocumentFileManager`, `CitationStatusResolver`; summary/status/detail
  DTOs) including list/detail/status/retry/delete/purge. Upload dispatches `AnalyzeDocumentJob`
  after commit through the `RunsDocumentAnalysis` seam, which Phase 03 now binds to
  `AnalysisPipeline`: the canonical step machine (`AnalysisStepRegistry`, `AnalysisProgress`,
  `AnalysisFailureHandler`, `AnalysisContext`), the implemented steps (`ExtractDocumentStep`,
  `PersistExtractionStep`, `FinalizeAnalysisStep`), the internal inference client
  (`Services/Inference/InferenceClient` + `Data/Inference/*` DTOs + `ExtractionFailedException`),
  `DoiNormalizer`, the `WithoutOverlapping` job middleware and the inference contract fixtures/fakes
  (`tests/Support/InferenceFake`, `AnalysisHarness`). Phase 04 adds the Crossref layer
  (`Services/Crossref/CrossrefClient` + query builder/result mapper/value objects +
  `CrossrefUnavailableException`), the pure scoring engine (`Services/Scoring/*`: string/author/
  semantic similarity, local-venue detection, reason building, `ReferenceScorer`,
  `VerdictDecider`), the `crossref_validation`/`embedding`/`scoring` steps
  (`ValidateReferencesStep`, `EmbedReferencesStep`, `ScoreReferencesStep`), the transient
  `ReferenceVerificationBatch`/`EmbeddingIndex` context artifacts and the single automated writer
  (`Services/ReferenceFinding/ReferenceFindingWriter`). Phase 05 adds citation resolution
  (`Services/Citations/*`: `CitationMarkerParser`, `CitationResolver`, `CitationMatchConfig`,
  `CitationReference`/`CitationResolution` value objects, the `ResolveCitationsStep`), the
  verification read model (`ReferenceQueryService`, `CitationQueryService`, the reference/citation/
  finding DTOs, a shared `LocationPreviewData`), the manual review writers
  (`ReferenceFindingReviewService`, `CitationPairingService`) and the `/references` /
  `/citations` / `/findings` endpoints (`ReferenceController`, `CitationController`,
  `FindingsController`; the derived feed in `Services/Findings/{FindingsFeedQuery,FindingsFeedComposer}`).
  Phase 05.1 hardens citation resolution: `CitationMarkerParser` retains every APA pair/ordinal,
  `AuthorMatcher::names()` adds initials, `CitationCandidateScorer`/`CitationDecisionPolicy`/
  `CitationBatchResolver` implement soft-year scoring, ambiguity detection and cross-citation
  evidence consolidation, the GROBID `reference_index` is consumed as a validated prior, resolution
  provenance (`resolution_state`/`resolution_method`/`resolution_confidence`/
  `extraction_reference_index`) and `citation_resolution_candidates` are persisted, `unresolved` is a
  fifth derived status (severity `medium`), and `citations:evaluate` provides a seed evaluation
  harness. Phase 06 adds report generation: the `files.disk` column + report `file_id` FK
  migrations, `config/reports.php` + `services.gotenberg`, the `ReportRenderer` seam with
  `GotenbergReportRenderer` (official `gotenberg/gotenberg-php` client over an injected Guzzle
  PSR-18 transport), `PrivateFileUrlResolver`, the disk-aware `DocumentFileManager`
  (`storePdf`/`detachForReport`), the report read model/template (`ReportDataBuilder`,
  `ReportPayload`, `ReportTemplateRenderer`, `reports/document-report.blade.php`),
  `GenerateDocumentReportJob` with `ReportStateService`/`ReportFailureHandler`/
  `ReportDeletionService`, and the `/reports` endpoints (`ReportController`,
  `ReportGenerationService`, `ReportQueryService`, report DTOs). Phase 08 adds the Indonesian
  fallback: the source-agnostic `Services/Metadata/*` (`WorkMetadata`, `ReferenceQuery`) +
  `Contracts/Metadata/BibliographicSource` + `Enums/MetadataSource`, candidate provenance
  (`reference_finding_candidates.source`), `Services/Garuda/{GarudaClient,GarudaSearchParser,
  GarudaResultMapper}`, the gated/budgeted fallback in `ValidateReferencesStep`, and
  `GarudaUnavailableException` with the Crossref-shaped outage policy. Phase 09 adds the
  multi-source metadata search: `Contracts/Metadata/{DoiResolver,SourceUnavailableException}`,
  `MetadataSource::SemanticScholar`, the ordered `Services/Metadata/{MetadataSourceRegistry,
  MetadataSources,MetadataSourceChain,DoiResolutionChain,SourceChainPolicy,SourceChainState,
  SourceChainResult,DoiResolutionResult,WorkMetadataMerger}` layer (with
  `Support/{SearchCache,RequestThrottle,SourceCircuitBreaker}`), `Services/SemanticScholar/*` +
  `Services/OpenAlex/*` clients, the `crossref|garuda|semantic_scholar|openalex` provenance set,
  configurable
  `fatal|degrade` policies, per-source/document budgets, DOI `Unknown` → `pending`, and the
  candidate cap. **Missing:** the inference service implementation (FastAPI).
- **Frontend** is a working Vue 3 + Vite SPA with mocked auth and prototype types; the API is not
  wired yet.
- **Inference** implements `GET /health`, `POST /v1/extract` (GROBID with PyMuPDF layout-based
  reference/citation supplementation) and `POST /v1/embeddings` (SBERT) in
  `inference/src/inference/` with a hermetic pytest suite.

Everything described as "the pipeline" or "scoring" above is the **target** design; the document
lifecycle endpoints, the upload→job dispatch seam, the extraction/persistence half (Phase 03),
Crossref verification/scoring (Phase 04), citation resolution + the verification endpoints
(Phase 05), report generation + the `/reports` endpoints (Phase 06), the Garuda fallback (Phase 08)
and the multi-source metadata/DOI chains (Phase 09) exist today, while the FastAPI inference
service implements only the GROBID extraction slice (SBERT embeddings pending).

---

## 14. Design decisions and invariants

1. Upload and analysis start are one endpoint by design; keep processing asynchronous.
2. Laravel owns the decision; FastAPI only extracts and embeds.
3. Derive citation status; do not persist it.
4. Return `404` (not `403`) for foreign resources to avoid disclosing existence.
5. Hard delete with cascade — no soft deletes unless the schema is deliberately changed.
6. Keep migrations portable (SQLite dev, MySQL/Postgres target).
7. One shared implementation per business rule (scoring, citation derivation, envelope shaping).
8. Contract changes require updating `docs/API_SPEC.md` and/or `docs/DB_SCHEMA.md` in the same
   change.
