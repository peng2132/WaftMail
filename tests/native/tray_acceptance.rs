// Included only in the GitHub acceptance build by prepare-tray-test.py.
//
// Puts one synthetic mailbox with one unread inbox message into the app's own database, as
// a sync would, then marks it read, each step when the desktop observer asks for it.
use crate::{
    db::{Database, UpsertMessageInput},
    models::*,
};
use serde_json::json;
use std::{path::Path, time::Duration};
use tauri::{AppHandle, Emitter};

const ACCOUNT: &str = "tray-acceptance";

fn record(dir: &Path, name: &str, value: serde_json::Value) {
    let file = dir.join(format!("{name}.tmp"));
    std::fs::write(&file, value.to_string()).unwrap();
    std::fs::rename(file, dir.join(format!("{name}.json"))).unwrap();
}

fn wait_for(dir: &Path, name: &str) {
    for _ in 0..480 {
        if dir.join(name).exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    panic!("the observer did not ask for {name}");
}

fn mail(folder: &str, unread: bool) -> UpsertMessageInput {
    let provider = format!("{folder}:1:7");
    UpsertMessageInput {
        id: format!("{ACCOUNT}:{provider}"),
        account_id: ACCOUNT.into(),
        folder_id: folder.into(),
        remote_uid: Some(7),
        uid_validity: Some(1),
        provider_msg_id: Some(provider),
        provider_thread_id: None,
        rfc_message_id: "<tray-acceptance@example.invalid>".into(),
        in_reply_to: String::new(),
        reply_to: Vec::new(),
        references_header: String::new(),
        subject: "Synthetic unread mail".into(),
        snippet: "Synthetic unread mail".into(),
        from: Participant { name: "Synthetic sender".into(), email: "sender@example.invalid".into() },
        to: vec![],
        cc: vec![],
        bcc: vec![],
        date: chrono::Utc::now().timestamp_millis(),
        is_unread: unread,
        is_starred: false,
        is_answered: false,
        is_draft: false,
        is_sent: false,
        is_trash: false,
        is_spam: false,
        in_inbox: true,
        html_body: String::new(),
        text_body: "Synthetic unread mail".into(),
        list_unsubscribe: None,
        list_unsubscribe_post: None,
        labels: vec![],
        attachments: vec![],
        local_state: None,
    }
}

pub(crate) fn start(app: AppHandle, db: Database) {
    std::thread::spawn(move || {
        let dir = Path::new(env!("WAFT_TRAY_SMOKE_DIR"));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&app, &db, dir)));
        record(dir, "finished", json!({"ok": result.is_ok()}));
        app.exit(if result.is_ok() { 0 } else { 1 });
    });
}

fn run(app: &AppHandle, db: &Database, dir: &Path) {
    assert!(!tauri::is_dev());
    record(dir, "started", json!({"unread": db.has_unread_inbox().unwrap(), "pid": std::process::id()}));

    wait_for(dir, "add-unread");
    let provider = ProviderKind::CustomImap;
    let account = Account {
        id: ACCOUNT.into(),
        email: "inbox@example.invalid".into(),
        display_name: "Tray acceptance".into(),
        capabilities: crate::providers::presets::capabilities_for(&provider),
        provider,
        auth_method: AuthMethod::Password,
        color: "#0090FF".into(),
        signature: String::new(),
        server_config: ServerConfig { imap_host: "127.0.0.1".into(), imap_port: 1, ..Default::default() },
        needs_reauth: false,
        last_synced_at: None,
        unread_count: 0,
        created_at: 1,
    };
    db.insert_account(&account).unwrap();
    db.ensure_default_folders(ACCOUNT).unwrap();
    let inbox = format!("{ACCOUNT}:inbox");
    db.upsert_message(mail(&inbox, true)).unwrap();
    app.emit("waftmail://data-changed", ()).unwrap();
    record(dir, "unread", json!({"unread": db.has_unread_inbox().unwrap()}));

    wait_for(dir, "mark-read");
    db.upsert_message(mail(&inbox, false)).unwrap();
    app.emit("waftmail://data-changed", ()).unwrap();
    record(dir, "read", json!({"unread": db.has_unread_inbox().unwrap()}));

    wait_for(dir, "add-unread-again");
    db.upsert_message(mail(&inbox, true)).unwrap();
    app.emit("waftmail://data-changed", ()).unwrap();
    record(dir, "unread-again", json!({"unread": db.has_unread_inbox().unwrap()}));

    wait_for(dir, "quit");
}
