use super::{Database, DISPLAY_GMAIL_COPY};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const SCAN_LIMIT: i64 = 12;

pub(crate) struct TodoSource {
    pub id: String,
    pub subject: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProposedTodo {
    pub title: String,
    pub due_on: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MailTodo {
    id: String,
    /// The message it came from; `None` for a to-do the user wrote on its own.
    message_id: Option<String>,
    thread_id: Option<String>,
    source_subject: String,
    title: String,
    due_on: Option<String>,
    completed: bool,
}

/// A title as it is kept: one line, single spaces, not empty and not too long.
pub(crate) fn todo_title(title: &str) -> Result<String, String> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        return Err("待办内容不能为空".into());
    }
    if title.chars().count() > 160 {
        return Err("待办内容太长，请控制在 160 个字以内".into());
    }
    Ok(title)
}

impl Database {
    pub(crate) fn todo_sources(
        &self,
        account: Option<&str>,
        message: Option<&str>,
        since_ms: i64,
    ) -> Result<Vec<TodoSource>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let batch_filter =
            format!("m.in_inbox=1 AND m.is_unread=1 AND m.date>=?3 AND {DISPLAY_GMAIL_COPY}");
        let filter = if message.is_some() {
            "m.id=?2"
        } else {
            &batch_filter
        };
        // A message the user picks is read again even if it was looked at before; the
        // automatic pass only takes mail it has not seen.
        let unseen = if message.is_some() {
            ""
        } else {
            "AND NOT EXISTS (SELECT 1 FROM mail_todo_scans s WHERE s.message_id=m.id)"
        };
        let sql = format!(
            "SELECT m.id, substr(m.subject,1,240), substr(b.search_text,1,3000)
             FROM messages m JOIN message_bodies b ON b.message_id=m.id
             WHERE m.is_spam=0 AND m.is_trash=0 AND m.is_draft=0 AND m.is_sent=0
               AND (?1 IS NULL OR m.account_id=?1) AND ({filter})
               AND m.otp_code IS NULL AND b.evicted=0 AND trim(b.search_text)!=''
               {unseen}
             ORDER BY m.date DESC, m.id LIMIT ?4"
        );
        let mut statement = conn.prepare_cached(&sql).map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![account, message, since_ms, SCAN_LIMIT], |row| {
                Ok(TodoSource {
                    id: row.get(0)?,
                    subject: row.get(1)?,
                    text: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }

    pub(crate) fn save_todo_scans(
        &self,
        scans: impl IntoIterator<Item = (String, Vec<ProposedTodo>)>,
    ) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut added = 0;
        for (message_id, items) in scans {
            tx.execute(
                "INSERT OR IGNORE INTO mail_todo_scans(message_id)
                 SELECT id FROM messages WHERE id=?1",
                [&message_id],
            )
            .map_err(|e| e.to_string())?;
            // A message read again adds only what it does not already have.
            for item in items {
                added += tx
                    .execute(
                        "INSERT INTO mail_todos(id,message_id,title,due_on)
                         SELECT ?1,?2,?3,?4
                         WHERE EXISTS (SELECT 1 FROM mail_todo_scans WHERE message_id=?2)
                           AND NOT EXISTS (SELECT 1 FROM mail_todos
                                           WHERE message_id=?2 AND lower(title)=lower(?3))",
                        params![
                            Uuid::new_v4().to_string(),
                            message_id,
                            item.title,
                            item.due_on
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(added)
    }

    pub(crate) fn list_mail_todos(
        &self,
        account: Option<&str>,
        message: Option<&str>,
    ) -> Result<Vec<MailTodo>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut statement = conn
            .prepare_cached(
                "SELECT t.id,t.message_id,m.thread_id,COALESCE(m.subject,''),t.title,t.due_on,t.completed
                 FROM mail_todos t LEFT JOIN messages m ON m.id=t.message_id
                 WHERE (t.message_id IS NULL OR m.id IS NOT NULL)
                   AND (?1 IS NULL OR m.account_id=?1
                        OR (t.message_id IS NULL AND (t.account_id IS NULL OR t.account_id=?1)))
                   AND (?2 IS NULL OR t.message_id=?2)
                 ORDER BY t.completed,t.due_on IS NULL,t.due_on,COALESCE(t.created_at,m.date) DESC,t.rowid",
            )
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![account, message], |row| {
                Ok(MailTodo {
                    id: row.get(0)?,
                    message_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    source_subject: row.get(3)?,
                    title: row.get(4)?,
                    due_on: row.get(5)?,
                    completed: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }

    /// A to-do the user writes themselves. Without an account it shows in every mailbox.
    pub(crate) fn add_mail_todo(
        &self,
        title: &str,
        account: Option<&str>,
        due_on: Option<&str>,
    ) -> Result<String, String> {
        let title = todo_title(title)?;
        let due_on = due_on.filter(|date| chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok());
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO mail_todos(id,message_id,account_id,title,due_on,created_at)
             VALUES (?1,NULL,(SELECT id FROM accounts WHERE id=?2),?3,?4,?5)",
            params![id, account, title, due_on, chrono::Utc::now().timestamp_millis()],
        )
        .map_err(|e| e.to_string())?;
        Ok(id)
    }

    pub(crate) fn rename_mail_todo(&self, id: &str, title: &str) -> Result<(), String> {
        let title = todo_title(title)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE mail_todos SET title=?2 WHERE id=?1", params![id, title])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn update_mail_todo(&self, id: &str, completed: Option<bool>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match completed {
            Some(value) => conn.execute(
                "UPDATE mail_todos SET completed=?2 WHERE id=?1",
                params![id, value],
            ),
            None => conn.execute("DELETE FROM mail_todos WHERE id=?1", [id]),
        }
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
