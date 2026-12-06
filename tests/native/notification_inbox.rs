use crate::{db::Database, mail::imap, models::ServerConfig};
use std::path::Path;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// An authenticated synthetic IMAP session with a healthy inbox and a separately failing folder.
/// Both the database regression and the desktop acceptance run read through the production IMAP parser.
pub(crate) async fn receive(
    db: &Database, account: &str, messages: usize, other_fails: bool, directory: &Path,
) -> (Database, Result<usize, String>) {
    let last_synced = db.get_account(account).unwrap().unwrap().last_synced_at;
    let tracked = db.track_sync_changes(account).track_inbox_notifications(account, last_synced);
    let (session, server) = session(messages, other_fails).await;
    let config = ServerConfig { imap_host: "127.0.0.1".into(), imap_port: 1, ..Default::default() };
    let result = imap::sync_imap_account(
        Some(session), &tracked, account, "inbox@example.invalid", &config, "fixture", false, directory, |_| {},
    ).await;
    server.await.unwrap();
    (tracked, result)
}

pub(crate) async fn session(messages: usize, other_fails: bool) -> (imap::ImapSession, tokio::task::JoinHandle<()>) {
    let (client, peer) = tokio::io::duplex(64 * 1024);
    let server = tokio::spawn(async move {
        let (reader, mut writer) = tokio::io::split(peer);
        let mut lines = BufReader::new(reader).lines();
        let date = chrono::Utc::now().format("%d-%b-%Y %H:%M:%S +0000").to_string();
        while let Some(line) = lines.next_line().await.unwrap() {
            let (tag, command) = line.split_once(' ').unwrap();
            let mut reply = String::new();
            if command.starts_with("LIST ") {
                reply.push_str("* LIST () \"/\" \"INBOX\"\r\n* LIST () \"/\" \"Other\"\r\n");
            } else if command.starts_with("EXAMINE ") {
                let inbox = command.contains("INBOX");
                if !inbox && other_fails {
                    writer.write_all(format!("{tag} NO Folder offline\r\n").as_bytes()).await.unwrap();
                    continue;
                }
                let count = if inbox { messages } else { 0 };
                reply = format!("* {count} EXISTS\r\n* OK [UIDVALIDITY 7] epoch\r\n* OK [UIDNEXT {}] next\r\n", count + 1);
            } else if command.starts_with("UID FETCH ") && command.contains("BODY.PEEK") {
                for uid in command.split_whitespace().nth(2).unwrap().split(',') {
                    let body = format!("From: Sender <sender@example.invalid>\r\nTo: inbox@example.invalid\r\nSubject: Fixture {uid}\r\nMessage-ID: <fixture-{uid}@example.invalid>\r\n\r\nSynthetic mail {uid}\r\n");
                    reply += &format!("* {uid} FETCH (UID {uid} FLAGS () INTERNALDATE \"{date}\" BODY[] {{{}}}\r\n{body})\r\n", body.len());
                }
            } else if command.starts_with("UID FETCH ") {
                for uid in 1..=messages {
                    reply += &format!("* {uid} FETCH (UID {uid} FLAGS () INTERNALDATE \"{date}\")\r\n");
                }
            } else if command == "LOGOUT" {
                reply.push_str("* BYE logging out\r\n");
            } else {
                assert!(command.starts_with("LOGIN "), "unexpected fixture command: {command}");
            }
            reply += &format!("{tag} OK complete\r\n");
            writer.write_all(reply.as_bytes()).await.unwrap();
            if command == "LOGOUT" { break; }
        }
    });
    let client = async_imap::Client::new(Box::new(client) as imap::BoxedStream);
    let session = client.login("fixture", "fixture").await.map_err(|(error, _)| error).unwrap();
    (session, server)
}
