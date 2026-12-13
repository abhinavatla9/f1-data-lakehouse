# Runbook: Project Parc Fermé (F1 Lakehouse)

Operational guide to build, run, verify and troubleshoot the pipeline on any Azure account.

---

## 1. Environment (current build)

| Item | Value |
|---|---|
| Azure region | Any region where Azure Databricks is available. **All resources must be in the same region.** (Current build: `Central India`) |
| Resource group | `lakehouse-f1-pf-rg` |
| Storage account (ADLS Gen2) | `storagef1pfdev` |
| Access connector | `f1-storage-db-connector` |
| Databricks workspace | `lakehouse_f1` (Premium tier) |
| Databricks Runtime | `18.0 LTS` |
| Cluster / node type | `Standard_D4ds_v5`, `1` worker, auto-terminate `20` min |
| Catalog | `f1_lakehouse_dev` |
| Git repo / branch | `https://github.com/abhinavatla9/f1-data-lakehouse` / `main` |

---

## 2. Prerequisites

- An Azure subscription with a **budget alert** configured
- Access to the GitHub repo
- A GitHub personal access token, to link Databricks to the repo

---

## 3. Build from zero

### 3.1 Azure resources (portal)
1. Create the resource group in any Azure Databricks–supported region. Use this **same region** for the storage account, access connector and workspace.
2. Create a storage account with **hierarchical namespace enabled** (ADLS Gen2), plus a container.
3. Create an **Access Connector for Azure Databricks** (managed identity).
4. On the storage account, grant the access connector the **Storage Blob Data Contributor** role.
5. Create a Databricks workspace (**Premium** tier, same region).

> **Why one region:** cross-region reads and writes are slower and incur data transfer charges, and the Unity Catalog metastore is per region.

### 3.2 Databricks setup
1. **User settings → Linked accounts → GitHub**: add the token.
2. Create a Git folder from the repo (branch `main`).
3. In Catalog, create a **storage credential** using the access connector's resource ID.
4. Create an **external location** pointing to `abfss://<container>@<storage-account>.dfs.core.windows.net/`.
5. Run `src/setup/00_unity_catalog_setup`. It creates:

| Schema | Volumes |
|---|---|
| landing | raw |
| bronze | — |
| silver | — |
| gold | exports |
| ops | checkpoints |

### 3.3 Job
Create the Job from `resources/f1_pipeline_job.yml`, or by hand:

| # | Task | Type | Source path | Parameters | Depends on |
|---|---|---|---|---|---|
| 1 | ingest | Python script | `src/ingestion/fetch_openf1.py` | `["adb-config-f1.json"]` | — |
| 2 | bronze | Notebook | `src/bronze/01_bronze_autoloader` | Config widget (relative `../../config/...`) | ingest |
| 3 | silver | Notebook | `src/silver/01_silver_merge` | Config widgets (relative `../../config/...`) | bronze |
| 4a | gold_driver_summary | Notebook | `src/gold/01_driver_race_summary` | — | silver |
| 4b | gold_tyre_stints | Notebook | `src/gold/02_tyre_stint_performance` | — | silver |
| 5 | export | Notebook | `src/export/01_export_gold_json` | Config widgets (relative `../../config/...`) | 4a, 4b |

- Source: **Git, branch `main`**. The Job only runs merged code.
- Task source paths are relative to the **repo root**.
- Files opened **inside notebooks** resolve from the notebook's own folder, so all notebooks use `../../config/<file>`.
- Ingestion finds the repo root from its own script path (`__file__` locally, `sys.argv[0]` on Databricks), so its only parameter is the config file name.

---

## 4. Configuration

| File | Purpose |
|---|---|
| `config/adb-config-f1.json` | Season, `max_sessions` (24), endpoints, landing path, checkpoint path, `export_path`, export list |
| `config/openf1.json` | Local (laptop) ingestion config |
| `config/silver-tables.json` | Per table: `natural_key` and `casts` |

**Checkpoint layout** (`/Volumes/f1_lakehouse_dev/ops/checkpoints/`):

| Path | Used by |
|---|---|
| `ingestion/snapshot.json` | Ingestion: sessions already fetched |
| `bronze/{endpoint}` | Auto Loader checkpoint + schema location (one per endpoint) |
| `silver/{endpoint}` | Silver streaming checkpoint (one per endpoint) |

---

## 5. Run

Start the Job (Run now). Measured durations for the full 2024 season (24 races):

| Task | Duration |
|---|---|
| Ingestion | ~1h43m (mostly waiting on the API, with rate-limit backoff) |
| Bronze | ~5 min |
| Silver | ~5 min |
| Gold: driver_race_summary | ~30 s |
| Gold: tyre_stint_performance | ~30 s (runs in parallel with driver_race_summary) |
| Export | ~12 s |
| **Total (full load)** | **~1h54m** |

About 91% of a full load is API ingestion. The transformation layers (bronze → export) take about **11 minutes**.

Reruns are **incremental**: ingestion skips sessions already fetched, and bronze/silver process only new files or rows.

---

## 6. Verify (acceptance checks)

Reference session **9673 (China 2024)**:

| Check | Expected |
|---|---|
| silver.laps rows for 9673 | 1,033 |
| silver.stints rows for 9673 | 60 |
| silver.pit rows for 9673 | 40 |
| Duplicate natural keys, every silver table | 0 |
| gold.driver_race_summary, 9673 | 20 rows, country_name = China |
| gold.tyre_stint_performance, 9673 | 60 rows |
| VER stint 1 (MEDIUM, laps 1–13) | clean_laps 11, avg_stint_pace 100.978, deg_per_lap 0.115 |
| HAM stint 3 (HARD, laps 22–56) | clean_laps 25, avg_stint_pace 101.276, deg_per_lap 0.033 |
| Distinct sessions in gold | 24 |
| `manifest.json` counts | Match the gold table counts; sessions = 24 |

---

## 7. Publish UI data

1. The export task writes 4 files to `/Volumes/f1_lakehouse_dev/gold/exports/`:
   `sessions.json`, `driver_race_summary.json`, `tyre_stint_performance.json`, `manifest.json`
2. Download them (Catalog Explorer → volume → Download).
3. Copy them to `ui/data/` in the repo → branch → PR → merge.
   (`.gitignore` has an explicit `!ui/data/` exception.)

---

## 8. Reprocessing

| Goal | Action |
|---|---|
| Re-fetch everything from the API | Delete `ops/checkpoints/ingestion/snapshot.json` |
| Reload one bronze endpoint | Delete `ops/checkpoints/bronze/{endpoint}` and drop/truncate that bronze table |
| Rebuild one silver table | Delete `ops/checkpoints/silver/{endpoint}` and drop the silver table (MERGE is idempotent) |
| Rebuild gold | Rerun the gold tasks (full overwrite every run) |

⚠️ Changing a checkpoint path = a full reprocess of that stream.

---

## 9. Troubleshooting (past incidents)

| Symptom | Cause | Fix |
|---|---|---|
| `InputWidgetNotDefined` in a Job run | The widget isn't passed as a task parameter, or the code isn't merged to `main` | Add the task parameter; merge first |
| `FileNotFoundError` for config | Relative path resolved from the notebook's folder | Use `../../config/<file>` |
| `__file__ is not defined` (ingestion) | Python script tasks on Databricks don't define `__file__` | Fall back to `sys.argv[0]` |
| Ingestion raises "config root not provided" | Old argument check expected 2 parameters | Single parameter (config file name); 2-branch argument check |
| `DELTA_MERGE_INTO_EMPTY_SCHEMA_TARGET` | Silver table created with no columns | Create the table from the cast DataFrame's schema |
| Mixed-up schemas in bronze | Endpoints shared one schemaLocation | One schema/checkpoint folder per endpoint |
| `KeyError` in the silver loop | Config entry missing `natural_key`/`casts` | Print the endpoint name; fix `silver-tables.json` |
| Null key error in silver | Rows with a null natural key (`null = null` isn't true in MERGE) | Investigate the source; don't drop rows silently |
| Gold schema mismatch on overwrite | Columns added or removed | Write with `overwriteSchema = true` |
| Wrong clean_laps / pace for a pole sitter | Lap 1 missing from the representative-lap filter | Representative = lap > 1 AND not pit-out AND ≤ 107% of best lap |
| Export files ignored by Git | `.gitignore` rule matched `ui/data` | Add `!ui/data/` after the matching rule |
| Git auth error on a Job run | GitHub credential not linked in this workspace | User settings → Linked accounts |
| API 429 / 5xx | OpenF1 rate limiting | Built-in backoff; rerun the Job (incremental) |

---

## 10. Shutdown and cost control

- Pause the Job schedule when not in use.
- Clusters auto-terminate after `20` minutes; terminate them manually after demos.
- Keep the budget alert active.
- The data can always be rebuilt from the API. **Git is the source of truth.**

---

## 11. Known gaps (tech debt)

- Setup SQL: add widgets for storage account and catalog name
- Move remaining hardcoded `/Volumes/f1_lakehouse_dev/...` paths into config
- Replace the hand-built Job with a Databricks Asset Bundle (`databricks.yml`)
- Manifest `season` is hardcoded; read it from config
- Notebook config paths: resolve from the repo root instead of `../../`
- Widget reads: fail fast on empty values with a clear message
- Ingestion message polish (skip/404 messages, typo in discover_sessions)
- gold.pit_stop_performance (v1.1)
