use rusqlite::{params, Connection};
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ProjectDbError {
    #[error("SQLite error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("Project file missing: {0}")]
    NotFound(String),
}

pub struct ProjectDb;

impl ProjectDb {
    pub fn init_schema(conn: &Connection) -> Result<(), ProjectDbError> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS project_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                project_name TEXT NOT NULL,
                units TEXT NOT NULL DEFAULT 'mm',
                source_model_path TEXT,
                source_sha256 TEXT,
                cache_path TEXT,
                document_json TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS layers (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                visible INTEGER NOT NULL,
                frozen INTEGER NOT NULL,
                locked INTEGER NOT NULL,
                color_override_rgba INTEGER,
                lineweight_mm REAL NOT NULL,
                linetype TEXT NOT NULL,
                plottable INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sheets (
                id TEXT PRIMARY KEY,
                sheet_number TEXT NOT NULL,
                name TEXT NOT NULL,
                paper_standard TEXT NOT NULL,
                width_mm REAL NOT NULL,
                height_mm REAL NOT NULL,
                title_block_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS views (
                id INTEGER PRIMARY KEY,
                sheet_id TEXT NOT NULL,
                view_type TEXT NOT NULL,
                projection_mode TEXT NOT NULL,
                scale REAL NOT NULL,
                matrix_json TEXT NOT NULL,
                z_cut_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                sheet_id TEXT NOT NULL,
                view_id INTEGER,
                kind TEXT NOT NULL,
                payload_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bom_overrides (
                xcaf_node_path TEXT PRIMARY KEY,
                part_number TEXT,
                description TEXT,
                material TEXT,
                custom_props_json TEXT NOT NULL
            );
            PRAGMA user_version = 1;
            ",
        )?;
        Ok(())
    }

    pub fn save_document_json(
        project_path: &Path,
        project_name: &str,
        source_model_path: Option<&str>,
        source_sha256: Option<&str>,
        cache_path: Option<&str>,
        document_json: &str,
    ) -> Result<(), ProjectDbError> {
        if let Some(parent) = project_path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let conn = Connection::open(project_path)?;
        Self::init_schema(&conn)?;
        conn.execute(
            "
            INSERT INTO project_meta (
                id, project_name, units, source_model_path, source_sha256, cache_path, document_json, updated_at
            ) VALUES (1, ?1, 'mm', ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
                project_name = excluded.project_name,
                source_model_path = excluded.source_model_path,
                source_sha256 = excluded.source_sha256,
                cache_path = excluded.cache_path,
                document_json = excluded.document_json,
                updated_at = CURRENT_TIMESTAMP;
            ",
            params![
                project_name,
                source_model_path,
                source_sha256,
                cache_path,
                document_json
            ],
        )?;
        Ok(())
    }

    pub fn load_document_json(project_path: &Path) -> Result<String, ProjectDbError> {
        if !project_path.exists() {
            return Err(ProjectDbError::NotFound(
                project_path.to_string_lossy().into_owned(),
            ));
        }
        let conn = Connection::open(project_path)?;
        Self::init_schema(&conn)?;
        let json: String = conn.query_row(
            "SELECT document_json FROM project_meta WHERE id = 1",
            [],
            |row| row.get(0),
        )?;
        Ok(json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edraw_sqlite_save_and_reload() {
        let tmp = std::env::temp_dir().join("drawtool_test_project.edraw");
        let _ = std::fs::remove_file(&tmp);

        let sample = r#"{"schemaVersion":1,"projectName":"Bay 01","units":"mm"}"#;
        ProjectDb::save_document_json(
            &tmp,
            "Bay 01",
            Some("/models/bay01.step"),
            Some("deadbeef"),
            Some("/cache/deadbeef.edrawcache"),
            sample,
        )
        .unwrap();

        let loaded = ProjectDb::load_document_json(&tmp).unwrap();
        assert_eq!(loaded, sample);

        let _ = std::fs::remove_file(&tmp);
    }
}
