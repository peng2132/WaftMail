//! What the decision model (or a local rule) concluded about incoming mail, and the queries
//! that use it. Everything here is optional: with the decision model off, nothing is
//! written and the lists behave exactly as they did.

use super::Database;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// A conversation counts as "needs a reply" from this probability up.
pub const REPLY_THRESHOLD: f64 = 0.6;
/// How many of the newest inbox conversations are looked at. Older mail is left alone, so
/// turning the feature on never sends a whole mailbox to the service.
pub const TRIAGE_WINDOW: i64 = 300;

/// The categories a message can be filed under, in the order the list offers them.
pub const CATEGORIES: [&str; 7] = [
    "people",
    "notification",
    "newsletter",
    "receipt",
    "verification",
    "promotion",
    "other",
];

/// The list filter the decision model makes possible.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TriageFilter {
    NeedsReply,
    Category(String),
}

impl TriageFilter {
    /// `"reply"` or one of [`CATEGORIES`]; anything else is no filter.
    pub fn parse(value: Option<&str>) -> Option<Self> {
        match value?.trim() {
            "reply" => Some(Self::NeedsReply),
            category if CATEGORIES.contains(&category) => Some(Self::Category(category.to_owned())),
            _ => None,
        }
    }
}

/// How likely each phishing trait is, as judged from the masked excerpt. These only ever
/// add a hint to what the local rules found; they never lower a warning.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhishingSignals {
    /// Presses the reader to act at once.
    pub urgent: f64,
    /// Asks for a password, a code or a payment.
    pub credentials: f64,
    /// Speaks for an organisation its sender address does not belong to.
    pub impersonation: f64,
}

/// A message waiting for a decision.
#[derive(Debug, Clone)]
pub struct TriageSource {
    pub message_id: String,
    pub thread_id: String,
    pub from_name: String,
    pub from_email: String,
    pub subject: String,
    pub snippet: String,
    pub text: String,
    pub html: String,
    pub otp_code: Option<String>,
    pub list_unsubscribe: Option<String>,
    pub body_version: i64,
    /// The user has written to this sender before.
    pub known_correspondent: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TriageResult {
    /// `"rule"` or `"model"`.
    pub source: &'static str,
    pub category: Option<String>,
    pub category_p: Option<f64>,
    pub reply_p: Option<f64>,
    pub phishing: Option<PhishingSignals>,
}

/// What is stored for one message, as the window reads it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageTriage {
    pub source: String,
    pub category: Option<String>,
    pub category_p: Option<f64>,
    pub reply_p: Option<f64>,
    pub phishing: Option<PhishingSignals>,
}

impl Database {
    /// The latest incoming message of each of the newest inbox conversations that has no
    /// decision yet, or whose content changed since it got one. Newest first.
    pub fn triage_candidates(&self, limit: i64, automatic_since: Option<i64>) -> Result<Vec<TriageSource>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "WITH recent AS (
                   SELECT id, last_date FROM threads
                   WHERE in_inbox=1 AND is_trash=0 AND is_spam=0
                   ORDER BY last_date DESC LIMIT ?1
                 )
                 SELECT m.id, m.thread_id, m.from_name, m.from_email, m.subject, m.snippet,
                        COALESCE(g.text,b.text,''), COALESCE(g.html,b.html,''), m.otp_code, m.list_unsubscribe,
                        COALESCE(b.body_version,0),
                        EXISTS(SELECT 1 FROM contacts c WHERE c.email=lower(m.from_email) AND c.sent_count>0)
                 FROM recent r
                 JOIN messages m ON m.id=(
                   SELECT id FROM messages WHERE thread_id=r.id AND is_sent=0 AND is_draft=0
                     AND is_spam=0 AND is_trash=0
                   ORDER BY date DESC, rowid DESC LIMIT 1)
                 LEFT JOIN message_bodies b ON b.message_id=m.id
                 LEFT JOIN gmail_message_bodies g ON g.id=b.shared_body_id
                 LEFT JOIN message_triage t ON t.message_id=m.id
                 JOIN accounts a ON a.id=m.account_id
                 WHERE (t.message_id IS NULL
                        OR (t.source IS NOT 'user' AND t.body_version IS NOT COALESCE(b.body_version,0)))
                   AND COALESCE(b.evicted,0)=0
                   AND (?3 IS NULL OR (a.provider!='demo'
                        AND a.decision_baseline_at IS NOT NULL
                        AND m.date>max(?3,a.decision_baseline_at)
                        AND m.date<=CAST(unixepoch('subsec')*1000 AS INTEGER)))
                 ORDER BY r.last_date DESC, m.id DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![TRIAGE_WINDOW, limit, automatic_since], |r| {
                Ok(TriageSource {
                    message_id: r.get(0)?,
                    thread_id: r.get(1)?,
                    from_name: r.get(2)?,
                    from_email: r.get(3)?,
                    subject: r.get(4)?,
                    snippet: r.get(5)?,
                    text: r.get(6)?,
                    html: r.get(7)?,
                    otp_code: r.get(8)?,
                    list_unsubscribe: r.get(9)?,
                    body_version: r.get(10)?,
                    known_correspondent: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
    }

    /// Stores the decision for a message, unless the message is gone or its content changed
    /// while the decision was being made. Returns whether it was stored.
    pub fn store_triage(&self, source: &TriageSource, result: &TriageResult) -> Result<bool, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = guard.unchecked_transaction().map_err(|e| e.to_string())?;
        let current: Option<i64> = tx
            .query_row(
                "SELECT COALESCE(b.body_version,0) FROM messages m
                 LEFT JOIN message_bodies b ON b.message_id=m.id WHERE m.id=?1",
                [&source.message_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if current != Some(source.body_version) {
            return Ok(false);
        }
        let phishing = result
            .phishing
            .map(|signals| serde_json::to_string(&signals))
            .transpose()
            .map_err(|e| e.to_string())?;
        let written = tx.execute(
            "INSERT INTO message_triage(message_id,body_version,source,category,category_p,reply_p,phishing_json,decided_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(message_id) DO UPDATE SET body_version=excluded.body_version,
               source=excluded.source, category=excluded.category, category_p=excluded.category_p,
               reply_p=excluded.reply_p, phishing_json=excluded.phishing_json, decided_at=excluded.decided_at
             WHERE message_triage.source IS NOT 'user'",
            params![
                source.message_id,
                source.body_version,
                result.source,
                result.category,
                result.category_p,
                result.reply_p,
                phishing,
                chrono::Utc::now().timestamp_millis(),
            ],
        )
        .map_err(|e| e.to_string())?;
        if written == 0 {
            return Ok(false);
        }
        refresh_thread_triage(&tx, &source.thread_id)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Files a conversation the way the user says: under `category`, and as needing a reply
    /// or not. The correction is kept on its latest incoming message and the decision model
    /// does not overwrite it. `None` leaves that part as it is. Returns whether anything
    /// was stored (a conversation with no incoming mail has nothing to file).
    pub fn set_thread_triage(
        &self,
        thread_id: &str,
        category: Option<&str>,
        needs_reply: Option<bool>,
    ) -> Result<bool, String> {
        if category.is_some_and(|c| !CATEGORIES.contains(&c)) {
            return Err("未知的邮件分类".into());
        }
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = guard.unchecked_transaction().map_err(|e| e.to_string())?;
        let latest: Option<(String, i64)> = tx
            .query_row(
                "SELECT m.id, COALESCE(b.body_version,0) FROM messages m
                 LEFT JOIN message_bodies b ON b.message_id=m.id
                 WHERE m.thread_id=?1 AND m.is_sent=0 AND m.is_draft=0 AND m.is_spam=0 AND m.is_trash=0
                 ORDER BY m.date DESC, m.rowid DESC LIMIT 1",
                [thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((message_id, body_version)) = latest else {
            return Ok(false);
        };
        let reply_p = needs_reply.map(|yes| if yes { 1.0 } else { 0.0 });
        tx.execute(
            "INSERT INTO message_triage(message_id,body_version,source,category,category_p,reply_p,phishing_json,decided_at)
             VALUES (?1,?2,'user',?3,CASE WHEN ?3 IS NULL THEN NULL ELSE 1.0 END,?4,NULL,?5)
             ON CONFLICT(message_id) DO UPDATE SET source='user',
               category=COALESCE(?3, message_triage.category),
               category_p=CASE WHEN ?3 IS NULL THEN message_triage.category_p ELSE 1.0 END,
               reply_p=CASE WHEN ?4 IS NULL THEN message_triage.reply_p ELSE ?4 END,
               decided_at=excluded.decided_at",
            params![message_id, body_version, category, reply_p, chrono::Utc::now().timestamp_millis()],
        )
        .map_err(|e| e.to_string())?;
        refresh_thread_triage(&tx, thread_id)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn message_triage(&self, message_id: &str) -> Result<Option<MessageTriage>, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT t.source,t.category,t.category_p,t.reply_p,t.phishing_json FROM message_triage t
             JOIN messages m ON m.id=t.message_id LEFT JOIN message_bodies b ON b.message_id=m.id
             WHERE t.message_id=?1 AND t.body_version IS COALESCE(b.body_version,0)",
            [message_id],
            |r| {
                Ok(MessageTriage {
                    source: r.get(0)?,
                    category: r.get(1)?,
                    category_p: r.get(2)?,
                    reply_p: r.get(3)?,
                    phishing: r
                        .get::<_, Option<String>>(4)?
                        .and_then(|json| serde_json::from_str(&json).ok()),
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// How many inbox conversations of each kind there are, for the filter menu:
    /// `(needs a reply, [(category, count)])`.
    pub fn triage_counts(&self, account: Option<&str>) -> Result<(i64, Vec<(String, i64)>), String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let scope = "in_inbox=1 AND is_trash=0 AND is_spam=0 AND snooze_until IS NULL
                     AND (?1 IS NULL OR account_id=?1)";
        let reply: i64 = conn
            .query_row(
                &format!("SELECT count(*) FROM threads WHERE {scope} AND triage_reply>=?2"),
                params![account, REPLY_THRESHOLD],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(&format!(
                "SELECT triage_category, count(*) FROM threads
                 WHERE {scope} AND triage_category IS NOT NULL GROUP BY triage_category"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([account], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        let categories = rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())?;
        Ok((reply, categories))
    }

    /// The decision model settings; the defaults (off) until the user saves any.
    pub fn get_decision_config(&self) -> Result<crate::decision::DecisionConfig, String> {
        let mut cfg = self.read_decision_config()?;
        cfg.has_api_key =
            crate::credentials::load_decision_api_key(&cfg.provider, &cfg.base_url).is_some();
        Ok(cfg)
    }

    pub(crate) fn read_decision_config(&self) -> Result<crate::decision::DecisionConfig, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        let json: Option<String> = conn
            .query_row(
                "SELECT value_json FROM kv_settings WHERE key='decision_config'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(json
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default())
    }

    pub fn save_decision_config(&self, cfg: &crate::decision::DecisionConfig) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        if cfg.enabled {
            let enabled: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM kv_settings WHERE key='decision_config'
                 AND json_valid(value_json) AND json_extract(value_json,'$.enabled')=1)",
                [], |row| row.get(0),
            ).map_err(|e| e.to_string())?;
            if !enabled {
                tx.execute(
                    "INSERT INTO kv_settings(key,value_json) VALUES('decision_auto_since',?1)
                     ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
                    [chrono::Utc::now().timestamp_millis()],
                ).map_err(|e| e.to_string())?;
            }
        }
        let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO kv_settings (key, value_json) VALUES ('decision_config', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            [json],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn decision_auto_since(&self) -> Result<i64, String> {
        let conn = self.quick.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT CAST(value_json AS INTEGER) FROM kv_settings WHERE key='decision_auto_since'",
            [], |row| row.get(0),
        ).map_err(|e| e.to_string())
    }

    /// Forgets every stored decision (the user turned the decision model off for good, or
    /// asked to start over).
    pub fn clear_triage(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "DELETE FROM message_triage;
             UPDATE threads SET triage_category=NULL, triage_reply=NULL
               WHERE triage_category IS NOT NULL OR triage_reply IS NOT NULL;",
        )
        .map_err(|e| e.to_string())
    }
}

/// Repeats, on the conversation, the decision about its latest incoming message. A
/// conversation the user has already answered (its newest message is their own) no longer
/// needs a reply, whatever the model said about the message before it.
pub(super) fn refresh_thread_triage(conn: &Connection, thread_id: &str) -> Result<(), String> {
    let latest_incoming: Option<(Option<String>, Option<f64>)> = conn
        .query_row(
            "SELECT t.category, t.reply_p FROM messages m
             LEFT JOIN message_triage t ON t.message_id=m.id
             WHERE m.thread_id=?1 AND m.is_sent=0 AND m.is_draft=0 AND m.is_spam=0 AND m.is_trash=0
             ORDER BY m.date DESC, m.rowid DESC LIMIT 1",
            [thread_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let answered: bool = conn
        .query_row(
            "SELECT COALESCE((SELECT is_sent FROM messages WHERE thread_id=?1 AND is_draft=0
               ORDER BY date DESC, rowid DESC LIMIT 1), 0)",
            [thread_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let (category, reply) = latest_incoming.unwrap_or((None, None));
    let reply = if answered { None } else { reply };
    conn.execute(
        "UPDATE threads SET triage_category=?2, triage_reply=?3
         WHERE id=?1 AND (triage_category IS NOT ?2 OR triage_reply IS NOT ?3)",
        params![thread_id, category, reply],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
