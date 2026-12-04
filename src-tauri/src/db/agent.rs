use super::{security_message, Database, DISPLAY_GMAIL_COPY};
use crate::agent::{Access, InboxItem};
use crate::models::{MessageDetail, Participant};
use rusqlite::{params, OptionalExtension};

impl Database {
    pub(crate) fn agent_access(&self) -> Result<Access, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        let saved = conn
            .query_row(
                "SELECT value_json FROM kv_settings WHERE key='agent_access'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match saved {
            Some(json) => serde_json::from_str(&json).map_err(|e| e.to_string()),
            None => Ok(Access::default()),
        }
    }

    pub(crate) fn save_agent_access(&self, access: &Access) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let json = serde_json::to_string(access).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO kv_settings(key,value_json) VALUES('agent_access',?1)
             ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
            [json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn agent_inbox(
        &self,
        account: &str,
        unread: bool,
        limit: i64,
        before: Option<(i64, &str)>,
    ) -> Result<Vec<InboxItem>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(&format!(
            "SELECT m.id,m.thread_id,m.from_name,m.from_email,m.subject,m.snippet,m.date,m.is_unread,
                    EXISTS(SELECT 1 FROM attachments a WHERE a.message_id=m.id)
             FROM messages m WHERE m.account_id=?1 AND m.in_inbox=1
               AND m.is_trash=0 AND m.is_spam=0 AND m.is_draft=0 AND (NOT ?2 OR m.is_unread=1)
               AND (?3 IS NULL OR (m.date,m.id)<(?3,?4)) AND {DISPLAY_GMAIL_COPY}
             ORDER BY m.date DESC,m.id DESC LIMIT ?5"
        )).map_err(|e| e.to_string())?;
        let (date, id) = before.map_or((None, ""), |(date, id)| (Some(date), id));
        let rows = stmt
            .query_map(params![account, unread, date, id, limit], |row| {
                Ok(InboxItem {
                    message_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    from: Participant {
                        name: row.get(2)?,
                        email: row.get(3)?,
                    },
                    subject: row.get(4)?,
                    snippet: row.get(5)?,
                    date: row.get(6)?,
                    is_unread: row.get(7)?,
                    has_attachments: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())
    }

    pub(crate) fn agent_message(
        &self,
        account: &str,
        id: &str,
    ) -> Result<Option<MessageDetail>, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let allowed = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND account_id=?2)",
                params![id, account],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())?;
        if allowed {
            security_message(&tx, id)
        } else {
            Ok(None)
        }
    }

    pub(crate) fn agent_draft(&self, account: &str, id: &str) -> Result<Option<String>, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT d.request FROM draft_payloads d JOIN messages m ON m.id=d.message_id
             WHERE m.id=?1 AND m.account_id=?2 AND m.is_draft=1 AND m.is_trash=0 AND d.state='draft'",
            params![id, account],
            |row| row.get(0),
        ).optional().map_err(|e| e.to_string())
    }
}
