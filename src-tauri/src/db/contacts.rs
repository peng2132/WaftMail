use super::Database;
use crate::models::ContactSuggestion;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::borrow::Cow;
use std::collections::BTreeMap;

// Imported entries survive removal of an account and don't count as previous correspondence.
const CONTACT_ROWS: &str = "
    SELECT s.email, COALESCE(NULLIF(s.name,''),h.name,'') name,
           COALESCE(h.sent_count*3+h.received_count,0) score,
           COALESCE(h.last_used_at,0) last_used_at, 1 saved
    FROM address_book s LEFT JOIN contacts h ON h.email=s.email
    UNION ALL
    SELECT h.email,h.name,h.sent_count*3+h.received_count,h.last_used_at,0
    FROM contacts h WHERE NOT EXISTS(SELECT 1 FROM address_book s WHERE s.email=h.email)";

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContactImportSummary {
    pub added: usize,
    pub duplicates: usize,
    pub invalid: usize,
}

fn header_key(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn is_email_column(name: &str) -> bool {
    matches!(
        name,
        "email"
            | "emailaddress"
            | "邮箱"
            | "电子邮件"
            | "电子邮件地址"
            | "電子郵件"
            | "電子郵件地址"
    ) || name
        .strip_prefix("email")
        .and_then(|rest| {
            rest.strip_suffix("value")
                .or_else(|| rest.strip_suffix("address"))
        })
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|c| c.is_ascii_digit()))
}

fn formula_like(value: &str) -> bool {
    value
        .trim_start_matches('\'')
        .trim_start_matches(' ')
        .starts_with(['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'])
}

fn spreadsheet_value(value: &str) -> Cow<'_, str> {
    if formula_like(value) {
        format!("'{value}").into()
    } else {
        value.into()
    }
}

fn read_cell(value: &str) -> &str {
    let value = value.trim();
    value
        .strip_prefix('\'')
        .filter(|rest| formula_like(rest))
        .unwrap_or(value)
}

type ParsedContacts = (BTreeMap<String, String>, ContactImportSummary);

fn read_csv(content: &str) -> Result<ParsedContacts, String> {
    if content.len() > 5 * 1024 * 1024 {
        return Err("联系人 CSV 文件太大".into());
    }
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(content.as_bytes());
    let header: Vec<_> = reader
        .headers()
        .map_err(|_| "无法读取联系人 CSV")?
        .iter()
        .map(header_key)
        .collect();
    let email_columns: Vec<_> = header
        .iter()
        .enumerate()
        .filter_map(|(index, value)| is_email_column(value).then_some(index))
        .collect();
    if email_columns.is_empty() {
        return Err("联系人 CSV 缺少邮箱列".into());
    }
    let position = |keys: &[&str]| header.iter().position(|key| keys.contains(&key.as_str()));
    let display = position(&[
        "name",
        "fullname",
        "displayname",
        "姓名",
        "显示名称",
        "顯示名稱",
        "氏名",
    ]);
    let first = position(&["firstname", "givenname", "名字", "名"]);
    let last = position(&["lastname", "familyname", "姓氏", "姓"]);
    let mut entries = BTreeMap::new();
    let mut stats = ContactImportSummary::default();
    for row in reader.records() {
        let Ok(row) = row else {
            stats.invalid += 1;
            continue;
        };
        let cell = |i: Option<usize>| read_cell(i.and_then(|i| row.get(i)).unwrap_or(""));
        let mut name = cell(display).to_owned();
        if name.is_empty() {
            name = [cell(first), cell(last)].join(" ").trim().to_owned();
        }
        let mut has_address = false;
        for &index in &email_columns {
            let email = cell(Some(index)).to_lowercase();
            if email.is_empty() {
                continue;
            }
            has_address = true;
            if email.len() > 320 || email.parse::<lettre::Address>().is_err() {
                stats.invalid += 1;
            } else {
                match entries.entry(email) {
                    std::collections::btree_map::Entry::Vacant(entry) => {
                        entry.insert(name.chars().take(256).collect());
                    }
                    std::collections::btree_map::Entry::Occupied(_) => stats.duplicates += 1,
                }
            }
        }
        if !has_address {
            stats.invalid += 1;
        }
    }
    Ok((entries, stats))
}

fn count_or_insert(
    conn: &Connection,
    parsed: ParsedContacts,
    import: bool,
) -> Result<ContactImportSummary, String> {
    let (entries, mut stats) = parsed;
    let mut statement = conn
        .prepare(if import {
            "INSERT INTO address_book(email,name) VALUES (?1,?2) ON CONFLICT(email) DO NOTHING"
        } else {
            "SELECT NOT EXISTS(SELECT 1 FROM address_book WHERE email=?1)"
        })
        .map_err(|e| e.to_string())?;
    for (email, name) in entries {
        let added: usize = if import {
            statement
                .execute(params![email, name])
                .map_err(|e| e.to_string())?
        } else {
            usize::from(
                statement
                    .query_row([email], |row| row.get::<_, bool>(0))
                    .map_err(|e| e.to_string())?,
            )
        };
        stats.added += added;
        stats.duplicates += 1 - added;
    }
    Ok(stats)
}

impl Database {
    pub(crate) fn preview_contact_import(
        &self,
        content: &str,
    ) -> Result<ContactImportSummary, String> {
        let parsed = read_csv(content)?;
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        count_or_insert(&conn, parsed, false)
    }

    pub(crate) fn import_contacts_csv(
        &self,
        content: &str,
    ) -> Result<ContactImportSummary, String> {
        let parsed = read_csv(content)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let stats = count_or_insert(&tx, parsed, true)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(stats)
    }

    pub(crate) fn export_contacts_csv(&self) -> Result<Vec<u8>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT name,email FROM ({CONTACT_ROWS}) ORDER BY email"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut writer = csv::WriterBuilder::new()
            .terminator(csv::Terminator::CRLF)
            .from_writer(b"\xef\xbb\xbf".to_vec());
        writer
            .write_record(["Name", "Email"])
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (name, email) = row.map_err(|e| e.to_string())?;
            writer
                .write_record([
                    spreadsheet_value(&name).as_bytes(),
                    spreadsheet_value(&email).as_bytes(),
                ])
                .map_err(|e| e.to_string())?;
        }
        writer.into_inner().map_err(|e| e.to_string())
    }

    pub fn suggest_contacts(&self, query: &str) -> Result<Vec<ContactSuggestion>, String> {
        let conn = self.read.lock().map_err(|e| e.to_string())?;
        let pattern = format!("%{}%", query.trim().to_lowercase());
        let mut stmt = conn
            .prepare_cached(&format!(
                "SELECT email,name,score FROM ({CONTACT_ROWS})
             WHERE lower(email) LIKE ?1 OR lower(name) LIKE ?1
             ORDER BY saved DESC,score DESC,last_used_at DESC LIMIT 12",
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([pattern], |row| {
                Ok(ContactSuggestion {
                    email: row.get(0)?,
                    name: row.get(1)?,
                    score: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }
}
