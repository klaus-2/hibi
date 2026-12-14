use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedTranslationEntryDto {
    pub key: String,
    pub service_id: i32,
    #[serde(default)]
    pub service_name: String,
    pub from_lang: i32,
    pub to_lang: i32,
    pub source_text: String,
    pub translation: String,
    pub detected_source_lang: i32,
    pub target_language: i32,
    #[serde(default)]
    pub data: String,
    #[serde(default)]
    pub service_link: String,
    pub created_at: i64,
    pub last_hit_at: i64,
    #[serde(default)]
    pub hit_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glossary_applied_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCacheConfigDto {
    pub enabled: bool,
    pub max_entries: u32,
    pub ttl_days: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCachePersistedStatsDto {
    #[serde(default)]
    pub total_hits: u64,
    #[serde(default)]
    pub saved_chars: u64,
    #[serde(default)]
    pub last_hit_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCacheLoadedDataDto {
    pub config: Option<TranslationCacheConfigDto>,
    pub entries: Vec<CachedTranslationEntryDto>,
    pub stats: TranslationCachePersistedStatsDto,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCacheFlushDeltaDto {
    #[serde(default)]
    pub clear_all: bool,
    #[serde(default)]
    pub clear_service_ids: Vec<i32>,
    #[serde(default)]
    pub deletes: Vec<String>,
    #[serde(default)]
    pub upserts: Vec<CachedTranslationEntryDto>,
    #[serde(default)]
    pub config: Option<TranslationCacheConfigDto>,
    #[serde(default)]
    pub stats: Option<TranslationCachePersistedStatsDto>,
}

pub struct TranslationCacheDb {
    db_path: PathBuf,
    conn: Mutex<Option<Connection>>,
}

impl TranslationCacheDb {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            db_path,
            conn: Mutex::new(None),
        }
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn open_and_init(path: &Path) -> Result<Connection, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create SQLite cache dir: {e}"))?;
        }

        let conn = Connection::open(path)
            .map_err(|e| format!("Failed to open translation cache SQLite DB: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA busy_timeout = 5000;
            PRAGMA cache_size = -16000;

            CREATE TABLE IF NOT EXISTS translation_cache_entries (
                key TEXT PRIMARY KEY NOT NULL,
                service_id INTEGER NOT NULL,
                service_name TEXT NOT NULL DEFAULT '',
                from_lang INTEGER NOT NULL,
                to_lang INTEGER NOT NULL,
                source_text TEXT NOT NULL,
                translation TEXT NOT NULL,
                detected_source_lang INTEGER NOT NULL,
                target_language INTEGER NOT NULL,
                data TEXT NOT NULL DEFAULT '',
                service_link TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                last_hit_at INTEGER NOT NULL,
                hit_count INTEGER NOT NULL DEFAULT 0,
                glossary_applied_count INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_tc_entries_last_hit
                ON translation_cache_entries (last_hit_at ASC);
            CREATE INDEX IF NOT EXISTS idx_tc_entries_service_id
                ON translation_cache_entries (service_id);
            CREATE INDEX IF NOT EXISTS idx_tc_entries_created_at
                ON translation_cache_entries (created_at);

            CREATE TABLE IF NOT EXISTS translation_cache_meta (
                id TEXT PRIMARY KEY NOT NULL,
                value_json TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize translation cache schema: {e}"))?;

        Ok(conn)
    }

    fn with_connection<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&mut Connection) -> Result<T, String>,
    {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| "Translation cache DB mutex poisoned".to_string())?;
        if guard.is_none() {
            let conn = Self::open_and_init(&self.db_path)?;
            *guard = Some(conn);
        }
        let conn = guard
            .as_mut()
            .ok_or_else(|| "Translation cache SQLite connection unavailable".to_string())?;
        f(conn)
    }

    pub fn load_all(&self) -> Result<TranslationCacheLoadedDataDto, String> {
        self.with_connection(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT
                        key,
                        service_id,
                        service_name,
                        from_lang,
                        to_lang,
                        source_text,
                        translation,
                        detected_source_lang,
                        target_language,
                        data,
                        service_link,
                        created_at,
                        last_hit_at,
                        hit_count,
                        glossary_applied_count
                     FROM translation_cache_entries
                     ORDER BY last_hit_at ASC",
                )
                .map_err(|e| format!("Failed to prepare load query: {e}"))?;

            let rows = stmt
                .query_map([], |row| {
                    let hit_count_raw: i64 = row.get(13)?;
                    let glossary_raw: Option<i64> = row.get(14)?;
                    Ok(CachedTranslationEntryDto {
                        key: row.get(0)?,
                        service_id: row.get(1)?,
                        service_name: row.get(2)?,
                        from_lang: row.get(3)?,
                        to_lang: row.get(4)?,
                        source_text: row.get(5)?,
                        translation: row.get(6)?,
                        detected_source_lang: row.get(7)?,
                        target_language: row.get(8)?,
                        data: row.get(9)?,
                        service_link: row.get(10)?,
                        created_at: row.get(11)?,
                        last_hit_at: row.get(12)?,
                        hit_count: u64::try_from(hit_count_raw).unwrap_or(0),
                        glossary_applied_count: glossary_raw
                            .and_then(|v| if v > 0 { u32::try_from(v).ok() } else { None }),
                    })
                })
                .map_err(|e| format!("Failed to query translation cache rows: {e}"))?;

            let mut entries = Vec::new();
            for row in rows {
                entries.push(row.map_err(|e| format!("Failed to decode cache row: {e}"))?);
            }

            let config_json: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM translation_cache_meta WHERE id = ?1",
                    params!["config"],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("Failed to read cache config meta: {e}"))?;
            let config = config_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<TranslationCacheConfigDto>(raw).ok());

            let stats_json: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM translation_cache_meta WHERE id = ?1",
                    params!["stats"],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("Failed to read cache stats meta: {e}"))?;
            let stats = stats_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<TranslationCachePersistedStatsDto>(raw).ok())
                .unwrap_or_default();

            Ok(TranslationCacheLoadedDataDto {
                config,
                entries,
                stats,
            })
        })
    }

    pub fn apply_delta(&self, delta: TranslationCacheFlushDeltaDto) -> Result<(), String> {
        self.with_connection(|conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| format!("Failed to begin SQLite transaction: {e}"))?;

            if delta.clear_all {
                tx.execute("DELETE FROM translation_cache_entries", [])
                    .map_err(|e| format!("Failed to clear translation cache table: {e}"))?;
            } else if !delta.clear_service_ids.is_empty() {
                let mut del_svc_stmt = tx
                    .prepare("DELETE FROM translation_cache_entries WHERE service_id = ?1")
                    .map_err(|e| format!("Failed to prepare service delete: {e}"))?;
                for service_id in &delta.clear_service_ids {
                    del_svc_stmt
                        .execute(params![service_id])
                        .map_err(|e| format!("Failed to clear cache for service {service_id}: {e}"))?;
                }
            }

            if !delta.deletes.is_empty() {
                let mut del_stmt = tx
                    .prepare("DELETE FROM translation_cache_entries WHERE key = ?1")
                    .map_err(|e| format!("Failed to prepare key delete: {e}"))?;
                for key in &delta.deletes {
                    del_stmt
                        .execute(params![key])
                        .map_err(|e| format!("Failed to delete cache key: {e}"))?;
                }
            }

            if !delta.upserts.is_empty() {
                let mut upsert_stmt = tx
                    .prepare(
                        "INSERT INTO translation_cache_entries (
                            key,
                            service_id,
                            service_name,
                            from_lang,
                            to_lang,
                            source_text,
                            translation,
                            detected_source_lang,
                            target_language,
                            data,
                            service_link,
                            created_at,
                            last_hit_at,
                            hit_count,
                            glossary_applied_count
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                        ON CONFLICT(key) DO UPDATE SET
                            service_id = excluded.service_id,
                            service_name = excluded.service_name,
                            from_lang = excluded.from_lang,
                            to_lang = excluded.to_lang,
                            source_text = excluded.source_text,
                            translation = excluded.translation,
                            detected_source_lang = excluded.detected_source_lang,
                            target_language = excluded.target_language,
                            data = excluded.data,
                            service_link = excluded.service_link,
                            created_at = excluded.created_at,
                            last_hit_at = excluded.last_hit_at,
                            hit_count = excluded.hit_count,
                            glossary_applied_count = excluded.glossary_applied_count",
                    )
                    .map_err(|e| format!("Failed to prepare cache upsert: {e}"))?;

                for entry in &delta.upserts {
                    let hit_count_i64 = i64::try_from(entry.hit_count).unwrap_or(i64::MAX);
                    let glossary_i64 = entry.glossary_applied_count.map(i64::from);
                    upsert_stmt
                        .execute(params![
                            entry.key,
                            entry.service_id,
                            entry.service_name,
                            entry.from_lang,
                            entry.to_lang,
                            entry.source_text,
                            entry.translation,
                            entry.detected_source_lang,
                            entry.target_language,
                            entry.data,
                            entry.service_link,
                            entry.created_at,
                            entry.last_hit_at,
                            hit_count_i64,
                            glossary_i64
                        ])
                        .map_err(|e| format!("Failed to upsert cache entry: {e}"))?;
                }
            }

            if let Some(config) = &delta.config {
                let raw = serde_json::to_string(config)
                    .map_err(|e| format!("Failed to serialize cache config: {e}"))?;
                tx.execute(
                    "INSERT INTO translation_cache_meta (id, value_json)
                     VALUES (?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json",
                    params!["config", raw],
                )
                .map_err(|e| format!("Failed to persist cache config meta: {e}"))?;
            }

            if let Some(stats) = &delta.stats {
                let raw = serde_json::to_string(stats)
                    .map_err(|e| format!("Failed to serialize cache stats: {e}"))?;
                tx.execute(
                    "INSERT INTO translation_cache_meta (id, value_json)
                     VALUES (?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json",
                    params!["stats", raw],
                )
                .map_err(|e| format!("Failed to persist cache stats meta: {e}"))?;
            }

            tx.commit()
                .map_err(|e| format!("Failed to commit translation cache transaction: {e}"))?;

            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_db_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("hibi_tc_test_{label}_{nanos}.sqlite3"))
    }

    fn sample_entry(key: &str, service_id: i32, last_hit_at: i64) -> CachedTranslationEntryDto {
        CachedTranslationEntryDto {
            key: key.to_string(),
            service_id,
            service_name: format!("Svc {service_id}"),
            from_lang: 17,
            to_lang: 44,
            source_text: format!("src-{key}"),
            translation: format!("tr-{key}"),
            detected_source_lang: 17,
            target_language: 44,
            data: String::new(),
            service_link: String::new(),
            created_at: last_hit_at - 10,
            last_hit_at,
            hit_count: 1,
            glossary_applied_count: None,
        }
    }

    #[test]
    fn sqlite_cache_roundtrip_lru_order_and_service_clear() {
        let path = unique_test_db_path("roundtrip");
        let db = TranslationCacheDb::new(path.clone());

        db.apply_delta(TranslationCacheFlushDeltaDto {
            clear_all: false,
            clear_service_ids: vec![],
            deletes: vec![],
            upserts: vec![
                sample_entry("k2", 1, 200),
                sample_entry("k1", 1, 100),
                sample_entry("k3", 2, 300),
            ],
            config: Some(TranslationCacheConfigDto {
                enabled: true,
                max_entries: 50_000,
                ttl_days: 30,
            }),
            stats: Some(TranslationCachePersistedStatsDto {
                total_hits: 42,
                saved_chars: 1234,
                last_hit_at: Some(300),
            }),
        })
        .expect("apply initial delta");

        let loaded = db.load_all().expect("load_all");
        assert_eq!(loaded.entries.len(), 3);
        assert_eq!(loaded.entries[0].key, "k1");
        assert_eq!(loaded.entries[1].key, "k2");
        assert_eq!(loaded.entries[2].key, "k3");
        assert_eq!(loaded.config.as_ref().map(|c| c.max_entries), Some(50_000));
        assert_eq!(loaded.stats.total_hits, 42);

        db.apply_delta(TranslationCacheFlushDeltaDto {
            clear_service_ids: vec![1],
            ..Default::default()
        })
        .expect("clear service 1");

        let after_svc_clear = db.load_all().expect("load after service clear");
        assert_eq!(after_svc_clear.entries.len(), 1);
        assert_eq!(after_svc_clear.entries[0].key, "k3");

        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("sqlite3-wal"));
        let _ = fs::remove_file(path.with_extension("sqlite3-shm"));
    }
}
