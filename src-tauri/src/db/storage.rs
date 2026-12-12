use super::{Database, UpsertMessageInput, GMAIL_IMAP_PREFIX};
use crate::models::{AttachmentInfo, Participant};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

// Recoverable IMAP locations, excluding drafts, local originals and any thread
// whose local changes are still in flight. The saved UIDVALIDITY must still match.
const CACHEABLE_IMAP: &str = "m.remote_uid>0 AND m.uid_validity>0 AND m.uid_validity=f.uid_validity
    AND f.is_present=1 AND m.local_state IS NULL AND m.is_draft=0
    AND NOT EXISTS(SELECT 1 FROM draft_payloads d WHERE d.message_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM pending_ops p WHERE p.account_id=m.account_id
        AND p.state!='settled' AND p.slot_key='thread:'||m.thread_id)";

#[derive(Clone, Debug)]
pub(crate) struct CachedLocation {
    pub id: String,
    pub folder: String,
    pub epoch: i64,
    pub uid: u32,
    pub gmail_id: Option<String>,
}

pub(crate) struct CachedInlinePart {
    pub id: String,
    pub account_id: String,
    pub mime_type: String,
    pub path: String,
    pub is_inline: bool,
    pub has_cid: bool,
}

pub(crate) struct LegacyPreviewRow {
    pub id: String,
    pub account_id: String,
    pub filename: String,
    pub local_path: Option<String>,
    pub preview_data_url: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalStorageInfo {
    pub(crate) can_clear: bool,
    pub(crate) attachment_bytes: u64,
    pub(crate) older_bodies: usize,
    pub(crate) older_body_bytes: u64,
    #[serde(default)]
    pub(crate) reclaimable_db_bytes: u64,
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCleanup {
    pub(crate) attachments: usize,
    pub(crate) bodies: usize,
    pub(crate) reclaimed_bytes: u64,
}

/// IMAP locations keep their existing message and attachment IDs. Gmail's immutable,
/// non-draft message content can be shared across those locations.
pub(super) fn shared_gmail_body(
    conn: &Connection,
    account: &str,
    provider_id: Option<&str>,
    draft: bool,
    html: &str,
    text: &str,
) -> Result<Option<Vec<u8>>, String> {
    let Some(key) = provider_id.filter(|id| !draft && id.starts_with(GMAIL_IMAP_PREFIX)) else {
        return Ok(None);
    };
    let mut hash = Sha256::new();
    for value in [account, key, html, text] {
        hash.update((value.len() as u64).to_le_bytes());
        hash.update(value);
    }
    let id = hash.finalize().to_vec();
    conn.execute(
        "INSERT OR IGNORE INTO gmail_message_bodies(id,html,text) VALUES (?1,?2,?3)",
        params![id, html, text],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO gmail_body_sizes(body_id,body_bytes) VALUES (?1,?2)",
        params![id, (html.len() + text.len()) as i64],
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(id))
}

impl Database {
    pub(crate) fn cached_inline_parts(
        &self,
        message_id: &str,
        version: i64,
        max_bytes: usize,
    ) -> Result<Vec<CachedInlinePart>, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare_cached(
            "SELECT a.id, m.account_id, a.mime_type, a.local_path, a.is_inline,
                    CASE WHEN trim(COALESCE(a.content_id, '')) <> '' THEN 1 ELSE 0 END
               FROM attachments a JOIN messages m ON m.id=a.message_id
               JOIN message_bodies b ON b.message_id=m.id
              WHERE a.message_id=?1 AND b.body_version=?2 AND b.evicted=0
                AND a.local_path IS NOT NULL
                AND a.preview_data_url IS NULL AND a.size BETWEEN 1 AND ?3
                AND (
                    lower(a.mime_type) LIKE 'image/%'
                    OR (a.is_inline=1 AND trim(COALESCE(a.content_id, '')) <> ''
                        AND lower(a.mime_type) IN ('application/octet-stream', 'application/png'))
                )",
        ).map_err(|e| e.to_string())?;
        let parts = stmt.query_map(params![message_id, version, max_bytes as i64], |row| {
            Ok(CachedInlinePart {
                id: row.get(0)?,
                account_id: row.get(1)?,
                mime_type: row.get(2)?,
                path: row.get(3)?,
                is_inline: row.get::<_, i64>(4)? != 0,
                has_cid: row.get::<_, i64>(5)? != 0,
            })
        }).map_err(|e| e.to_string())?;
        parts.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
    }

    // Only local Sent rows taken over by a confirmed IMAP copy can retire their
    // transport payload. Read/compare files without holding a DB lock, then check
    // the exact request, attachment list and mailbox state again in the write tx.
    pub(crate) fn retire_sent_payloads(
        &self, account: &str,
        verified: impl Fn(&crate::models::ComposeRequest, &[(String, String, i64, Option<String>)]) -> bool,
    ) -> Result<usize, String> {
        let ids = {
            let conn = self.read.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn.prepare(
                "SELECT d.message_id FROM draft_payloads d JOIN messages m ON m.id=d.message_id
                 WHERE d.state='sent' AND m.account_id=?1 AND m.is_sent=1 AND m.remote_uid>0
                   AND instr(m.id,?1||':local-sent:')=1 AND instr(d.request,'stagedId')>0"
            ).map_err(|e| e.to_string())?;
            let rows = stmt.query_map([account], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
        };
        let mut count = 0;
        for id in ids {
            let snapshot = |conn: &Connection| -> Result<Option<(String, String)>, String> {
                conn.query_row(
                    "SELECT d.request, (SELECT json_group_array(json_array(a.filename,a.mime_type,a.size,a.local_path)
                        ORDER BY a.id) FROM attachments a WHERE a.message_id=m.id)
                     FROM draft_payloads d JOIN messages m ON m.id=d.message_id
                     JOIN folders f ON f.id=m.folder_id JOIN message_bodies b ON b.message_id=m.id
                     WHERE m.id=?1 AND m.account_id=?2 AND d.state='sent' AND m.is_sent=1
                       AND m.is_draft=0 AND m.is_trash=0 AND m.is_spam=0 AND m.local_state IS NULL
                       AND m.remote_uid>0 AND m.uid_validity>0 AND f.is_present=1 AND f.uid_validity=m.uid_validity
                       AND m.id=?2||':local-sent:'||substr(m.rfc_message_id,2,36)
                       AND m.rfc_message_id='<'||substr(m.rfc_message_id,2,36)||'@waftmail.local>'
                       AND b.evicted=0 AND b.shared_body_id IS NULL AND m.subject=json_extract(d.request,'$.subject')
                       AND rtrim(b.text,char(13)||char(10))=rtrim(json_extract(d.request,'$.textBody'),char(13)||char(10))
                       AND rtrim(b.html,char(13)||char(10))=rtrim(json_extract(d.request,'$.htmlBody'),char(13)||char(10))
                       AND NOT EXISTS (SELECT 1 FROM pending_ops p WHERE p.account_id=?2 AND p.state!='settled')
                       AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.message_id=m.id AND a.is_inline=1)",
                    params![id, account], |r| Ok((r.get(0)?, r.get(1)?))
                ).optional().map_err(|e| e.to_string())
            };
            let row = {
                let conn = self.read.lock().map_err(|e| e.to_string())?;
                snapshot(&conn)?
            };
            let Some((request, paths)) = &row else { continue };
            let (Ok(req), Ok(parts)) = (serde_json::from_str(request), serde_json::from_str::<Vec<_>>(paths)) else { continue };
            if !verified(&req, &parts) { continue; }
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            if snapshot(&tx)? == row {
                count += tx.execute("DELETE FROM draft_payloads WHERE message_id=?1", [&id]).map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(count)
    }

    pub(crate) fn pending_cache_removals(&self) -> Result<Vec<String>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT account_id FROM removed_account_files").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
    }

    pub(crate) fn removed_account_paths(&self, account: &str) -> Result<Option<Vec<String>>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let paths: Option<String> = conn.query_row(
            "SELECT paths FROM removed_account_files WHERE account_id=?1
             AND NOT EXISTS (SELECT 1 FROM accounts WHERE id=?1)", [account], |r| r.get(0)
        ).optional().map_err(|e| e.to_string())?;
        paths.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string())).transpose()
    }

    pub(crate) fn finish_cache_removal(&self, account: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM removed_account_files WHERE account_id=?1", [account])
            .map(|_| ()).map_err(|e| e.to_string())
    }

    pub(crate) fn referenced_attachment_paths(&self, account: &str) -> Result<Vec<String>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT DISTINCT a.local_path
                   FROM attachments a
                   JOIN messages m ON m.id = a.message_id
                  WHERE m.account_id = ?1 AND a.local_path IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([account], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn legacy_preview_bytes(&self, account: &str) -> Result<u64, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COALESCE(SUM(LENGTH(a.preview_data_url)), 0)
               FROM attachments a
               JOIN messages m ON m.id = a.message_id
              WHERE m.account_id = ?1 AND a.preview_data_url IS NOT NULL",
            [account],
            |row| row.get::<_, i64>(0),
        )
        .map(|bytes| bytes.max(0) as u64)
        .map_err(|e| e.to_string())
    }

    pub(crate) fn legacy_preview_batch(
        &self,
        account: &str,
        after: &str,
        limit: usize,
    ) -> Result<Vec<LegacyPreviewRow>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare_cached(
            "SELECT a.id, m.account_id, a.filename, a.local_path, a.preview_data_url
             FROM attachments a JOIN messages m ON m.id=a.message_id
             WHERE m.account_id=?1 AND a.preview_data_url IS NOT NULL AND a.id>?2
             ORDER BY a.id LIMIT ?3",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![account, after, limit as i64], |row| {
            Ok(LegacyPreviewRow {
                id: row.get(0)?,
                account_id: row.get(1)?,
                filename: row.get(2)?,
                local_path: row.get(3)?,
                preview_data_url: row.get(4)?,
            })
        }).map_err(|e| e.to_string())?;
        let mut batch = Vec::new();
        let mut bytes = 0usize;
        for row in rows {
            let row = row.map_err(|e| e.to_string())?;
            bytes = bytes.saturating_add(row.preview_data_url.len());
            batch.push(row);
            if bytes >= 8 * 1024 * 1024 { break; }
        }
        Ok(batch)
    }

    pub(crate) fn complete_preview_migration(
        &self,
        updates: &[(LegacyPreviewRow, String)],
    ) -> Result<usize, String> {
        if updates.is_empty() {
            return Ok(0);
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let mut updated = 0;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE attachments
                        SET local_path=?2, preview_data_url=NULL
                      WHERE id=?1 AND preview_data_url=?3 AND local_path IS ?4
                        AND filename=?5 AND EXISTS (SELECT 1 FROM messages m
                          WHERE m.id=attachments.message_id AND m.account_id=?6)",
                )
                .map_err(|e| e.to_string())?;
            for (row, local_path) in updates {
                updated += stmt
                    .execute(params![row.id, local_path, row.preview_data_url, row.local_path,
                        row.filename, row.account_id])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub(crate) fn cleanup_orphaned_translations(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM translations
              WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = translations.message_id)",
            [],
        )
        .map_err(|e| e.to_string())
    }

    pub(crate) fn cache_attachment_paths(&self, account: &str) -> Result<Vec<String>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "WITH eligible AS (SELECT m.id FROM messages m JOIN folders f ON f.id=m.folder_id
                 WHERE m.account_id=?1 AND {CACHEABLE_IMAP})
             SELECT DISTINCT a.local_path FROM attachments a JOIN eligible e ON e.id=a.message_id
              WHERE a.local_path IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM attachments x WHERE x.local_path=a.local_path
                  AND x.message_id NOT IN (SELECT id FROM eligible))"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([account], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn forget_cached_attachment(&self, path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE attachments SET local_path=NULL WHERE local_path=?1",
            [path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn cached_attachment_locations(
        &self,
        account: &str,
    ) -> Result<Vec<CachedLocation>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT m.id,f.remote_name,m.uid_validity,m.remote_uid,m.provider_msg_id
               FROM messages m JOIN folders f ON f.id=m.folder_id
              WHERE m.account_id=?1 AND {CACHEABLE_IMAP}
                AND EXISTS(SELECT 1 FROM attachments a WHERE a.message_id=m.id AND a.local_path IS NOT NULL)"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([account], cache_location)
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn cached_attachment_owners(&self, path: &str) -> Result<Vec<String>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached("SELECT message_id FROM attachments WHERE local_path=?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([path], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn older_cache_locations(
        &self,
        account: &str,
        cutoff: i64,
    ) -> Result<Vec<CachedLocation>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT m.id,f.remote_name,m.uid_validity,m.remote_uid,m.provider_msg_id
               FROM messages m JOIN folders f ON f.id=m.folder_id JOIN message_bodies b ON b.message_id=m.id
              WHERE m.account_id=?1 AND m.date<?2 AND b.evicted=0 AND {CACHEABLE_IMAP}"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account, cutoff], cache_location)
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn older_cache_usage(
        &self,
        account: &str,
        cutoff: i64,
    ) -> Result<(usize, u64), String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "WITH eligible AS (
                SELECT b.message_id,b.content_bytes,b.shared_body_id
                 FROM messages m JOIN folders f ON f.id=m.folder_id JOIN message_bodies b ON b.message_id=m.id
                WHERE m.account_id=?1 AND m.date<?2 AND b.evicted=0 AND {CACHEABLE_IMAP})
             SELECT COUNT(*), COALESCE(SUM(content_bytes),0) + COALESCE((
                SELECT SUM(gs.body_bytes) FROM gmail_body_sizes gs
                 WHERE gs.body_id IN (SELECT shared_body_id FROM eligible)
                   AND NOT EXISTS(SELECT 1 FROM message_bodies b WHERE b.shared_body_id=gs.body_id
                                   AND b.message_id NOT IN (SELECT message_id FROM eligible))
             ),0) FROM eligible"
        );
        conn.query_row(&sql, params![account, cutoff], |row| {
            Ok((row.get::<_, i64>(0)? as usize, row.get::<_, i64>(1)? as u64))
        })
        .map_err(|e| e.to_string())
    }

    pub(crate) fn evict_verified_bodies(
        &self,
        account: &str,
        locations: &[CachedLocation],
    ) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let mut changed = 0;
        {
            let sql = format!(
                "UPDATE message_bodies SET evicted=1,shared_body_id=NULL,html='',text='',search_text='',content_bytes=0,
                         body_version=body_version+1
                  WHERE message_id IN (SELECT m.id FROM messages m JOIN folders f ON f.id=m.folder_id
                          WHERE m.id=?1 AND m.account_id=?2 AND f.remote_name=?3 AND m.uid_validity=?4
                            AND m.remote_uid=?5 AND {CACHEABLE_IMAP}) AND evicted=0"
            );
            let mut evict = tx.prepare(&sql).map_err(|e| e.to_string())?;
            for location in locations {
                if evict
                    .execute(params![
                        location.id,
                        account,
                        location.folder,
                        location.epoch,
                        location.uid
                    ])
                    .map_err(|e| e.to_string())?
                    != 0
                {
                    tx.execute("UPDATE message_search SET body='' WHERE rowid=(SELECT id FROM search_keys WHERE message_id=?1)",
                        [&location.id]).map_err(|e| e.to_string())?;
                    changed += 1;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed)
    }

    pub(crate) fn evicted_body_location(
        &self,
        id: &str,
        version: i64,
    ) -> Result<Option<(String, CachedLocation)>, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT m.id,f.remote_name,m.uid_validity,m.remote_uid,m.provider_msg_id,m.account_id
               FROM messages m JOIN folders f ON f.id=m.folder_id JOIN message_bodies b ON b.message_id=m.id
              WHERE m.id=?1 AND b.body_version=?2 AND b.evicted=1 AND f.is_present=1
                AND m.remote_uid>0 AND m.uid_validity=f.uid_validity",
            params![id, version], |row| Ok((row.get(5)?, cache_location(row)?)),
        ).optional().map_err(|e| e.to_string())
    }

    pub(crate) fn restore_evicted_body(
        &self,
        account: &str,
        location: &CachedLocation,
        version: i64,
        html: &str,
        text: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let shared = shared_gmail_body(
            &tx,
            account,
            location.gmail_id.as_deref(),
            false,
            html,
            text,
        )?;
        let (html_cache, text_cache, bytes) = if shared.is_some() {
            ("", "", 0)
        } else {
            (html, text, html.len() + text.len())
        };
        let plain = if text.trim().is_empty() {
            super::strip_html_tags(html)
        } else {
            text.to_owned()
        };
        let search: String = plain.chars().take(20_000).collect();
        let stored = tx.execute(
            "UPDATE message_bodies SET evicted=0,html=?3,text=?4,search_text=?5,content_bytes=?6,shared_body_id=?7
              WHERE message_id=?1 AND body_version=?2 AND evicted=1",
            params![location.id, version, html_cache, text_cache, search, bytes as i64, shared],
        ).map_err(|e| e.to_string())?;
        if stored == 0 {
            return Ok(());
        }
        tx.execute("UPDATE message_search SET body=?2 WHERE rowid=(SELECT id FROM search_keys WHERE message_id=?1)",
            params![location.id, super::tokenize_for_fts(&search)]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub(crate) fn freelist_bytes(&self) -> Result<u64, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let page_size = conn
            .pragma_query_value(None, "page_size", |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        let free = conn
            .pragma_query_value(None, "freelist_count", |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        Ok((free.max(0) as u64).saturating_mul(page_size.max(0) as u64))
    }

    pub(crate) fn reclaim_database_pages(&self) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _read = if !std::sync::Arc::ptr_eq(&self.conn, &self.read) {
            Some(self.read.lock().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let _quick = if !std::sync::Arc::ptr_eq(&self.conn, &self.quick)
            && !std::sync::Arc::ptr_eq(&self.read, &self.quick)
        {
            Some(self.quick.lock().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let unmap = |c: &Connection| {
            let _ = c.execute_batch("PRAGMA shrink_memory; PRAGMA mmap_size = 0;");
        };
        let remap = |c: &Connection| {
            let _ = c.execute_batch("PRAGMA mmap_size = 268435456;");
        };
        unmap(&conn);
        if let Some(read) = _read.as_deref() {
            unmap(read);
        }
        if let Some(quick) = _quick.as_deref() {
            unmap(quick);
        }

        let res = (|| -> Result<u64, String> {
            let pragma = |name| conn.pragma_query_value(None, name, |row| row.get::<_, i64>(0));
            let page_size = pragma("page_size").map_err(|e| e.to_string())?;
            let before = pragma("page_count").map_err(|e| e.to_string())?;
            // Compact FTS5 tombstone segments into the freelist before counting/reclaiming pages.
            let _ = conn.execute(
                "INSERT INTO message_search(message_search) VALUES('optimize')",
                [],
            );
            let free = pragma("freelist_count").map_err(|e| e.to_string())?;
            if free > 0 {
                if pragma("auto_vacuum").map_err(|e| e.to_string())? == 2 {
                    let mut stmt = conn
                        .prepare("PRAGMA incremental_vacuum")
                        .map_err(|e| e.to_string())?;
                    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                    while rows.next().map_err(|e| e.to_string())?.is_some() {}
                } else {
                    conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;")
                        .map_err(|e| e.to_string())?;
                }
            }
            let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                row.get::<_, i64>(0)
            });
            let after = pragma("page_count").map_err(|e| e.to_string())?;
            Ok((before - after).max(0) as u64 * page_size.max(0) as u64)
        })();

        remap(&conn);
        if let Some(read) = _read.as_deref() {
            remap(read);
        }
        if let Some(quick) = _quick.as_deref() {
            remap(quick);
        }
        res
    }

    pub(crate) fn share_cached_gmail_bodies(&self, account: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let copies = {
            let mut stmt = tx
                .prepare(
                    "SELECT m.id,m.provider_msg_id,b.html,b.text FROM messages m
                  JOIN message_bodies b ON b.message_id=m.id
                 WHERE m.account_id=?1 AND m.provider_msg_id GLOB 'gmail-imap:*'
                   AND m.is_draft=0 AND b.evicted=0 AND b.shared_body_id IS NULL
                   AND EXISTS(SELECT 1 FROM messages c WHERE c.account_id=m.account_id
                         AND c.provider_msg_id=m.provider_msg_id AND c.id<>m.id)
                 LIMIT 32",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([account], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?
        };
        for (id, key, html, text) in copies {
            let shared = shared_gmail_body(&tx, account, Some(&key), false, &html, &text)?;
            tx.execute(
                "UPDATE message_bodies SET shared_body_id=?2,html='',text='',content_bytes=0 WHERE message_id=?1",
                params![id, shared],
            ).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Copy only the message metadata and references already cached for a Gmail ID.
    /// The caller has independently read this location's UID and flags from Gmail.
    pub(crate) fn cached_gmail_input(
        &self,
        account: &str,
        key: &str,
    ) -> Result<Option<UpsertMessageInput>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let found = conn.query_row(
            "SELECT m.id,m.folder_id,m.rfc_message_id,m.in_reply_to,m.references_header,m.subject,m.snippet,
                    m.from_name,m.from_email,m.reply_to_json,m.to_json,m.cc_json,m.bcc_json,m.date,
                    COALESCE(g.html,b.html),COALESCE(g.text,b.text),m.list_unsubscribe,m.list_unsubscribe_post
               FROM messages m JOIN message_bodies b ON b.message_id=m.id
               LEFT JOIN gmail_message_bodies g ON g.id=b.shared_body_id
              WHERE m.account_id=?1 AND m.provider_msg_id=?2 AND m.is_draft=0 AND b.evicted=0
              ORDER BY b.shared_body_id IS NULL,m.rowid LIMIT 1",
            params![account, key],
            |row| {
                let people = |i| -> rusqlite::Result<Vec<Participant>> {
                    let json: String = row.get(i)?;
                    serde_json::from_str(&json).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(error))
                    })
                };
                Ok(UpsertMessageInput {
                    id: row.get(0)?,
                    account_id: account.to_owned(),
                    folder_id: row.get(1)?,
                    remote_uid: None,
                    uid_validity: None,
                    provider_msg_id: Some(key.to_owned()),
                    provider_thread_id: None,
                    rfc_message_id: row.get(2)?,
                    in_reply_to: row.get(3)?,
                    references_header: row.get(4)?,
                    subject: row.get(5)?,
                    snippet: row.get(6)?,
                    from: Participant { name: row.get(7)?, email: row.get(8)? },
                    reply_to: people(9)?,
                    to: people(10)?,
                    cc: people(11)?,
                    bcc: people(12)?,
                    date: row.get(13)?,
                    is_unread: false,
                    is_starred: false,
                    is_answered: false,
                    is_draft: false,
                    is_sent: false,
                    is_trash: false,
                    is_spam: false,
                    in_inbox: false,
                    html_body: row.get(14)?,
                    text_body: row.get(15)?,
                    list_unsubscribe: row.get(16)?,
                    list_unsubscribe_post: row.get(17)?,
                    labels: Vec::new(),
                    attachments: Vec::new(),
                    local_state: None,
                })
            },
        ).optional().map_err(|e| e.to_string())?;
        let Some(mut found) = found else {
            return Ok(None);
        };
        let mut stmt = conn
            .prepare(
                "SELECT id,filename,mime_type,size,is_inline,content_id,local_path,preview_data_url
               FROM attachments WHERE message_id=?1 ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&found.id], |row| {
                Ok(AttachmentInfo {
                    id: row.get(0)?,
                    message_id: found.id.clone(),
                    filename: row.get(1)?,
                    mime_type: row.get(2)?,
                    size: row.get(3)?,
                    is_inline: row.get(4)?,
                    content_id: row.get(5)?,
                    local_path: row.get(6)?,
                    preview_data_url: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        found.attachments = rows
            .collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?;
        Ok(Some(found))
    }
}

fn cache_location(row: &rusqlite::Row<'_>) -> rusqlite::Result<CachedLocation> {
    Ok(CachedLocation {
        id: row.get(0)?,
        folder: row.get(1)?,
        epoch: row.get(2)?,
        uid: row.get(3)?,
        gmail_id: row
            .get::<_, Option<String>>(4)?
            .filter(|id| id.starts_with(GMAIL_IMAP_PREFIX)),
    })
}
