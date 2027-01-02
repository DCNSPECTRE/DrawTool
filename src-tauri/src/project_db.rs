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

    pub fn save_document_json_auto(
        project_path: &Path,
        document_json: &str,
    ) -> Result<(), ProjectDbError> {
        let parsed = serde_json::from_str::<serde_json::Value>(document_json).ok();
        let project_name = parsed
            .as_ref()
            .and_then(|d| d.get("projectName"))
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled DrawTool");
        let source_model_path = parsed
            .as_ref()
            .and_then(|d| d.get("sourceModelPath"))
            .and_then(|v| v.as_str());
        let source_sha256 = parsed
            .as_ref()
            .and_then(|d| d.get("sourceSha256"))
            .and_then(|v| v.as_str());
        let cache_path = parsed
            .as_ref()
            .and_then(|d| d.get("cachePath"))
            .and_then(|v| v.as_str());
        Self::save_document_parsed(
            project_path,
            project_name,
            source_model_path,
            source_sha256,
            cache_path,
            document_json,
            parsed.as_ref(),
        )
    }

    #[allow(dead_code)]
    pub fn save_document_json(
        project_path: &Path,
        project_name: &str,
        source_model_path: Option<&str>,
        source_sha256: Option<&str>,
        cache_path: Option<&str>,
        document_json: &str,
    ) -> Result<(), ProjectDbError> {
        let parsed = serde_json::from_str::<serde_json::Value>(document_json).ok();
        Self::save_document_parsed(
            project_path,
            project_name,
            source_model_path,
            source_sha256,
            cache_path,
            document_json,
            parsed.as_ref(),
        )
    }

    fn save_document_parsed(
        project_path: &Path,
        project_name: &str,
        source_model_path: Option<&str>,
        source_sha256: Option<&str>,
        cache_path: Option<&str>,
        document_json: &str,
        doc_opt: Option<&serde_json::Value>,
    ) -> Result<(), ProjectDbError> {
        if let Some(parent) = project_path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let mut conn = Connection::open(project_path)?;
        Self::init_schema(&conn)?;
        let tx = conn.transaction()?;

        tx.execute(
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

        if let Some(doc) = doc_opt {
            tx.execute("DELETE FROM layers", [])?;
            if let Some(layers) = doc.get("layers").and_then(|v| v.as_object()) {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO layers (id, name, visible, frozen, locked, color_override_rgba, lineweight_mm, linetype, plottable)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )?;
                for (key, l) in layers {
                    let id = l
                        .get("id")
                        .and_then(|v| v.as_i64())
                        .or_else(|| key.parse::<i64>().ok())
                        .unwrap_or(0);
                    let name = l.get("name").and_then(|v| v.as_str()).unwrap_or("0");
                    let visible = i64::from(l.get("visible").and_then(|v| v.as_bool()).unwrap_or(true));
                    let frozen = i64::from(l.get("frozen").and_then(|v| v.as_bool()).unwrap_or(false));
                    let locked = i64::from(l.get("locked").and_then(|v| v.as_bool()).unwrap_or(false));
                    let color_override = l.get("colorOverrideRgba").and_then(|v| v.as_i64());
                    let lineweight_mm = l.get("lineweightMm").and_then(|v| v.as_f64()).unwrap_or(0.25);
                    let linetype = l.get("linetype").and_then(|v| v.as_str()).unwrap_or("Continuous");
                    let plottable = i64::from(l.get("plottable").and_then(|v| v.as_bool()).unwrap_or(true));
                    stmt.execute(params![id, name, visible, frozen, locked, color_override, lineweight_mm, linetype, plottable])?;
                }
            }

            tx.execute("DELETE FROM sheets", [])?;
            if let Some(sheets) = doc.get("sheets").and_then(|v| v.as_array()) {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO sheets (id, sheet_number, name, paper_standard, width_mm, height_mm, title_block_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                for s in sheets {
                    let id = s.get("id").and_then(|v| v.as_str()).unwrap_or("sheet-1");
                    let sheet_number = s.get("number").and_then(|v| v.as_str()).unwrap_or("1/1");
                    let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("Sheet");
                    let paper_standard = s.get("paperStandard").and_then(|v| v.as_str()).unwrap_or("ISO_A1");
                    let width_mm = s.get("widthMm").and_then(|v| v.as_f64()).unwrap_or(841.0);
                    let height_mm = s.get("heightMm").and_then(|v| v.as_f64()).unwrap_or(594.0);
                    let title_block_json = s
                        .get("titleBlock")
                        .map(|tb| tb.to_string())
                        .unwrap_or_else(|| "{}".to_string());
                    stmt.execute(params![id, sheet_number, name, paper_standard, width_mm, height_mm, title_block_json])?;
                }
            }

            tx.execute("DELETE FROM views", [])?;
            if let Some(views) = doc.get("views").and_then(|v| v.as_array()) {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO views (id, sheet_id, view_type, projection_mode, scale, matrix_json, z_cut_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                for v in views {
                    let id = v.get("id").and_then(|x| x.as_i64()).unwrap_or(1);
                    let sheet_id = v.get("sheetId").and_then(|x| x.as_str()).unwrap_or("sheet-1");
                    let view_type = v.get("kind").and_then(|x| x.as_str()).unwrap_or("orthographic");
                    let projection_mode = v
                        .get("projectionTier")
                        .and_then(|x| x.as_str())
                        .unwrap_or("FastPreview");
                    let scale = v.get("scale").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let matrix_json = v
                        .get("viewMatrix")
                        .map(|m| m.to_string())
                        .unwrap_or_else(|| "[]".to_string());
                    let z_cut_json = v
                        .get("zCut")
                        .map(|z| z.to_string())
                        .unwrap_or_else(|| "{}".to_string());
                    stmt.execute(params![id, sheet_id, view_type, projection_mode, scale, matrix_json, z_cut_json])?;
                }
            }

            tx.execute("DELETE FROM annotations", [])?;
            let default_sheet = doc
                .get("activeSheetId")
                .and_then(|v| v.as_str())
                .unwrap_or("sheet-1");
            {
                let mut ann_stmt = tx.prepare_cached(
                    "INSERT INTO annotations (id, sheet_id, view_id, kind, payload_json)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                let mut insert_group = |field: &str, kind: &str| -> Result<(), ProjectDbError> {
                    if let Some(items) = doc.get(field).and_then(|v| v.as_array()) {
                        for (idx, item) in items.iter().enumerate() {
                            let fallback_id = format!("{kind}-{idx}");
                            let raw_id = item
                                .get("id")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&fallback_id);
                            let pk_id = format!("{kind}:{raw_id}");
                            let sheet_id = item
                                .get("sheetId")
                                .and_then(|v| v.as_str())
                                .unwrap_or(default_sheet);
                            let view_id = item.get("viewId").and_then(|v| v.as_i64());
                            let payload_json = item.to_string();
                            ann_stmt.execute(params![pk_id, sheet_id, view_id, kind, payload_json])?;
                        }
                    }
                    Ok(())
                };
                insert_group("dimensions", "dimension")?;
                insert_group("sketchEntities", "sketch")?;
                insert_group("hatches", "hatch")?;
                insert_group("balloons", "balloon")?;
                insert_group("bomTables", "bom_table")?;
                insert_group("customTables", "custom_table")?;
                insert_group("scaleBars", "scale_bar")?;
                insert_group("compasses", "compass")?;
                insert_group("revisionClouds", "rev_cloud")?;
                insert_group("leaderNotes", "leader_note")?;
                insert_group("textNotes", "text_note")?;
                insert_group("projectionSymbols", "projection_symbol")?;
                insert_group("generalTables", "general_table")?;
                insert_group("centerMarks", "center_mark")?;
                insert_group("centerlines", "centerline")?;
            }

            tx.execute("DELETE FROM bom_overrides", [])?;
            if let Some(overrides) = doc.get("bomOverrides").and_then(|v| v.as_object()) {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO bom_overrides (xcaf_node_path, part_number, description, material, custom_props_json)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                for (key, ov) in overrides {
                    let node_path = ov
                        .get("xcafNodePath")
                        .and_then(|v| v.as_str())
                        .unwrap_or(key);
                    let part_number = ov.get("partNumber").and_then(|v| v.as_str());
                    let description = ov.get("description").and_then(|v| v.as_str());
                    let material = ov.get("material").and_then(|v| v.as_str());
                    let custom_props_json = ov
                        .get("customProperties")
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "{}".to_string());
                    stmt.execute(params![node_path, part_number, description, material, custom_props_json])?;
                }
            }
        }

        tx.commit()?;
        Ok(())
    }

    pub fn load_document_json(project_path: &Path) -> Result<String, ProjectDbError> {
        if !project_path.exists() {
            return Err(ProjectDbError::NotFound(
                project_path.to_string_lossy().into_owned(),
            ));
        }
        let conn = Connection::open_with_flags(
            project_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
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

    #[test]
    fn edraw_sqlite_six_table_transactional_sync() {
        let tmp = std::env::temp_dir().join("drawtool_test_six_tables.edraw");
        let _ = std::fs::remove_file(&tmp);

        let rich = serde_json::json!({
            "schemaVersion": 1,
            "projectName": "Plant East",
            "units": "mm",
            "activeSheetId": "sheet-1",
            "layers": {
                "0": { "id": 0, "name": "0", "visible": true, "frozen": false, "locked": false, "colorOverrideRgba": null, "lineweightMm": 0.25, "linetype": "Continuous", "plottable": true },
                "1": { "id": 1, "name": "Hidden", "visible": true, "frozen": false, "locked": false, "colorOverrideRgba": 4286578688u32, "lineweightMm": 0.18, "linetype": "Hidden", "plottable": true }
            },
            "sheets": [
                { "id": "sheet-1", "number": "S-101", "name": "Main", "paperStandard": "ISO_A1", "widthMm": 841.0, "heightMm": 594.0, "titleBlock": { "id": "tb1" } }
            ],
            "views": [
                { "id": 1, "sheetId": "sheet-1", "kind": "orthographic", "projectionTier": "HlrPoly", "scale": 0.01, "viewMatrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], "zCut": { "enabled": false } }
            ],
            "dimensions": [
                { "id": "dim-1", "viewId": 1, "sheetId": "sheet-1", "kind": "linear" }
            ],
            "sketchEntities": [
                { "id": "sk-1", "kind": "line", "layerId": 0 }
            ],
            "hatches": [
                { "id": "ht-1", "sheetId": "sheet-1", "layerId": 0, "pattern": "ANSI31" }
            ],
            "balloons": [
                { "id": "bl-1", "viewId": 1, "sheetId": "sheet-1", "itemNumber": 1 }
            ],
            "bomTables": [
                { "id": "bom-1", "sheetId": "sheet-1", "rows": [] }
            ],
            "bomOverrides": {
                "Root/Col_1": { "xcafNodePath": "Root/Col_1", "partNumber": "PN-1", "description": "Col", "material": "Steel", "customProperties": { "Vendor": "Acme" } }
            }
        })
        .to_string();

        ProjectDb::save_document_json(&tmp, "Plant East", None, None, None, &rich).unwrap();

        let conn = Connection::open(&tmp).unwrap();
        let count = |table: &str| -> i64 {
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(count("project_meta"), 1);
        assert_eq!(count("layers"), 2);
        assert_eq!(count("sheets"), 1);
        assert_eq!(count("views"), 1);
        assert_eq!(count("annotations"), 5);
        assert_eq!(count("bom_overrides"), 1);

        let reloaded = ProjectDb::load_document_json(&tmp).unwrap();
        assert_eq!(reloaded, rich);
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn test_composite_annotation_pk_and_readonly_load() {
        let tmp = std::env::temp_dir().join("drawtool_test_composite_pk.edraw");
        let _ = std::fs::remove_file(&tmp);

        let doc = serde_json::json!({
            "schemaVersion": 1,
            "projectName": "Composite PK",
            "units": "mm",
            "activeSheetId": "sheet-1",
            "layers": {},
            "sheets": [],
            "views": [],
            "dimensions": [ { "id": "shared-1", "viewId": 1, "sheetId": "sheet-1" } ],
            "sketchEntities": [ { "id": "shared-1", "kind": "line", "layerId": 0 } ],
            "hatches": [ { "id": "shared-1", "sheetId": "sheet-1", "layerId": 0 } ],
            "balloons": [ { "id": "shared-1", "viewId": 1, "sheetId": "sheet-1" } ],
            "bomTables": [ { "id": "shared-1", "sheetId": "sheet-1" } ],
            "bomOverrides": {}
        })
        .to_string();

        ProjectDb::save_document_json_auto(&tmp, &doc).unwrap();
        let conn = Connection::open(&tmp).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM annotations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 5);
        drop(conn);

        let loaded = ProjectDb::load_document_json(&tmp).unwrap();
        assert_eq!(loaded, doc);

        let _ = std::fs::remove_file(&tmp);
    }
}
