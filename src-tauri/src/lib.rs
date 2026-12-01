pub mod ai;
pub mod commands;
mod compose_window;
pub mod credentials;
pub mod db;
pub mod decision;
mod desktop_update;
mod http;
pub mod mail;
pub mod models;
#[cfg(test)]
mod perf_tests;
#[cfg(test)]
mod decision_tests;
pub mod privacy;
pub mod providers;
#[cfg(test)]
mod reliability_tests;
pub mod security;
pub mod translate;

use commands::AppState;
use db::Database;
use std::path::Path;
use tauri::{Emitter, Manager};

pub(crate) static DELIVERY_CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// Gives every stored message that has no risk verdict yet its verdict (after an update
/// changed the rules, that is the whole mailbox), 32 messages at a time.
///
/// `announce` makes the window read everything again. It used to run after every batch,
/// which on a large mailbox meant hundreds of full refreshes in a row. It now runs after
/// the first batch, then at most once per `pause`, and once more when the work is done, so
/// the window ends up showing exactly the same verdicts.
pub(crate) fn backfill_security(db: &Database, pause: std::time::Duration, mut announce: impl FnMut()) {
    let mut cursor = String::new();
    let mut announced_at: Option<std::time::Instant> = None;
    let mut unannounced = false;
    loop {
        match db.backfill_security_batch(&cursor) {
            Ok(Some(last)) => cursor = last,
            Ok(None) => break,
            Err(e) => {
                tracing::error!("本地邮件风险检查失败: {e}");
                break;
            }
        }
        if announced_at.is_none_or(|at| at.elapsed() >= pause) {
            announce();
            announced_at = Some(std::time::Instant::now());
            unannounced = false;
        } else {
            unannounced = true;
        }
        std::thread::yield_now();
    }
    if unannounced {
        announce();
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupIssue {
    stage: &'static str,
    detail: String,
    database_path: Option<String>,
}

fn open_startup_database(path: &Path) -> Result<Database, StartupIssue> {
    let failure = |stage, detail| StartupIssue {
        stage,
        detail,
        database_path: Some(path.to_string_lossy().into_owned()),
    };
    let db = Database::open(path).map_err(|e| failure("打开邮件数据库", e))?;
    db.migrate_security_rules_v2_once()
        .and_then(|_| db.ensure_security_ruleset(security::SECURITY_RULESET_VERSION))
        .map_err(|e| failure("升级邮件安全规则", e))?;
    db.recover_deliveries()
        .map_err(|e| failure("恢复发件箱", e))?;
    Ok(db)
}

#[tauri::command]
fn get_startup_issue(app: tauri::AppHandle) -> Option<StartupIssue> {
    app.try_state::<StartupIssue>().map(|issue| issue.inner().clone())
}

pub fn apply_window_theme(app: &tauri::AppHandle, theme: &str) {
    #[cfg(target_os = "macos")]
    {
        let native_theme = match theme {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        };
        for window in app.webview_windows().values() {
            let _ = window.set_theme(native_theme);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, theme);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "waftmail=info".into()),
        )
        .init();

    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .manage(compose_window::ComposeWindows::default())
        .setup(|app| {
            let storage = app.path().app_data_dir()
                .map_err(|e| StartupIssue {
                    stage: "查找本地邮件数据",
                    detail: e.to_string(),
                    database_path: None,
                })
                .and_then(|dir| open_startup_database(&dir.join("waftmail.sqlite")).map(|db| (dir, db)));
            let (data_dir, db) = match storage {
                Ok(storage) => storage,
                Err(issue) => {
                    tracing::error!(stage = issue.stage, detail = %issue.detail, "无法启动邮件数据库");
                    app.manage(issue);
                    return Ok(());
                }
            };
            mail::files::set_staging_dir(data_dir.join("staged-attachments"));
            providers::domain_icon::set_cache_dir(data_dir.join("domain-icons"));
            // Sample mail is only for a mailbox with no real account. Once one exists, the
            // samples go (also for those who added an account before this rule) and never
            // come back; a brand-new install still starts with them.
            if let Err(e) = commands::retire_demo_mailbox(&db, &data_dir.join("attachments")) {
                tracing::error!("移除示例邮箱失败: {e}");
            }
            let _ = db.seed_demo_if_empty();
            let _ = db.ensure_demo_phishing_sample();
            // Some time after launch, drop staged attachment files nothing refers to any more.
            let sweep_db = db.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(45)).await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(referenced) = sweep_db.referenced_staged_ids() {
                        mail::files::sweep_staged(&referenced);
                    }
                })
                .await;
            });
            let delivery_db = db.clone();
            let delivery_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let activity = match desktop_update::begin_activity() {
                        Ok(activity) => activity,
                        Err(_) => {
                            DELIVERY_CHANGED.notified().await;
                            continue;
                        }
                    };
                    match delivery_db.claim_delivery(chrono::Utc::now().timestamp_millis()) {
                        Ok(Some((id, req))) => {
                            // Each message goes out on its own task: one slow server no
                            // longer holds back mail queued for other accounts.
                            let db = delivery_db.clone();
                            let app = delivery_app.clone();
                            tauri::async_runtime::spawn(async move {
                                let _activity = activity;
                                let result = mail::sync::send_message_now(&db, &req)
                                    .await
                                    .unwrap_or_else(|detail| models::SendResponse {
                                        outcome: models::SendOutcome::Failed,
                                        message_id: None,
                                        detail,
                                    });
                                if let Err(e) = db.finish_delivery(&id, &result) {
                                    tracing::error!("保存投递状态失败: {e}");
                                }
                                let _ = app.emit("waftmail://delivery", &result);
                                let _ = app.emit("waftmail://data-changed", ());
                            });
                        }
                        Ok(None) => {
                            drop(activity);
                            match delivery_db.next_delivery_at() {
                                Ok(Some(due)) => {
                                    let delay = due
                                        .saturating_sub(chrono::Utc::now().timestamp_millis())
                                        .max(0) as u64;
                                    let _ = tokio::time::timeout(
                                        std::time::Duration::from_millis(delay),
                                        DELIVERY_CHANGED.notified(),
                                    )
                                    .await;
                                }
                                Ok(None) => DELIVERY_CHANGED.notified().await,
                                Err(e) => {
                                    tracing::error!("读取下次投递时间失败: {e}");
                                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                                }
                            }
                        }
                        Err(e) => {
                            drop(activity);
                            tracing::error!("读取发件箱失败: {e}");
                            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                        }
                    }
                }
            });
            let security_db = db.clone();
            let security_app = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                backfill_security(&security_db, std::time::Duration::from_millis(1500), || {
                    let _ = security_app.emit("waftmail://data-changed", ());
                });
            });

            if let Ok(settings) = db.get_settings() {
                apply_window_theme(app.handle(), &settings.theme);
            }

            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
                let _ = apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, None, None);
            }

            tauri::async_runtime::spawn(mail::sync::background_sync(app.handle().clone(), db.clone()));
            // Mail that arrived while the decision model was off or unreachable is caught up
            // on shortly after launch.
            let (decision_app, decision_db) = (app.handle().clone(), db.clone());
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                decision::schedule(&decision_app, &decision_db);
            });

            app.manage(AppState { db });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_startup_issue,
            compose_window::open_compose_window,
            compose_window::compose_window_draft,
            desktop_update::desktop_update_target,
            desktop_update::reserve_desktop_update,
            desktop_update::release_desktop_update,
            desktop_update::restart_after_update,
            commands::get_decision_config,
            commands::save_decision_config,
            commands::test_decision_connection,
            commands::decision_check_draft,
            commands::get_message_triage,
            commands::get_triage_counts,
            commands::list_provider_presets,
            commands::discover_email_autoconfig,
            commands::get_domain_icon,
            commands::test_imap_connection,
            commands::add_password_account,
            commands::start_oauth_account,
            commands::list_accounts,
            commands::update_account_profile,
            commands::update_account_password,
            commands::review_sync_ops,
            commands::dismiss_review_op,
            commands::account_removal_counts,
            commands::remove_account,
            commands::list_folders,
            commands::update_folder_meta,
            commands::list_threads,
            commands::get_thread_detail,
            commands::get_message_body,
            commands::set_message_spam,
            commands::undo_message_spam,
            commands::mutate_threads,
            commands::mark_folder_read,
            commands::restore_unread,
            commands::sync_account,
            commands::search_messages,
            commands::suggest_contacts,
            commands::send_message,
            commands::allow_image_sender,
            commands::revoke_image_sender,
            commands::list_allowed_image_senders,
            commands::get_settings,
            commands::save_settings,
            commands::get_cache_stats,
            commands::get_cached_security_analysis,
            commands::analyze_email_security,
            commands::verify_sender_domain,
            commands::get_ai_config,
            commands::save_ai_config,
            commands::test_ai_connection,
            commands::ai_generate_reply,
            commands::ai_polish_draft,
            commands::get_translation_config,
            commands::save_translation_config,
            commands::test_translation_config,
            commands::translate_segments,
            commands::clear_translation_cache,
            commands::save_draft,
            commands::stage_attachment,
            commands::queue_delivery,
            commands::edit_local_draft,
            commands::open_attachment,
            commands::open_mail_link,
            commands::preview_mail_link,
            commands::prepare_forward_attachments,
            commands::save_attachment_to_downloads,
            commands::unsubscribe_message,
            commands::export_message_eml,
            commands::get_message_raw_source,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Waft");
}
