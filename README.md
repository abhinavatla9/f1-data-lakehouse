# 🏁 Project Parc Fermé: F1 Data Lakehouse on Azure Databricks

> An end-to-end medallion lakehouse that ingests the full 2024 Formula 1 season from the OpenF1 API, models it into analytics-ready data products for race strategy, and publishes them to a custom web UI. It's built to be idempotent, config-driven and rebuildable on any Azure account.

![Status](https://img.shields.io/badge/v1%20data%20platform-complete-brightgreen)
![UI](https://img.shields.io/badge/UI-in%20progress-yellow)
![Platform](https://img.shields.io/badge/platform-Azure%20Databricks-red)
![Language](https://img.shields.io/badge/language-PySpark-orange)
![Storage](https://img.shields.io/badge/storage-Delta%20Lake-blue)
![Governance](https://img.shields.io/badge/governance-Unity%20Catalog-green)

---

## Contents
1. [Business Context](#1-business-context)
2. [Results at a Glance](#2-results-at-a-glance)
3. [Architecture](#3-architecture)
4. [Layer Design](#4-layer-design)
5. [Gold Data Products](#5-gold-data-products)
6. [Engineering Highlights](#6-engineering-highlights)
7. [Validation](#7-validation)
8. [Known Limitations](#8-known-limitations)
9. [Repository Structure](#9-repository-structure)
10. [Running It](#10-running-it)
11. [Roadmap](#11-roadmap)

---

## 1. Business Context

**Sector Three Analytics** (a fictional company) provides race strategy insights. Analysts were answering the same questions by hand in spreadsheets:

- *How did each driver's race actually go: pace, places gained, pit stops?*
- *Which tyre compound held up best, and how fast did it wear?*

**Goal:** replace the manual work with an automated pipeline whose numbers can be traced back to the source and checked.

**Guiding principle:** *trust is the product.* Every gold metric has a written definition and is validated against hand-computed reference values.

---

## 2. Results at a Glance

| Metric | Value |
|---|---|
| Season covered | **2024**, all **24 races** |
| Source endpoints ingested | **11** (including high-frequency telemetry: car_data, location) |
| Silver tables | **11**, typed, deduplicated, keyed |
| Gold data products | **2** (driver race summary, tyre stint performance) |
| Full load, API → gold → export | **~1h54m** |
| Of which, transformation (bronze → export) | **~11 min** |
| Duplicate natural keys after re-runs | **0** |
| Reference-session checks (China 2024) | **All passing** |

![Job run](docs/images/job_run.png)

---

## 3. Architecture

```mermaid
flowchart LR
    A[OpenF1 API] -->|Python ingestion<br/>backoff + incremental snapshot| B[(Landing<br/>raw JSON volume)]
    B -->|Auto Loader| C[(Bronze<br/>11 Delta tables)]
    C -->|Structured Streaming<br/>foreachBatch MERGE| D[(Silver<br/>11 typed, deduped tables)]
    D -->|Batch overwrite| E[(Gold<br/>2 data products)]
    E -->|Export task| F[JSON snapshot<br/>in Git]
    F --> G[Custom web UI]
```

| Component | Technology |
|---|---|
| Compute | Azure Databricks |
| Storage | ADLS Gen2 + Delta Lake |
| Governance | Unity Catalog (catalog, schemas, volumes) |
| Ingestion | Python (requests), run as a Databricks Job task |
| Processing | PySpark: Auto Loader, Structured Streaming, Delta MERGE |
| Orchestration | Databricks Jobs, Git-sourced from `main` |
| Serving | Static JSON snapshot → custom HTML/CSS/JS UI |

![Job DAG](docs/images/job_dag.png)

---

## 4. Layer Design

| Layer | Location | Contract |
|---|---|---|
| **Landing** | `landing.raw` volume | Raw API responses as JSON files, never modified |
| **Bronze** | `bronze` schema | One Delta table per endpoint. Auto Loader, all columns as strings, rescued-data column, ingestion metadata (`_source_file_path`, `_modification_time`, `_ingestion_time`) |
| **Silver** | `silver` schema | Strictly cast types, deduplicated on a **natural key** per table, null-key guard, idempotent MERGE |
| **Gold** | `gold` schema | Denormalised, analytics-ready tables. Reads silver only. Full overwrite per run. |
| **Ops** | `ops.checkpoints` volume | Ingestion snapshot + per-endpoint streaming checkpoints |
| **Export** | `gold.exports` volume → `ui/data/` | Published JSON snapshot for the UI |

**Silver natural keys** (from `config/silver-tables.json`):

| Table | Natural key |
|---|---|
| laps, pit | session_key, driver_number, lap_number |
| stints | session_key, driver_number, stint_number |
| position, intervals, car_data, location | session_key, driver_number, date |
| drivers | session_key, driver_number |
| weather | session_key, date |
| race_control | session_key, date, message |
| sessions | session_key |

![Catalog](docs/images/catalog_tree.png)

---

## 5. Gold Data Products

### `gold.driver_race_summary`: one row per driver per race

| Metric | Definition |
|---|---|
| laps_completed | Highest lap number recorded |
| best_lap | Fastest lap duration (s) |
| clean_laps | Laps excluding lap 1 and pit-out laps |
| avg_pace | Average lap time over clean laps (s) |
| start_position / finish_position | First / last recorded position by time |
| positions_gained | start − finish (negative = places lost) |
| pit_stops | Number of pit entries (0 if none) |

Plus race and driver context: date, country, circuit, driver name, acronym, team, team colour.

### `gold.tyre_stint_performance`: one row per driver per stint

| Metric | Definition |
|---|---|
| compound, tyre_age_at_start | From stints |
| lap_start, lap_end, stint_laps | Stint window |
| clean_laps | **Representative** laps in the stint |
| avg_stint_pace | Average representative lap time (s) |
| deg_per_lap | Linear regression slope of lap time vs lap number (s/lap) |

**Representative lap** = not lap 1 **and** not a pit-out lap **and** lap time ≤ **107%** of the driver's best lap in that race (removes in-laps, safety car laps and incidents).

![Tyre stints](docs/images/gold_tyre_stints.png)

---

## 6. Engineering Highlights

| Area | What was done |
|---|---|
| **Idempotency** | Silver uses Delta MERGE on natural keys. Re-runs produce 0 duplicates (verified with count > 1 checks). Gold uses atomic overwrite. |
| **Incremental processing** | Ingestion keeps a snapshot of fetched sessions; Auto Loader and streaming checkpoints process only new data |
| **Config-driven** | Endpoints, natural keys, casts and exports live in JSON config. A new silver table = a config entry, not new code. |
| **Generic streaming merge** | One function factory (closure) builds the foreachBatch handler for every silver table |
| **Data correctness guards** | Window-based dedup (latest ingestion wins), strict ANSI casting, a null natural key fails the batch (`NULL = NULL` never matches in MERGE) |
| **Error handling** | Collect-then-fail: every table is attempted, failures are reported together, the Job fails visibly |
| **Resilience** | API retries with exponential backoff on 429/5xx |
| **Correct joins** | Aggregate before joining (avoids fan-out); range join of laps into stint windows; left joins from the grain's base table |
| **Portability** | Git-sourced Job on `main`, relative paths only, no user or workspace paths. Ingestion resolves the repo root from its own location. |
| **Serving** | Gold is exported to a deterministic, sorted JSON snapshot with a manifest of row counts. The UI needs no running compute and no credentials. |

---

## 7. Validation

Reference values were computed independently from the OpenF1 API for **session 9673 (China 2024)** and compared with the pipeline output:

| Check | Expected | Result |
|---|---|---|
| silver.laps rows | 1,033 | ✅ |
| silver.stints rows | 60 | ✅ |
| silver.pit rows | 40 | ✅ |
| Duplicate natural keys (all silver tables) | 0 | ✅ |
| gold.driver_race_summary rows | 20 | ✅ |
| VER stint 1: clean laps / pace / deg | 11 / 100.978 / 0.115 | ✅ |
| HAM stint 3: clean laps / pace / deg | 25 / 101.276 / 0.033 | ✅ |
| Distinct races in gold | 24 | ✅ |
| Export manifest counts = gold counts | Equal | ✅ |

A real bug caught by these checks: the representative-lap filter was missing the lap 1 rule. It only showed up for the **pole sitter**, whose clean opening lap passed the 107% test. Details are in the [runbook](docs/runbook.md#9-troubleshooting-past-incidents).

---

## 8. Known Limitations

| Limitation | Impact |
|---|---|
| avg_pace (driver summary) includes safety car laps | Drivers with more SC laps look slower |
| deg_per_lap is not fuel-corrected | Fuel burn makes cars faster each lap, so true tyre wear is **understated** |
| Stints with fewer than 2 representative laps | deg_per_lap is null |
| OpenF1 `stop_duration` is null for 2024 | Pit analysis must use `pit_duration` (pit lane time) |
| 2024 season only | Other seasons need only a config change plus a run |
| Job built in the UI (exported to YAML), notebooks without unit tests or CI | See roadmap |

---

## 9. Repository Structure

```
config/                  # adb-config-f1.json, openf1.json, silver-tables.json
src/
  setup/                 # Unity Catalog setup (schemas, volumes)
  ingestion/             # fetch_openf1.py
  bronze/                # Auto Loader for all endpoints
  silver/                # Generic streaming MERGE
  gold/                  # One notebook per data product
  export/                # Gold → JSON snapshot
resources/               # Job definition (YAML)
ui/
  data/                  # Published JSON snapshot (sessions, summary, stints, manifest)
docs/
  runbook.md             # Build, run, verify, troubleshoot
  images/                # Screenshots
```

---

## 10. Running It

Everything needed to rebuild the platform from zero on a new Azure account (resources, Unity Catalog, Job, expected run times, acceptance checks, reprocessing and troubleshooting) is in the **[runbook](docs/runbook.md)**.

In short: create the Azure resources → run the setup notebook → link GitHub → create the Job from `resources/` → run → check the 9673 values.

---

## 11. Roadmap

### v1: finishing
- [ ] Custom interactive UI (race picker, results, tyre stints) on `ui/data/`
- [ ] Deploy UI to Azure Static Web Apps
- [ ] Rebuild on a fresh Azure account from the runbook only, and re-validate
- [ ] Architecture Decision Records (serving layer, silver design, checkpoint layout)
- [ ] Tag `v1.0`

### v1.1: hardening
- [ ] `gold.pit_stop_performance`
- [ ] Databricks Asset Bundle (`databricks.yml`) replacing the UI-built Job
- [ ] Setup SQL parameterised (storage account, catalog)
- [ ] Unit tests for transformations + CI on pull requests
- [ ] Fuel-corrected degradation; safety-car-aware pace

### v2: live race companion (Kafka streaming)
| Phase | When | What |
|---|---|---|
| 0 | Dec 2026 | Kafka fundamentals locally (topics, partitions, offsets, consumer groups) |
| 1 | Dec–Jan | Replay producer: stream a 2024 race into Kafka at real or accelerated speed |
| 2 | Jan 2027 | Azure Event Hubs (Kafka API) → Databricks Structured Streaming with event time and watermarks |
| 3 | Feb 2027 | Live UI: track map from location data, live order and gaps, tyre age compared with historical gold |
| 4 | Feb–Mar 2027 | Live at pre-season testing, then the Bahrain GP, using the OpenF1 live feed |

---

## 📜 Data & Licensing
Data comes from [OpenF1](https://openf1.org). This is an independent portfolio project and is not affiliated with Formula 1, the FIA or any team. "Sector Three Analytics" is a fictional company used for project framing.
