# Test Plan — Dafpus Cek

This plan defines how the product is verified. It follows the priorities in `AGENTS.md` §18 and
the contracts in `docs/API_SPEC.md` / `docs/DB_SCHEMA.md`.

---

## 1. Objectives

1. Prove the public API behaves exactly as `docs/API_SPEC.md` specifies.
2. Prove **ownership isolation** on every document-owned resource.
3. Prove the async analysis lifecycle and its state transitions.
4. Prove detection behaviour (DOI validation, DOI suggestion, citation consistency) against a
   labelled ground-truth dataset using precision/recall/F1.
5. Prove error envelopes, validation and rate limits.
6. Keep the internal inference contract stable.

## 2. Scope

**In scope:** backend API (Pest feature/unit), domain schema/migrations, scoring logic, queue
orchestration, inference service contract, frontend type-check/build, and the research evaluation
harness.

**Out of scope for automated tests:** visual design fidelity, third-party service uptime,
real Crossref/LLM quality beyond what fixtures cover.

---

## 3. Test levels

| Level | Tool | Location | Purpose |
|---|---|---|---|
| Unit | Pest | `backend/tests/Unit` | Pure logic: similarity, scoring, status derivation |
| Feature | Pest | `backend/tests/Feature` | HTTP endpoints, auth, DB, queue, envelopes |
| Contract | Pest (+ HTTP fake) | `backend/tests/Feature` | Inference client + Crossref client shapes |
| Inference | pytest (to add) | `inference/tests` | `/health`, `/v1/extract`, `/v1/embeddings` |
| Frontend | `vue-tsc` | `frontend` | Type safety (`npm run type-check`, `npm run build`) |
| Evaluation | script/harness | dataset | Precision/Recall/F1/confusion matrix |

### 3.1 Running tests

```bash
# Backend
cd backend
php artisan test                       # or: composer test / vendor/bin/pest
vendor/bin/pest tests/Feature/UploadDocumentTest.php
php artisan test --compact --filter=name
vendor/bin/pint --dirty                # format after edits

# Frontend
cd frontend
npm run type-check
npm run build

# Inference
cd inference
uv run pytest
```

`backend/phpunit.xml` runs tests on in-memory SQLite with a **sync** queue. Tests must not depend
on a running worker or external network. Every value in `<php>` is duplicated as a `<server>`
entry and forced (`force="true"`): PHPUnit only overrides `putenv()`/`$_ENV`, while Laravel's Dotenv
repository reads `$_SERVER` first, so without both an ambient container/CI variable (e.g.
`DB_CONNECTION=pgsql` from `docker compose`) would silently redirect the suite at the dev database.
A fixed, non-secret `APP_KEY` keeps the suite runnable in containers where no `.env` file exists.

---

## 4. Test data and fixtures

- Use model factories (`UserFactory`, `ResearchedDocumentFactory`, `FileFactory`) and
  `RefreshDatabase` (or the existing `DomainSchemaTest` pattern) for isolation.
- `Storage::fake()` for uploads; assert stored paths and cleanup on failure.
- `Queue::fake()` / `Bus::fake()` to assert job dispatch without executing the pipeline.
- `Http::fake()` for Crossref; return recorded JSON fixtures (DOI hit, bibliographic search,
  empty result, mismatch).
- Inference: a fake in-process server or `Http::fake()` returning `/v1/extract` and
  `/v1/embeddings` payloads.
- Ground truth: a small labelled dataset where each reference/citation is annotated as
  correct/incorrect and, for the suggestion case, with the true DOI.

---

## 5. Test matrix

### 5.1 Authentication (`T-AUTH`)

| ID | Case | Expected |
|---|---|---|
| T-AUTH-01 | Register valid payload | `201`, user + token + `Bearer` |
| T-AUTH-02 | Register duplicate email | `422 VALIDATION_ERROR` |
| T-AUTH-03 | Register password mismatch / too short | `422` |
| T-AUTH-04 | Login valid credentials | `200`, token issued |
| T-AUTH-05 | Login wrong password / unknown email | `422` (indistinguishable) |
| T-AUTH-06 | Logout revokes current token | `200`; token rejected afterwards (`401`) |
| T-AUTH-07 | `GET /auth/me` with/without token | `200` / `401` |
| T-AUTH-08 | Protected route without token | `401 UNAUTHENTICATED` |
| T-AUTH-09 | Login/register throttling | `429 RATE_LIMITED` after 5/min |

### 5.2 Upload and document lifecycle (`T-DOC`)

| ID | Case | Expected |
|---|---|---|
| T-DOC-01 | Upload PDF ≤ 20 MB | `202`, `pending`/`queued`, file stored |
| T-DOC-02 | Custom `name` used | `name` = provided value |
| T-DOC-03 | Non-PDF | `415 UNSUPPORTED_MEDIA_TYPE` |
| T-DOC-04 | > 20 MB | `413 PAYLOAD_TOO_LARGE` |
| T-DOC-05 | Missing file | `422 VALIDATION_ERROR` |
| T-DOC-06 | Over-long name | `422` |
| T-DOC-07 | Unauthenticated upload | `401` |
| T-DOC-08 | Storage/DB failure | `500 SERVER_ERROR`, no orphan file/row |
| T-DOC-09 | `AnalyzeDocumentJob` dispatched on upload | asserted via `Bus::fake()` |
| T-DOC-10 | List history: filters/sort/pagination | correct `data`+`meta`, default `-created_at` |
| T-DOC-11 | Detail shape (completed includes `summary`) | matches spec |
| T-DOC-12 | Status polling payload | `status`/`progress`/`current_step`/`error` |
| T-DOC-13 | Retry from `failed` | `202`, reset to `pending`/`queued` |
| T-DOC-14 | Retry from `pending`/`processing`/`completed` | `409 CONFLICT` |
| T-DOC-15 | Delete one document | `204`, cascades |
| T-DOC-16 | Purge history | `204`, all owned docs gone |
| T-DOC-17 | Upload rate limit (10/min/user) | `429` |

### 5.3 Ownership isolation (`T-OWN`) — release blocker

For **every** document-owned endpoint, a second user requesting the first user's resource must
receive `404 NOT_FOUND` (never `403`).

| ID | Case | Expected |
|---|---|---|
| T-OWN-01 | `GET /documents/{other}` | `404` |
| T-OWN-02 | `GET /documents/{other}/status` | `404` |
| T-OWN-03 | `POST /documents/{other}/retry` | `404` |
| T-OWN-04 | `DELETE /documents/{other}` | `404` |
| T-OWN-05 | References/citations/findings of another document | `404` |
| T-OWN-06 | `PATCH /references/{other}/finding` | `404` |
| T-OWN-07 | `PATCH /citations/{other}` | `404` |
| T-OWN-08 | Reports of another document; `GET/DELETE /reports/{other}` | `404` |
| T-OWN-09 | Response body does not confirm existence | no distinguishing detail |

### 5.4 References and findings (`T-REF`)

| ID | Case | Expected |
|---|---|---|
| T-REF-01 | List references with `status`/`has_doi` filters | filtered, paginated |
| T-REF-02 | Reference detail includes finding + candidates + locations + citations | matches spec |
| T-REF-03 | `PATCH` finding sets `is_manual`/`reviewed_by`/`reviewed_at` | `200`, audited |
| T-REF-04 | `PATCH` with invalid `status` | `422` |
| T-REF-05 | `PATCH` with candidate from another finding | `422` |
| T-REF-06 | Finding status → citation derived status propagation | all paired citations update |
| T-REF-07 | DOI resolves to different publication | `invalid` with reason |
| T-REF-08 | Valid reference without DOI | top candidate carries suggested DOI |
| T-REF-10 | Reference indexed only in Garuda (no Crossref candidate) | fallback finds it; candidate `source=garuda`, DOI may be `null` |
| T-REF-11 | Garuda outage on the first fallback lookup | document `failed` with the safe Garuda message; later failures degrade to `pending` |
| T-REF-12 | Garuda page reports `Found 0 documents` | treated as a miss (`not_found`), never as an outage |
| T-REF-13 | Reference not in Crossref/Garuda, found in Semantic Scholar | candidate `source=semantic_scholar`, document `completed`, verdict `valid`/`suspicious` per score |
| T-REF-14 | Reference only in OpenAlex | candidate `source=openalex`, document `completed` |
| T-REF-15 | An earlier source satisfies the stop policy | later sources receive zero HTTP requests |
| T-REF-16 | Degradable source outage, no other candidate | reference `pending` (never `not_found`), document `completed` |
| T-REF-17 | Degradable source outage, a later source has a candidate | normal verdict from the later source, document `completed` |
| T-REF-18 | `SEMANTIC_SCHOLAR_ENABLED=false` / `OPENALEX_ENABLED=false` | exact Phase 08 Crossref→Garuda behavior, zero requests to disabled sources, DOI chain reduces to Crossref |
| T-REF-19 | DOI absent from Crossref but resolves in Semantic Scholar/OpenAlex with matching metadata | DOI is `Resolved`, verdict `valid`, reason names the resolver, document `completed` |
| T-REF-20 | DOI absent from Crossref, fallback DOI resolvers unavailable, none confirms | `DoiLookup::Unknown` → `pending`, never `invalid`, document `completed` |
| T-REF-21 | DOI absent from Crossref, all enabled DOI resolvers answer `404` | `DoiLookup::NotFound` → `invalid` with the generic DOI reason |
| T-REF-22 | `METADATA_FAILURE_POLICY_*` changes a source from `fatal` to `degrade` | behavior changes without code change; an invalid value fails loudly at the first run |
| T-REF-23 | No Semantic Scholar/OpenAlex keys configured | both sources disabled; pipeline behaves exactly like Phase 08; no 429s, no false `invalid` |
| T-REF-24 | Candidate merge: Garuda hit without DOI + same normalized title with DOI later | one candidate, DOI promoted, rank-1 provenance from the DOI-bearing source |
| T-REF-25 | Candidate cap (`ANALYSIS_METADATA_MAX_CANDIDATES`) | persisted ranks are contiguous `1..N`, cap respected, `0` = unlimited |

### 5.5 Citations and derivation (`T-CIT`)

| ID | Case | Expected |
|---|---|---|
| T-CIT-01 | List with `status`/`reference_id` filters | filtered correctly |
| T-CIT-02 | Citation detail includes locations | matches spec |
| T-CIT-03 | Pair unpaired citation with same-document reference | `200`, derived `valid`/`unreliable` |
| T-CIT-04 | Pair with reference from a **different** document | `422` |
| T-CIT-05 | Unpair citation | derived `hallucination` |
| T-CIT-06 | Derived status: paired + finding `valid`/`suspicious` | `valid` |
| T-CIT-07 | Derived status: paired + finding `invalid`/`not_found` | `unreliable` |
| T-CIT-08 | Derived status: paired + finding `pending` | `pending` |
| T-CIT-09 | Derived status: unpaired | `hallucination` |
| T-CIT-10 | Ambiguous APA match (winner margin below threshold) | `unresolved`, candidates persisted, severity `medium` |
| T-CIT-11 | No plausible candidate | `hallucination` (high), no candidates |
| T-CIT-12 | Valid GROBID `reference_index` hint | paired with `resolution_method=extraction_hint`, hint persisted |
| T-CIT-13 | Hint contradicts the parsed marker | parser result wins; hint retained as candidate |
| T-CIT-14 | Hint index out of range | ignored; parser result used |
| T-CIT-15 | Initials disambiguation (`Koten, D.` vs `Koten, A.`) | correct reference chosen |
| T-CIT-16 | Soft year (gap within `year_window`) | paired/unresolved per score, never hard-rejected |
| T-CIT-17 | Multi-marker `(A, 2020; B, 2021)` | primary committed, second entry a candidate |
| T-CIT-18 | IEEE `[3-5]` | primary = ordinal 3, 4/5 candidates |
| T-CIT-19 | Null offsets | IEEE order follows payload order (ordered UUIDs) |
| T-CIT-20 | Evidence consolidation (`(Hartono, 2023)` + `(Hartini)`) | both paired |
| T-CIT-21 | Manual pair/unpair provenance | `resolution_method=manual`, state `paired`/`unmatched` |
| T-CIT-22 | All five derived statuses agree (PHP/SQL/summary) | exact agreement |

### 5.6 Findings feed (`T-FIND`)

| ID | Case | Expected |
|---|---|---|
| T-FIND-01 | Feed includes `reference_*`, `citation_*` types | correct types/ids |
| T-FIND-02 | Severity mapping | `not_found`/`invalid`/`hallucination` → high; `suspicious` → medium; `pending` → info |
| T-FIND-03 | `type`/`severity` filters | 422 on invalid, filtered on valid |
| T-FIND-04 | Locations present for highlight rendering | page + bbox fields |
| T-FIND-05 | `citation_unresolved` items | `medium` severity, canonical message, `reference_id` null |

### 5.7 Reports (`T-REP`)

| ID | Case | Expected |
|---|---|---|
| T-REP-01 | Generate for `completed` document | `202 pending`, job dispatched |
| T-REP-02 | Generate for non-completed document | `409 CONFLICT` |
| T-REP-03 | List / detail / delete | matches spec, `204` on delete |
| T-REP-04 | Failed generation records `error` | status `failed` + `error` |
| T-REP-05 | Report file removed on delete | no orphan in storage |
| T-REP-06 | Job success | `completed`, `generated_at`, valid `download_url` |
| F-REP-01 | Document delete cascades report files | storage + rows cleaned |
| F-REP-02 | Gotenberg unavailable/timeout | `failed` + safe `error`; `POST` can regenerate |
| F-REP-03 | Job idempotency | terminal report not re-rendered |
| F-REP-04 | Report deleted mid-job | orphan file cleaned up |
| F-REP-05 | HTML escaping | extracted text escaped in the report HTML |
| F-REP-06 | URL/build shapes | `download_url` null→string; ordering/truncation |
| F-REP-07 | Multi-disk file lifecycle | document on `local` + report on `reports.disk` cleaned per row |

### 5.8 Scoring and matching (`T-SCORE`) — unit

| ID | Case | Expected |
|---|---|---|
| T-SCORE-01 | Levenshtein normalisation | known pairs → expected similarity |
| T-SCORE-02 | Jaro-Winkler author match | "Koten" vs "Koton" high |
| T-SCORE-03 | SBERT unavailable | falls back to string signals (`503`-safe) |
| T-SCORE-04 | Combined score ordering | higher-confidence candidate ranks first |
| T-SCORE-05 | Threshold boundary (≥ 0.85 valid) | status transitions correct |
| T-SCORE-06 | Local-journal low score | `suspicious`, not `not_found` |
| T-SCORE-07 | Candidate ranks unique per finding | DB constraint enforced |

### 5.9 Pipeline and queue (`T-PIPE`)

| ID | Case | Expected |
|---|---|---|
| T-PIPE-01 | Job walks all steps and sets `completed` | `analysis_progress=100`, step `completed` |
| T-PIPE-02 | GROBID failure | `failed` + `analysis_error`, `503` semantics |
| T-PIPE-03 | CrossRef failure/partial | recorded per reference, pipeline continues |
| T-PIPE-04 | Progress monotonic 0→100 | assert step/timing |
| T-PIPE-05 | Upload does not run pipeline synchronously | response timing / `Bus::fake()` |

### 5.10 Internal inference contract (`T-INF`)

| ID | Case | Expected |
|---|---|---|
| T-INF-01 | `GET /health` | `{status, grobid, sbert}`; `degraded` + `down` for the failing capability |
| T-INF-02 | `POST /v1/extract` valid PDF | header + references + citations + locations; the captured real response validates against the models |
| T-INF-03 | `POST /v1/extract` non-PDF extension/content type | `415 UNSUPPORTED_MEDIA_TYPE` |
| T-INF-04 | `POST /v1/extract` GROBID down (connection/5xx) | `503 EXTRACTION_FAILED` |
| T-INF-05 | `POST /v1/embeddings` batch | dimensions + count match, order preserved, normalised + batched model call |
| T-INF-06 | `POST /v1/embeddings` empty/blank/missing `texts`, unknown `model`, over the batch cap | `422 VALIDATION_ERROR` |
| T-INF-07 | `POST /v1/embeddings` model load/encode failure (then recovery) | `503 INFERENCE_FAILED`, no internals leaked |
| T-INF-08 | `POST /v1/extract` over the size cap | `413 PAYLOAD_TOO_LARGE` |
| T-INF-09 | `POST /v1/extract` `.pdf` without `%PDF-` bytes or unusable TEI | `422 EXTRACTION_FAILED` |
| T-INF-10 | Error envelope on framework/runtime errors | `404 NOT_FOUND`, `500 SERVER_ERROR`; no internals leaked |
| T-INF-11 | Layout extraction on the Sinfor and JII regression PDFs | bibliography entries remain separate; missed parenthetical/narrative citations are recovered with precise locations; GROBID overlaps are merged |

### 5.11 Schema (`T-SCHEMA`)

| ID | Case | Expected |
|---|---|---|
| T-SCHEMA-01 | All canonical tables exist | migration creates them |
| T-SCHEMA-02 | UUID v4 primary keys | generated for new rows |
| T-SCHEMA-03 | Hard-delete cascade | dependents removed |
| T-SCHEMA-04 | Deleting a reference unpairs its citations | `researched_document_reference_id` null |

### 5.12 Frontend (`T-FE`)

| ID | Case | Expected |
|---|---|---|
| T-FE-01 | `npm run type-check` | passes |
| T-FE-02 | `npm run build` | passes |
| T-FE-03 | API types match canonical enums/UUIDs | review after each contract change |

---

## 6. Evaluation harness (research metrics)

Separate from correctness tests, the proposal requires measuring detection quality on a labelled
dataset.

- Build a ground-truth set of references and citations labelled valid/invalid (and true DOI for
  the suggestion case).
- Run the detection pipeline and compare predictions to labels.
- Compute, per case and overall:

```text
Precision = TP / (TP + FP)
Recall    = TP / (TP + FN)
F1        = 2 * (Precision * Recall) / (Precision + Recall)
```

- Report the confusion matrix (TP/FN/FP/TN) for case 1 and case 3; report Precision/Recall of the
  suggested DOI for case 2.
- Use the results to tune thresholds/weights (see `docs/ARCHITECTURE.md` §7.1). Record the
  threshold configuration used for each reported run.

---

## 7. Non-functional verification

| Area | Check |
|---|---|
| Envelopes | Every success/collection/error response matches `API_SPEC.md` §2.4/§2.5 |
| Formats | UUID v4 ids; ISO 8601 UTC timestamps; confidence 4 decimals; `lower_snake_case` enums |
| Pagination | default 15, max 100; invalid filters → `422` |
| Rate limits | all four scopes enforced; `429` envelope |
| Async | upload returns immediately; progress observable; no sync processing |
| Portability | migrations run on SQLite (dev/test) without engine-specific SQL |
| Security | `docs/SECURITY.md` checklist passes |

### 7.1 Performance smoke (targets, not hard gates)

- Upload endpoint responds `202` without waiting for analysis.
- Status polling is cheap and stable at 120/min/user.
- Embedding requests are batched (e.g. 32 texts) to bound latency/memory.
- Fallback metadata work is bounded per document (`ANALYSIS_METADATA_MAX_FALLBACK_REQUESTS` /
  `_SECONDS`) well below `ANALYSIS_TIMEOUT`; throttled sources never sleep past
  `max_retry_after_seconds`.

---

## 8. Current coverage and gaps

**Exists today** (`backend/tests`, Pest): authentication and throttling, upload validation,
document lifecycle (list/detail/status/retry/delete/purge), ownership isolation for every
endpoint, the analysis step machine and failure handling, extraction persistence, Crossref
verification/scoring (including the three product cases), citation resolution/derivation, manual
review, the findings feed, report generation, the Garuda fallback, and — from Phase 09 — the
Semantic Scholar/OpenAlex clients, DOI/search chains, policy/budget/circuit-breaker helpers,
cross-source merge/promotion, candidate cap and the multi-source end-to-end suites. `Tests\TestCase`
sets `Http::preventStrayRequests()`; `phpunit.xml` disables Garuda, Semantic Scholar and OpenAlex
by default, so any test that wants a source enables it explicitly and installs a fake.

**Remaining gaps** (highest priority first):

1. A labelled evaluation corpus for precision/recall (§6); the metadata-source coverage and
   DOI-resolution reports are future work (§10 of the Phase 09 plan).
2. Live smoke checks for Semantic Scholar/OpenAlex with real keys (documented, intentionally not
   part of the hermetic suite).
3. Frontend behaviour: no test runner exists; `npm run type-check` / `npm run build` are the only
   automated checks (`AGENTS.md` §16).
4. Backend pagination/filter matrices for the largest collections are covered but could be
   property-tested.

## 9. Exit criteria

A change is ready when:

1. All tests relevant to the touched area pass (`php artisan test`).
2. `vendor/bin/pint --dirty` reports no changes.
3. `npm run type-check` and `npm run build` pass for frontend changes.
4. New endpoints have ownership-isolation tests returning `404` for foreign resources.
5. New/changed behaviour has at least one test covering the invariant, not just the happy path.
6. No secrets are introduced; `.env` remains untouched.
7. Any spec discrepancy encountered is reported, not silently "fixed".
