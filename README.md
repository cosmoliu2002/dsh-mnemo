# @local/dsh-mnemo

Local-first, zero-dependency, bilingual (Chinese + English) Hindsight Hybrid long-term memory plugin for DeepSeek Harness (`dsh`).

## Architecture

- **Storage**: Built-in Node 24 `node:sqlite` (`WAL` + `busy_timeout=5000` + `PRAGMA data_version` multi-process coherence) at `$DSH_HOME/mnemo/hindsight.db` with human-readable Markdown mirrors under `$DSH_HOME/mnemo/mental_models/`.
- **Four Cognitive Networks**: `fact`, `preference`, `experience`, and pre-compiled `mental_model`.
- **Bi-Temporal Reconciliation**: Automatically detects updates/migrations (`reinforce` / `supersede` / `add`), keeping current queries free of stale facts while preserving full historical lineage for `memory_timeline` and historical recall.
- **Four-Way TEMPR Retrieval + Weighted RRF**:
  1. Bilingual BM25 (`FTS5 unicode61` + CJK bigrams + DevOps cross-lingual synonyms) + `FTS5 trigram`
  2. IDF-weighted subword cosine similarity
  3. 2-hop Personalized PageRank over the bi-temporal entity-relation graph
  4. Temporal intent, bi-temporal lineage expansion, and Ebbinghaus salience
- **KV-Cache Friendly Injection**: Static `dsh-mnemo:guide` system prompt section + per-session deduplicated `agent/pre-step` Mental Model and 4-way RRF recall injection with calibrated abstention.
- **Airtight Workspace Isolation**: Automatically binds to `agent.session.header.cwd`; global preferences transfer across workspaces while workspace-scoped facts never cross-leak unless `all_workspaces: true` is explicitly requested.

## Tools

`memory_retain`, `memory_recall`, `memory_timeline`, `memory_reflect`, `memory_list`, `memory_forget`, `memory_status`.

## Shared Store Option

By default data lives at `$DSH_HOME/mnemo` (`~/.dsh/mnemo`). To share the exact same `hindsight.db` with Antigravity's Mnemo plugin, add this override in your profile's `cordis.patch.yml`:

```yaml
- id: dsh-mnemo
  config:
    dataDir: ~/.gemini/antigravity/plugin_data/mnemo
```
