//! 账号 (`SettingsModal.tsx`'s accounts tab): the mailboxes, each with what can be done to it
//! (重新授权, 更新密码, 立即同步, 编辑邮箱, 移除账号), the changes the server refused
//! (待核对的操作), 添加邮箱账号, the sync range, 本地存储 (`AccountStoragePanel`) and WebDAV
//! account sync (`webdav.rs`).
//!
//! Removing asks first, with what this computer would lose (`account_removal_counts`); the
//! server keeps the mail. Editing saves the alias and group with the settings and the sender
//! name and signature with the account (`edit_account_profile`), each only if nothing changed
//! it meanwhile.

use std::time::Duration;

use gpui::{div, prelude::*, px, AnyElement, Context, Div, Entity, Focusable, FontWeight, Rgba, SharedString, Subscription, Window};
use waftmail_core::models::SyncReviewItem;
use waftmail_core::{LocalStorageInfo, MailboxProfile};

use super::field::{Field, FieldEvent, FieldStyle};
use super::values::format_bytes;
use super::view::card;
use super::WaftApp;
use crate::app::mail::add_account::valid_port;
use crate::app::mail::controls::{icon_button, press_button, Reveal, Size, Variant};
use crate::app::mail::password_form::FormPlace;
use crate::app::mail::probe::probe;
use crate::app::mail::{provider_id, AccountDetails, MailAction};
use crate::app::toast::ToastKind;
use crate::app::MenuAction;
use crate::i18n::Lang;
use crate::widgets::icon;

/// How long a panel takes to open or close in the list (`duration: 0.15`).
const REVEAL: Duration = Duration::from_millis(150);
/// A suggestion's row in 邮箱分组's list (`dropdownRowHeightWithoutLabel`).
const GROUP_ROW: f32 = 20.;
/// Where the list starts under the field's padding box: the 32px field, less its 1px border,
/// and WebKit's 3.75px gap.
const GROUP_TOP: f32 = 34.75;

/// SMTP settings edited inside 编辑邮箱 for password-authenticated accounts.
pub(crate) struct SmtpEditor {
    pub original_receive_only: bool,
    pub original_host: String,
    pub original_port: u16,
    pub original_tls: String,
    pub receive_only: bool,
    pub host: Entity<Field>,
    pub port: Entity<Field>,
    pub tls: String,
    pub error: Option<String>,
    pub verifying: bool,
}

/// 编辑邮箱's fields and what they held when opened (`editOriginal`).
pub(crate) struct ProfileEditor {
    pub account: String,
    pub original: MailboxProfile,
    pub alias: Entity<Field>,
    pub group: Entity<Field>,
    pub name: Entity<Field>,
    pub signature: Entity<Field>,
    pub smtp: Option<SmtpEditor>,
    pub closing: bool,
    /// 邮箱分组's suggestions while they show.
    pub groups: Option<GroupList>,
    _events: Vec<Subscription>,
}

fn default_smtp_for_account(provider: &str, email: &str) -> (String, u16, String) {
    if let Some(preset) = waftmail_core::Core::provider_presets()
        .into_iter()
        .find(|p| provider_id(&p.id) == provider)
    {
        let host = if provider == "netease126"
            && email.trim().to_ascii_lowercase().ends_with("@yeah.net")
            && preset.smtp_host.eq_ignore_ascii_case("smtp.126.com")
        {
            "smtp.yeah.net".to_owned()
        } else {
            preset.smtp_host
        };
        let port = if preset.smtp_port == 0 { 465 } else { preset.smtp_port };
        let tls = if matches!(preset.smtp_tls.as_str(), "tls" | "starttls") {
            preset.smtp_tls
        } else {
            "tls".to_owned()
        };
        if !host.is_empty() {
            return (host, port, tls);
        }
    }
    (String::new(), 465, "tls".to_owned())
}

/// 邮箱分组's `<datalist>` (the groups the mailboxes are in, `mailboxGroups`), as WebKit shows
/// one on macOS: a list under the field, opened by a click in the field or by typing, with the
/// groups starting with what is typed first and then those containing it; ↑/↓ move the
/// highlight (without wrapping, the field unchanged) and Return takes it. Escape is not the
/// list's: it closes the dialog, as in the app.
pub(crate) struct GroupList {
    pub items: Vec<String>,
    pub highlighted: Option<usize>,
}

/// WebKit's `TextFieldInputType::suggestions`: with nothing typed every option; otherwise
/// those starting with the text (ASCII letters in either case), then those containing it.
pub(crate) fn datalist_suggestions(options: &[String], value: &str) -> Vec<String> {
    if value.is_empty() {
        return options.to_vec();
    }
    let fold = |s: &str| s.to_ascii_lowercase();
    let typed = fold(value);
    let (mut starting, mut containing) = (Vec::new(), Vec::new());
    for option in options {
        let folded = fold(option);
        if folded.starts_with(&typed) {
            starting.push(option.clone());
        } else if folded.contains(&typed) {
            containing.push(option.clone());
        }
    }
    starting.extend(containing);
    starting
}

/// 本地存储 (`AccountStoragePanel`).
#[derive(Default)]
pub(crate) struct StoragePanel {
    pub open: bool,
    pub selected: Option<String>,
    pub info: Option<(String, LocalStorageInfo)>,
    /// 清理附件缓存 (`false`) or 清理旧邮件正文 (`true`) waiting for 确认清理.
    pub confirm: Option<bool>,
    pub busy: bool,
}

#[derive(Default)]
pub(crate) struct AccountsPage {
    pub editor: Option<ProfileEditor>,
    pub editor_reveal: Option<Reveal>,
    /// 移除账号's question: the mailbox and what it would discard.
    pub removal: Option<(String, [i64; 3])>,
    pub removing: bool,
    pub profile_saving: bool,
    /// `reviewSyncOps`: changes the server refused, waiting for a decision.
    pub review: Vec<SyncReviewItem>,
    pub storage: StoragePanel,
}

fn bytes(n: u64) -> String {
    format_bytes(i64::try_from(n).unwrap_or(i64::MAX))
}

/// `toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })`.
fn synced_time(ms: i64, lang: Lang) -> String {
    // The same options as the decision test's time, so the same text (Traditional Chinese
    // with its day periods).
    super::decision::clock(ms, lang)
}

/// The name of a review item's change (`op.action`).
fn review_action(action: &str) -> &'static str {
    match action {
        "read" => "设为已读",
        "unread" => "设为未读",
        "star" => "加星标",
        "unstar" => "取消星标",
        "answered" => "已回复",
        "saveSentCopy" => "保存服务器发件副本",
        "archive" => "归档",
        "unarchive" | "notSpam" => "移回收件箱",
        "trash" => "移至废纸篓",
        "spam" => "标为垃圾邮件",
        "move" => "移动",
        _ => "邮件操作",
    }
}

/// `AccountStoragePanel`'s mailboxes: not the samples, not POP3, not Gmail or Outlook signed
/// in with OAuth.
fn storage_eligible(account: &AccountDetails) -> bool {
    account.provider != "demo" && !account.pop3 && !(account.auth_method == "oauth" && matches!(account.provider.as_str(), "gmail" | "outlook"))
}

impl WaftApp {
    /// As the page opens: the accounts read again and the changes waiting for a decision.
    pub(super) fn load_accounts_page(&mut self, cx: &mut Context<Self>) {
        self.load_account_details();
        self.mail.accounts_page.review = match &self.mailbox.core {
            Some(core) => core.review_sync_ops().unwrap_or_else(|e| {
                eprintln!("[waftmail-native] could not read the changes to review: {e}");
                Vec::new()
            }),
            None => Vec::new(),
        };
        if self.mail.accounts_page.storage.open {
            self.load_storage_info(cx);
        }
        self.mount_webdav(cx);
    }

    /// Leaving the page or closing the dialog: its open forms go.
    pub(super) fn leave_accounts_page(&mut self) {
        let page = &mut self.mail.accounts_page;
        page.editor = None;
        page.editor_reveal = None;
        page.removal = None;
        page.storage.confirm = None;
        self.mail.settings_password = None;
        self.mail.settings_password_reveal = Reveal::new(false);
        self.unmount_webdav();
    }

    fn storage_account(&self) -> Option<String> {
        let eligible: Vec<&AccountDetails> = self.mail.details.iter().filter(|a| storage_eligible(a)).collect();
        let selected = self.mail.accounts_page.storage.selected.clone();
        eligible.iter().find(|a| Some(&a.id) == selected.as_ref()).or(eligible.first()).map(|a| a.id.clone())
    }

    /// `localStorageInfo` for the chosen mailbox.
    pub(crate) fn load_storage_info(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.storage_account() else { return };
        let Some(core) = self.mailbox.core.clone() else {
            self.mail.accounts_page.storage.info = Some((id, LocalStorageInfo::default()));
            return;
        };
        match core.local_storage_info(&id) {
            Ok(info) => self.mail.accounts_page.storage.info = Some((id, info)),
            Err(e) => {
                let text = self.lang.diagnostic(e.message());
                self.toast(ToastKind::Error, text, None, cx);
            }
        }
    }

    pub(crate) fn choose_storage_account(&mut self, id: String, cx: &mut Context<Self>) {
        if self.mail.accounts_page.storage.busy {
            return;
        }
        self.mail.accounts_page.storage.confirm = None;
        self.mail.accounts_page.storage.selected = Some(id);
        self.load_storage_info(cx);
        cx.notify();
    }

    /// 确认清理 (`clear`).
    fn clear_storage(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let storage = &self.mail.accounts_page.storage;
        let (Some(bodies), false) = (storage.confirm, storage.busy) else { return };
        let Some(id) = self.storage_account() else { return };
        let Some(core) = self.mail_running() else {
            return self.run_menu_action(MenuAction::Pending("storage cleanup (sample mailbox)"), window, cx);
        };
        self.mail.accounts_page.storage.busy = true;
        cx.notify();
        let task = core.clear_local_storage(&id, bodies);
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |app, _, cx| {
                let lang = app.lang;
                app.mail.accounts_page.storage.busy = false;
                match result {
                    Ok(done) => {
                        app.mail.accounts_page.storage.confirm = None;
                        if done.reclaimed_bytes > 0 {
                            app.toast(ToastKind::Success, lang.tf("已释放 {0} 本地空间", &[&bytes(done.reclaimed_bytes)]), None, cx);
                        } else if done.attachments + done.bodies == 0 {
                            app.toast(ToastKind::Info, lang.t("当前没有可清理的本地副本"), None, cx);
                        } else {
                            app.toast(ToastKind::Success, lang.t("已清理本地内容，数据库空间可供复用"), None, cx);
                        }
                        app.load_storage_info(cx);
                    }
                    Err(e) => app.toast(ToastKind::Error, lang.diagnostic(e.message()), None, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// 移除账号: what would be lost, then the question.
    pub(crate) fn ask_remove_account(&mut self, id: String, cx: &mut Context<Self>) {
        let counts = match &self.mailbox.core {
            Some(core) => core.account_removal_counts(&id).map_err(|e| e.message().to_owned()),
            None => Ok([0, 0, 0]),
        };
        match counts {
            Ok(counts) => self.mail.accounts_page.removal = Some((id, counts)),
            Err(message) => {
                let text = self.lang.diagnostic(&message);
                self.toast(ToastKind::Error, text, None, cx);
            }
        }
        cx.notify();
    }

    /// 确认移除: the mailbox and its local mail go; the server keeps everything.
    pub(crate) fn remove_account_confirmed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((id, _)) = self.mail.accounts_page.removal.clone() else { return };
        if self.mail.accounts_page.removing {
            return;
        }
        let Some(core) = self.mail_running() else {
            return self.run_menu_action(MenuAction::Pending("remove-account (sample mailbox)"), window, cx);
        };
        let email = self.mail.details.iter().find(|a| a.id == id).map(|a| a.email.clone()).unwrap_or_default();
        self.mail.accounts_page.removing = true;
        cx.notify();
        let task = core.remove_account(&id);
        cx.spawn_in(window, async move |this, cx| {
            let result = task.await;
            let _ = this.update_in(cx, |app, window, cx| {
                let lang = app.lang;
                app.mail.accounts_page.removing = false;
                match result {
                    Ok(()) => {
                        app.mail.accounts_page.removal = None;
                        app.refresh_mailbox(None, window, cx);
                        app.load_account_details();
                        app.mail.accounts_page.review.retain(|op| op.account_id != id);
                        app.toast(ToastKind::Success, lang.tf("已移除 {0}", &[&email]), None, cx);
                    }
                    Err(e) => app.toast(ToastKind::Error, lang.diagnostic(e.message()), None, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Opens Settings › 账号 and expands 编辑邮箱 (including SMTP settings) for `account_id`.
    pub(crate) fn open_account_smtp_editor(&mut self, account_id: String, window: &mut Window, cx: &mut Context<Self>) {
        window.activate_window();
        self.open_settings(Some("accounts"), window, cx);
        let already_open = self
            .mail
            .accounts_page
            .editor
            .as_ref()
            .is_some_and(|e| e.account == account_id && !e.closing);
        if !already_open {
            self.toggle_profile_editor(account_id, window, cx);
        }
        cx.notify();
    }

    /// 编辑邮箱: the editor with the mailbox's profile as stored, or closed.
    fn toggle_profile_editor(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let page = &mut self.mail.accounts_page;
        if page.editor.as_ref().is_some_and(|e| e.account == id && !e.closing) {
            return self.close_profile_editor(cx);
        }
        let Some(account) = self.mail.details.iter().find(|a| a.id == id).cloned() else { return };
        let organization = self.settings.values.account_organization.get(&id).cloned().unwrap_or_default();
        let original = MailboxProfile {
            display_name: account.display_name.clone(),
            signature: account.signature.clone(),
            alias: organization.alias.clone(),
            group: organization.group.clone(),
        };
        let t = self.theme();
        let lang = self.lang;
        let style = super::view::field_style(t);
        let small = FieldStyle { size: 12., line_height: 18., ..style };
        let make = |text: &str, placeholder: String, multiline: bool, style: FieldStyle, window: &mut Window, cx: &mut Context<Self>| {
            cx.new(|cx| {
                let mut f = Field::new(placeholder, multiline, style, window, cx);
                f.tab_stop = true;
                f.set_text(text, cx);
                f
            })
        };
        let alias_placeholder = if account.display_name.is_empty() { account.email.clone() } else { account.display_name.clone() };
        let alias = make(&original.alias, alias_placeholder, false, style, window, cx);
        let group = make(&original.group, lang.t("不分组"), false, style, window, cx);
        let name = make(&original.display_name, String::new(), false, style, window, cx);
        let signature = make(&original.signature, lang.t("此致\nAlex Chen"), true, small, window, cx);
        // `maxLength`: 60 for the alias, 40 for the group.
        let limit = |field: &Entity<Field>, max: usize, cx: &mut Context<Self>| {
            cx.subscribe(field, move |_, field, _: &FieldEvent, cx| {
                let text = field.read(cx).text().to_owned();
                if text.chars().count() > max {
                    let cut: String = text.chars().take(max).collect();
                    field.update(cx, |f, cx| f.set_text(&cut, cx));
                }
                cx.notify();
            })
        };
        let mut events = vec![
            limit(&alias, 60, cx),
            limit(&group, 40, cx),
            // Typing shows the matching groups; leaving the field closes them.
            cx.subscribe(&group, |app, _, event: &FieldEvent, cx| match event {
                FieldEvent::Changed => app.show_group_suggestions(cx),
                FieldEvent::Blurred => app.close_group_suggestions(cx),
                _ => {}
            }),
            cx.subscribe(&name, |_, _, _: &FieldEvent, cx| cx.notify()),
            cx.subscribe(&signature, |_, _, _: &FieldEvent, cx| cx.notify()),
        ];
        let smtp = (account.auth_method == "password").then(|| {
            let original_port = account.smtp_port;
            let original_tls = account.smtp_tls.clone();
            let port_text = if original_port > 0 { original_port.to_string() } else { String::new() };
            let tls = if matches!(original_tls.as_str(), "tls" | "starttls") {
                original_tls.clone()
            } else {
                "tls".to_owned()
            };
            let host = make(&account.smtp_host, "smtp.example.com".to_owned(), false, style, window, cx);
            let port = make(&port_text, "465".to_owned(), false, style, window, cx);
            events.push(cx.subscribe(&host, |app, _, event: &FieldEvent, cx| {
                if matches!(event, FieldEvent::Changed) {
                    if let Some(smtp) = app.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                        smtp.error = None;
                    }
                }
                cx.notify();
            }));
            events.push(cx.subscribe(&port, |app, _, event: &FieldEvent, cx| {
                if matches!(event, FieldEvent::Changed) {
                    if let Some(smtp) = app.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                        smtp.error = None;
                    }
                }
                cx.notify();
            }));
            SmtpEditor {
                original_receive_only: account.receive_only,
                original_host: account.smtp_host.clone(),
                original_port,
                original_tls,
                receive_only: account.receive_only,
                host,
                port,
                tls,
                error: None,
                verifying: false,
            }
        });
        let page = &mut self.mail.accounts_page;
        page.editor = Some(ProfileEditor { account: id, original, alias, group, name, signature, smtp, closing: false, groups: None, _events: events });
        let mut reveal = Reveal::new(false);
        reveal.set(true);
        page.editor_reveal = Some(reveal);
        cx.notify();
    }

    fn toggle_editor_receive_only(&mut self, cx: &mut Context<Self>) {
        if self.mail.accounts_page.profile_saving {
            return;
        }
        let Some(account_id) = self.mail.accounts_page.editor.as_ref().filter(|e| !e.closing).map(|e| e.account.clone()) else { return };
        let Some(account) = self.mail.details.iter().find(|a| a.id == account_id).cloned() else { return };
        let Some(smtp) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) else { return };
        let next = !smtp.receive_only;
        smtp.receive_only = next;
        smtp.error = None;
        if !next && smtp.host.read(cx).text().trim().is_empty() {
            let (default_host, default_port, default_tls) = default_smtp_for_account(&account.provider, &account.email);
            let host_field = smtp.host.clone();
            let port_field = smtp.port.clone();
            smtp.tls = default_tls;
            host_field.update(cx, |f, cx| f.set_text(&default_host, cx));
            port_field.update(cx, |f, cx| f.set_text(&default_port.to_string(), cx));
        }
        cx.notify();
    }

    fn set_editor_smtp_tls(&mut self, tls: &'static str, cx: &mut Context<Self>) {
        if self.mail.accounts_page.profile_saving {
            return;
        }
        if let Some(smtp) = self.mail.accounts_page.editor.as_mut().filter(|e| !e.closing).and_then(|e| e.smtp.as_mut()) {
            smtp.tls = tls.to_owned();
            smtp.error = None;
            cx.notify();
        }
    }

    /// The groups the mailboxes are in, as the datalist lists them (`mailboxGroups`, without
    /// the ungrouped).
    fn group_options(&self) -> Vec<String> {
        crate::app::sidebar::mailbox_groups(&self.mailbox.accounts).into_iter().map(|(g, _)| g).filter(|g| !g.is_empty()).collect()
    }

    /// 邮箱分组's suggestions for what the field holds, none highlighted; closed if none match.
    pub(crate) fn show_group_suggestions(&mut self, cx: &mut Context<Self>) {
        let options = self.group_options();
        let Some(editor) = self.mail.accounts_page.editor.as_mut().filter(|e| !e.closing) else { return };
        let items = datalist_suggestions(&options, editor.group.read(cx).text());
        editor.groups = (!items.is_empty()).then_some(GroupList { items, highlighted: None });
        cx.notify();
    }

    fn close_group_suggestions(&mut self, cx: &mut Context<Self>) {
        if let Some(editor) = self.mail.accounts_page.editor.as_mut() {
            if editor.groups.take().is_some() {
                cx.notify();
            }
        }
    }

    /// ↑, ↓ and Return while the suggestions show; whether the key was theirs.
    pub(crate) fn group_suggestions_key(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(list) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.groups.as_mut()) else { return false };
        let last = list.items.len().saturating_sub(1);
        match key {
            "down" => list.highlighted = Some(list.highlighted.map_or(0, |i| (i + 1).min(last))),
            "up" => list.highlighted = Some(list.highlighted.map_or(last, |i| i.saturating_sub(1))),
            "enter" => {
                let Some(value) = list.highlighted.and_then(|i| list.items.get(i)).cloned() else { return false };
                self.choose_group(value, window, cx);
            }
            _ => return false,
        }
        cx.notify();
        true
    }

    /// A suggestion taken: the field holds it, the caret after it, and the list closes.
    fn choose_group(&mut self, value: String, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(editor) = self.mail.accounts_page.editor.as_mut() else { return };
        editor.groups = None;
        editor.group.update(cx, |f, cx| {
            f.set_text(&value, cx);
            f.move_to_end(cx);
        });
        cx.notify();
    }

    /// The suggestions under 邮箱分组 (`WebDataListSuggestionsDropdownMac`): as wide as the
    /// field, 3.75px under it (its window snapped to whole pixels there), 20px rows inside 4px
    /// of padding, 13px system text 8px in, the highlighted row in the selection blue; the
    /// menu material and the window's shadow, as measured in the app's WebKit capture.
    fn group_suggestions(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let list = self.mail.accounts_page.editor.as_ref().filter(|e| !e.closing)?.groups.as_ref()?;
        let t = self.theme();
        let dark = t.dark;
        let rows = list.items.iter().enumerate().map(|(ix, item)| {
            let lit = list.highlighted == Some(ix);
            let value = item.clone();
            div()
                .id(("group-suggestion", ix))
                .h(px(GROUP_ROW))
                .flex()
                .items_center()
                .pl(px(8.))
                .pr(px(8.))
                .rounded(px(4.))
                .text_size(px(13.))
                .line_height(px(GROUP_ROW))
                .whitespace_nowrap()
                .overflow_hidden()
                .text_color(if lit || dark { gpui::white() } else { gpui::black() })
                .when(lit, |d| d.bg(if dark { gpui::rgb(0x0059d1) } else { gpui::rgb(0x0064e1) }))
                // AppKit's cell puts the text 2.5px above the row's middle.
                .child(div().relative().top(px(-2.5)).child(item.clone()))
                .children(probe(format!("group-suggestion-{ix}")))
                .on_mouse_down(gpui::MouseButton::Left, cx.listener(move |app, _, window, cx| {
                    cx.stop_propagation();
                    app.choose_group(value.clone(), window, cx);
                }))
        });
        // Measured in WebKit's suggestions window (macOS 27, light): a #FAFAFA menu with a white
        // hairline inside its top and bottom edges, a darker hairline outside its sides and
        // bottom (none above), and a soft shadow that falls below it.
        let bg = if dark { gpui::rgb(0x2a2a2c) } else { gpui::rgb(0xfafafa) };
        let edge = gpui::hsla(0., 0., 0., if dark { 0.5 } else { 0.24 });
        let highlight = gpui::hsla(0., 0., 1., if dark { 0.08 } else { 1. });
        let shadow = vec![
            // The hairline under it, over the shadow (darker than the sides' border).
            gpui::BoxShadow { color: gpui::hsla(0., 0., 0., if dark { 0.45 } else { 0.2 }), offset: gpui::point(px(0.), px(1.)), blur_radius: px(0.), spread_radius: px(0.), inset: false },
            // Pulled in at the top so none of it shows above the list (WebKit's has none there).
            gpui::BoxShadow { color: gpui::hsla(0., 0., 0., 0.18), offset: gpui::point(px(0.), px(7.)), blur_radius: px(5.), spread_radius: px(-2.), inset: false },
            gpui::BoxShadow { color: highlight, offset: gpui::point(px(0.), px(1.)), blur_radius: px(0.), spread_radius: px(0.), inset: true },
            gpui::BoxShadow { color: highlight, offset: gpui::point(px(0.), px(-1.)), blur_radius: px(0.), spread_radius: px(0.), inset: true },
        ];
        Some(
            gpui::deferred(
                div()
                    .id("group-suggestions")
                    .absolute()
                    .top(px(GROUP_TOP))
                    .left(px(-2.))
                    .right(px(-2.))
                    .border_l_1()
                    .border_r_1()
                    .border_color(edge)
                    .py(px(4.))
                    .rounded(px(8.))
                    .bg(bg)
                    .shadow(shadow)
                    .occlude()
                    .flex()
                    .flex_col()
                    .children(rows),
            )
            // Over the Settings dialog (2), as WebKit's own suggestions window is over the page.
            .with_priority(3)
            .into_any_element(),
        )
    }

    fn close_profile_editor(&mut self, cx: &mut Context<Self>) {
        let page = &mut self.mail.accounts_page;
        let Some(editor) = page.editor.as_mut().filter(|e| !e.closing) else { return };
        editor.closing = true;
        let alias = editor.alias.clone();
        if let Some(reveal) = page.editor_reveal.as_mut() {
            reveal.set(false);
        }
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(REVEAL).await;
            let _ = this.update(cx, |app, cx| {
                let page = &mut app.mail.accounts_page;
                if page.editor.as_ref().is_some_and(|e| e.closing && e.alias == alias) {
                    page.editor = None;
                    page.editor_reveal = None;
                    cx.notify();
                }
            });
        })
        .detach();
        cx.notify();
    }

    /// 保存资料: what changed saved, each field from what the editor opened with.
    fn save_profile(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let page = &self.mail.accounts_page;
        let Some(editor) = page.editor.as_ref().filter(|e| !e.closing) else { return };
        if page.profile_saving {
            return;
        }
        let Some(account) = self.mail.details.iter().find(|a| a.id == editor.account).cloned() else { return };
        let original = editor.original.clone();
        let (alias, group, name, signature) = (
            editor.alias.read(cx).text().to_owned(),
            editor.group.read(cx).text().to_owned(),
            editor.name.read(cx).text().to_owned(),
            editor.signature.read(cx).text().to_owned(),
        );
        let updated = MailboxProfile {
            display_name: if name == original.display_name {
                original.display_name.clone()
            } else if name.trim().is_empty() {
                account.email.clone()
            } else {
                name.trim().to_owned()
            },
            signature,
            alias: if alias == original.alias { original.alias.clone() } else { alias.trim().to_owned() },
            group: if group == original.group { original.group.clone() } else { group.trim().to_owned() },
        };
        let profile_changed = updated != original;
        let smtp_update = editor.smtp.as_ref().and_then(|smtp| {
            let receive_only = smtp.receive_only;
            let host = smtp.host.read(cx).text().trim().to_owned();
            let port_text = smtp.port.read(cx).text().trim().to_owned();
            let tls = smtp.tls.clone();
            let changed = if receive_only != smtp.original_receive_only {
                true
            } else if receive_only {
                false
            } else {
                let port = port_text.parse::<u16>().unwrap_or(0);
                host != smtp.original_host || port != smtp.original_port || tls != smtp.original_tls
            };
            changed.then_some((receive_only, host, port_text, tls))
        });
        if let Some((false, ref host, ref port_text, _)) = smtp_update {
            if host.is_empty() || !valid_port(port_text) {
                if let Some(smtp) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                    smtp.error = Some("请填写有效的 SMTP 发信服务器和端口".to_owned());
                }
                cx.notify();
                return;
            }
        }
        let id = account.id.clone();
        let Some(core) = self.mailbox.core.clone() else {
            // Sample mode: kept for the run.
            if let Some((receive_only, _, _, _)) = smtp_update {
                if receive_only {
                    self.mail.sample_servers.receive_only.insert(id.clone());
                } else {
                    self.mail.sample_servers.receive_only.remove(&id);
                }
            }
            self.settings.sample_profiles.insert(
                id.clone(),
                waftmail_core::AccountProfile { display_name: updated.display_name.clone(), signature: updated.signature.clone() },
            );
            let organization = waftmail_core::models::AccountOrganization { alias: updated.alias.clone(), group: updated.group.clone() };
            if organization == Default::default() {
                self.settings.values.account_organization.remove(&id);
            } else {
                self.settings.values.account_organization.insert(id.clone(), organization);
            }
            if let Some(a) = self.mailbox.accounts.iter_mut().find(|a| a.id == id) {
                a.display_name = updated.display_name.clone();
                a.alias = updated.alias.clone();
                a.group = updated.group.clone();
            }
            self.refresh_compose_accounts(cx);
            return self.profile_saved(Ok(()), false, window, cx);
        };
        if let Some((receive_only, host, port_text, tls)) = smtp_update {
            let port = if receive_only { 0 } else { port_text.parse::<u16>().unwrap_or(0) };
            self.mail.accounts_page.profile_saving = true;
            if let Some(smtp) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                smtp.error = None;
                smtp.verifying = !receive_only;
            }
            cx.notify();
            let smtp_task = core.update_account_smtp(&id, receive_only, &host, port, &tls);
            cx.spawn_in(window, async move |this, cx| {
                let smtp_result = smtp_task.await;
                match smtp_result {
                    Ok(saved_account) => {
                        let profile_result = if profile_changed {
                            let core = core.clone();
                            let id = id.clone();
                            cx.background_spawn(crate::app::saves::guarded(async move {
                                core.edit_mailbox_profile(&id, &original, &updated).map_err(|e| e.message().to_owned())
                            }))
                            .await
                        } else {
                            Ok(())
                        };
                        let _ = this.update_in(cx, |app, window, cx| {
                            if let Some(smtp) = app.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                                smtp.verifying = false;
                                smtp.original_receive_only = saved_account.server_config.receive_only;
                                smtp.original_host = saved_account.server_config.smtp_host.clone();
                                smtp.original_port = saved_account.server_config.smtp_port;
                                smtp.original_tls = saved_account.server_config.smtp_tls.clone();
                            }
                            if profile_result.is_err() {
                                app.load_account_details();
                                app.refresh_compose_accounts(cx);
                            }
                            app.profile_saved(profile_result, false, window, cx);
                        });
                    }
                    Err(err) => {
                        let message = err.message().to_owned();
                        let _ = this.update_in(cx, |app, window, cx| {
                            app.profile_saved(Err(message), true, window, cx);
                        });
                    }
                }
            })
            .detach();
            return;
        }
        // Saved through the app's own database writer, off the window's thread.
        self.mail.accounts_page.profile_saving = true;
        cx.notify();
        let task = cx.background_spawn(crate::app::saves::guarded(async move { core.edit_mailbox_profile(&id, &original, &updated).map_err(|e| e.message().to_owned()) }));
        cx.spawn_in(window, async move |this, cx| {
            let saved = task.await;
            let _ = this.update_in(cx, |app, window, cx| app.profile_saved(saved, false, window, cx));
        })
        .detach();
    }

    fn profile_saved(&mut self, saved: Result<(), String>, smtp_error: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.mail.accounts_page.profile_saving = false;
        if let Some(smtp) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
            smtp.verifying = false;
        }
        let lang = self.lang;
        match saved {
            Ok(()) => {
                if let Some(core) = self.mailbox.core.clone() {
                    // `refreshSyncedAccountSettings` (the alias and group live there), then
                    // `refreshAll`.
                    if let Ok(values) = core.settings() {
                        self.settings.values = values;
                    }
                    self.refresh_mailbox(None, window, cx);
                }
                self.load_account_details();
                self.refresh_compose_accounts(cx);
                self.close_profile_editor(cx);
                self.toast(ToastKind::Success, lang.t("已保存"), None, cx);
            }
            Err(message) => {
                if smtp_error {
                    if let Some(smtp) = self.mail.accounts_page.editor.as_mut().and_then(|e| e.smtp.as_mut()) {
                        smtp.error = Some(message.clone());
                    }
                }
                self.toast(ToastKind::Error, lang.diagnostic(&message), None, cx);
            }
        }
        cx.notify();
    }

    /// 重新提交 (`retryReviewFlag`) or 采用服务器状态 (`dismissReviewOp`, then 立即同步).
    fn resolve_review(&mut self, op_id: String, account_id: String, retry: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(core) = self.mailbox.core.clone() else { return };
        let id = op_id.clone();
        let task = cx.background_spawn(crate::app::saves::guarded(async move {
            if retry { core.retry_review_flag(&id) } else { core.dismiss_review_op(&id) }.map_err(|e| e.message().to_owned())
        }));
        cx.spawn_in(window, async move |this, cx| {
            let done = task.await;
            let _ = this.update_in(cx, |app, window, cx| {
                match done {
                    Ok(()) => {
                        app.mail.accounts_page.review.retain(|item| item.id != op_id);
                        if !retry {
                            app.run_mail_action(MailAction::SyncNow(Some(account_id)), window, cx);
                        }
                    }
                    Err(message) => {
                        let text = app.lang.diagnostic(&message);
                        app.toast(ToastKind::Error, text, None, cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// `--demo settings-accounts-…` (ui-reference's `openAccountDemo`): 账号 with Alex Chen's
    /// 编辑邮箱 or 移除账号, Lumen's 更新密码, or 本地存储's 管理 clicked; the motion over.
    /// `-receive-only`: Lumen receives only; `-password-receive-only`: it also never synced and
    /// lost its password, and its 更新密码 is clicked.
    pub(super) fn accounts_demo(&mut self, demo: &str, window: &mut Window, cx: &mut Context<Self>) {
        let password = self.mailbox.accounts.iter().find(|a| a.auth_method == "password").map(|a| a.id.clone()).unwrap_or_default();
        if let Some(rest) = demo.strip_suffix("-receive-only") {
            self.receive_only_sample(&password, rest == "accounts-password");
        }
        let demo = demo.strip_suffix("-receive-only").unwrap_or(demo);
        self.open_settings(Some("accounts"), window, cx);
        let first = self.mail.details.first().map(|a| a.id.clone()).unwrap_or_default();
        let password = self.mail.details.iter().find(|a| a.auth_method == "password").map(|a| a.id.clone()).unwrap_or_default();
        match demo {
            "accounts-edit" => {
                self.toggle_profile_editor(first, window, cx);
                if let Some(reveal) = self.mail.accounts_page.editor_reveal.as_mut() {
                    reveal.settle();
                }
            }
            "accounts-remove" => self.ask_remove_account(first, cx),
            "accounts-password" => {
                self.toggle_password_form(FormPlace::Settings, &password, window, cx);
                self.mail.settings_password_reveal.settle();
                // The field takes the focus as it opens (`autoFocus`), as in the app.
            }
            "accounts-storage" => {
                self.mail.accounts_page.storage.open = true;
                self.load_storage_info(cx);
            }
            // 编辑邮箱 with each mailbox in a group (the app's demo's DEMO_GROUPS): 邮箱分组
            // clicked, emptied (both groups suggested), then "工" typed and ↓ (one, highlighted).
            "accounts-groups" | "accounts-groups-typed" => {
                for (id, group) in [("acct-personal", "个人"), ("acct-work", "工作")] {
                    self.settings.values.account_organization.entry(id.to_owned()).or_default().group = group.to_owned();
                    if let Some(account) = self.mailbox.accounts.iter_mut().find(|a| a.id == id) {
                        account.group = group.to_owned();
                    }
                }
                self.toggle_profile_editor(first, window, cx);
                if let Some(reveal) = self.mail.accounts_page.editor_reveal.as_mut() {
                    reveal.settle();
                }
                let Some(group) = self.mail.accounts_page.editor.as_ref().map(|e| e.group.clone()) else { return };
                window.focus(&group.focus_handle(cx), cx);
                let typed = if demo.ends_with("-typed") { "工" } else { "" };
                group.update(cx, |f, cx| {
                    f.set_text(typed, cx);
                    f.move_to_end(cx);
                });
                self.show_group_suggestions(cx);
                if !typed.is_empty() {
                    self.group_suggestions_key("down", window, cx);
                }
            }
            _ => {}
        }
        cx.notify();
    }

    // ------------------------------------------------------------------ drawing

    pub(super) fn accounts_page(&self, measuring: bool, window: &Window, cx: &mut Context<Self>) -> Vec<Div> {
        let t = self.theme();
        let p = self.settings_palette();
        let lang = self.lang;
        let rows: Vec<Option<AnyElement>> =
            self.mail.details.iter().map(|account| Some(self.account_row(account, measuring, window, cx))).collect();
        let mut cards = Vec::new();
        if !rows.is_empty() {
            cards.push(card(t, p, rows));
        }
        cards.push(
            div().flex().child(
                press_button(
                    t,
                    "settings-add-account",
                    lang.t("添加邮箱账号"),
                    Some(icon("plus", 14., t.ink).into_any_element()),
                    Variant::Subtle,
                    Size::Sm,
                    true,
                    Some(14.),
                    false,
                )
                .children(probe("settings-add-account"))
                .on_click(cx.listener(|app, _, window, cx| app.run_mail_action(MailAction::OpenAddAccount, window, cx))),
            ),
        );
        let saved = self.settings.values.sync_window_days;
        let choices: Vec<(String, String)> = crate::app::mail::add_account::sync_range_choices(saved)
            .into_iter()
            .map(|(v, l)| (v, crate::app::mail::add_account::sync_range_label(lang, &l)))
            .collect();
        cards.push(card(
            t,
            p,
            vec![Some(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(16.))
                    .px(px(16.))
                    .py(px(10.))
                    .min_h(px(46.))
                    .child(div().flex_1().min_w_0().child(super::view::row_text(
                        t,
                        lang.t("同步邮件范围"),
                        Some(lang.t("只下载这段时间内收到的邮件，已下载的邮件会保留")),
                    )))
                    .child(self.select_box("sync-range", choices, &crate::app::mail::add_account::sync_range_value(saved), window, cx))
                    .into_any_element(),
            )],
        ));
        if let Some(storage) = self.storage_panel(window, cx) {
            cards.push(storage);
        }
        // WebDAV 同步 (`WebDavSettings`, webdav.rs).
        cards.push(self.webdav_card(measuring, window, cx));
        cards
    }

    fn account_row(&self, account: &AccountDetails, measuring: bool, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme();
        let p = self.settings_palette();
        let lang = self.lang;
        let page = &self.mail.accounts_page;
        let organization = self.settings.values.account_organization.get(&account.id).cloned().unwrap_or_default();
        let name = if organization.alias.is_empty() {
            self.mail.visible_name(&account.id, &account.email, &account.display_name).to_owned()
        } else {
            organization.alias.clone()
        };
        let address = self.mail.visible_address(&account.id, &account.email);
        let id = account.id.clone();
        let badge = |text: String, bg: Rgba, color: Rgba, weight: FontWeight| {
            div()
                .flex_none()
                .rounded(px(4.))
                .bg(bg)
                .px(px(6.))
                .py(px(2.))
                .text_size(px(10.))
                .line_height(px(15.))
                .font_weight(weight)
                .text_color(color)
                .child(text)
        };
        let group = (!organization.group.is_empty()).then(|| {
            badge(organization.group.clone(), t.wash, t.ink_3, FontWeight::NORMAL).max_w(gpui::relative(0.45)).truncate()
        });
        // 仅收信: plain text after the group (`shrink-0 text-[11px] text-ink-3`).
        let receive_only = account.receive_only.then(|| {
            div()
                .relative()
                .flex_none()
                .text_size(px(11.))
                .line_height(px(16.5))
                .text_color(t.ink_3)
                .child(lang.t("仅收信"))
                .children(probe(format!("account-receive-only-{}", account.id)))
        });
        let reauth = account.needs_reauth.then(|| {
            badge(
                lang.t(if account.auth_method == "password" { "需更新密码" } else { "需重新授权" }),
                Rgba { r: 217. / 255., g: 119. / 255., b: 6. / 255., a: 0.14 },
                t.amber,
                FontWeight::MEDIUM,
            )
        });
        let synced = account.last_synced_at.map(|ms| lang.tf(" · 同步于 {0}", &[&synced_time(ms, lang)])).unwrap_or_default();
        let ids = |name: &str| SharedString::from(format!("{name}-{}", account.id));
        let mut buttons = div().flex().items_center().gap(px(2.)).flex_none();
        if account.auth_method == "oauth" && account.needs_reauth {
            let waiting = self.mail.reauthorizing_id().as_deref() == Some(account.id.as_str());
            let busy = self.mail.reauthorizing_id().is_some();
            let id = id.clone();
            buttons = buttons.child(
                icon_button(t, ids("reauthorize"), "key-round", 14., lang.t(if waiting { "等待浏览器授权" } else { "重新授权" }), false, None, busy)
                    .when(!busy, |d| d.on_click(cx.listener(move |app, _, window, cx| app.run_mail_action(MailAction::Reauthorize(id.clone()), window, cx)))),
            );
        }
        if account.auth_method == "password" {
            let id = id.clone();
            let tint = account.needs_reauth.then_some(t.amber);
            buttons = buttons.child(
                icon_button(t, ids("password"), "key-round", 14., lang.t("更新密码"), false, tint, false)
                    .on_click(cx.listener(move |app, _, window, cx| app.toggle_password_form(FormPlace::Settings, &id, window, cx))),
            );
        }
        {
            let id = id.clone();
            buttons = buttons.child(
                icon_button(t, ids("sync"), "refresh-cw", 14., lang.t("立即同步"), false, None, false)
                    .on_click(cx.listener(move |app, _, window, cx| app.run_mail_action(MailAction::SyncNow(Some(id.clone())), window, cx))),
            );
        }
        {
            let id = id.clone();
            let saving = page.profile_saving;
            buttons = buttons.child(
                icon_button(t, ids("edit"), "pencil", 14., lang.t("编辑邮箱"), false, None, saving)
                    .children(probe(format!("account-edit-{id}")))
                    .when(!saving, |d| d.on_click(cx.listener(move |app, _, window, cx| app.toggle_profile_editor(id.clone(), window, cx)))),
            );
        }
        {
            let id = id.clone();
            buttons = buttons.child(
                icon_button(t, ids("remove"), "trash2", 14., lang.t("移除账号"), true, None, false)
                    .on_click(cx.listener(move |app, _, _, cx| app.ask_remove_account(id.clone(), cx))),
            );
        }
        let header = div()
            .flex()
            .items_center()
            .justify_between()
            .gap(px(8.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .min_w_0()
                    .child(
                        div()
                            .size(px(32.))
                            .flex_none()
                            .rounded(px(9.))
                            .bg(p.bg)
                            .border_1()
                            .border_color(t.border_subtle)
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(crate::compose::mailbox_icon(&account.provider, &account.email, &account.color, 19., t)),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.))
                                    .child(
                                        div()
                                            .min_w_0()
                                            .truncate()
                                            .text_size(px(13.))
                                            .line_height(px(19.5))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(t.ink)
                                            .child(name),
                                    )
                                    .children(group)
                                    .children(receive_only)
                                    .children(reauth),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(11.5))
                                    .line_height(px(17.25))
                                    .text_color(t.ink_3)
                                    .child(format!("{address}{synced}")),
                            ),
                    ),
            )
            .child(buttons);
        let box_ = || div().rounded(px(8.)).border_1().border_color(t.border_subtle).p(px(12.)).text_size(px(14.)).line_height(px(20.));
        let reviews = page.review.iter().filter(|op| op.account_id == account.id).map(|op| {
            let retry = op.retryable.then(|| {
                let (op_id, account_id) = (op.id.clone(), op.account_id.clone());
                press_button(t, SharedString::from(format!("review-retry-{op_id}")), lang.t("重新提交"), None, Variant::Ghost, Size::Sm, false, None, false)
                    .children(probe(format!("review-retry-{op_id}")))
                    .on_click(cx.listener(move |app, _, window, cx| app.resolve_review(op_id.clone(), account_id.clone(), true, window, cx)))
            });
            let dismiss = {
                let (op_id, account_id) = (op.id.clone(), op.account_id.clone());
                press_button(t, SharedString::from(format!("review-dismiss-{op_id}")), lang.t("采用服务器状态"), None, Variant::Ghost, Size::Sm, false, None, false)
                    .children(probe(format!("review-dismiss-{op_id}")))
                    .on_click(cx.listener(move |app, _, window, cx| app.resolve_review(op_id.clone(), account_id.clone(), false, window, cx)))
            };
            box_()
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(lang.tf("{0} · 待核对的操作：{1}", &[&op.subject, &lang.t(review_action(&op.action))]))
                .child(lang.diagnostic(&op.reason))
                .child(div().flex().flex_wrap().gap(px(8.)).children(retry).child(dismiss))
        });
        let reviews: Vec<Div> = reviews.collect();
        let password = (account.auth_method == "password")
            .then(|| self.render_password_form(FormPlace::Settings, account, measuring, cx))
            .flatten();
        let removal = page.removal.as_ref().filter(|(rid, _)| *rid == account.id).map(|(_, counts)| {
            let removing = page.removing;
            box_()
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(lang.tf(
                    "移除 {0} 将清除本机缓存，包括 {1} 封草稿、{2} 封待处理投递和 {3} 项同步任务。",
                    &[&account.email, &counts[0].to_string(), &counts[1].to_string(), &counts[2].to_string()],
                ))
                .child(
                    div()
                        .flex()
                        .gap(px(8.))
                        .child(
                            press_button(t, "removal-keep", lang.t("保留账号"), None, Variant::Ghost, Size::Sm, false, None, removing).when(!removing, |d| {
                                d.on_click(cx.listener(|app, _, _, cx| {
                                    app.mail.accounts_page.removal = None;
                                    cx.notify();
                                }))
                            }),
                        )
                        .child(
                            press_button(t, "removal-confirm", lang.t("确认移除"), None, Variant::Danger, Size::Sm, false, None, removing)
                                .when(!removing, |d| d.on_click(cx.listener(|app, _, window, cx| app.remove_account_confirmed(window, cx)))),
                        ),
                )
        });
        let editor = self.profile_editor(account, measuring, window, cx);
        div()
            .px(px(16.))
            .py(px(12.))
            .flex()
            .flex_col()
            .gap(px(10.))
            .child(header)
            .children(reviews)
            .children(password)
            .children(removal)
            .children(editor)
            .into_any_element()
    }

    fn profile_editor(&self, account: &AccountDetails, measuring: bool, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let page = &self.mail.accounts_page;
        let editor = page.editor.as_ref().filter(|e| e.account == account.id)?;
        let reveal = page.editor_reveal.as_ref()?;
        let t = self.theme();
        let p = self.settings_palette();
        let lang = self.lang;
        let label = |text: String| div().text_size(px(11.)).line_height(px(16.5)).text_color(t.ink_3).child(text);
        let line_label = |text: String| div().h(px(24.)).pt(px(6.)).child(label(text));
        let boxed = |field: &Entity<Field>, height: f32, multiline: bool, cx: &mut Context<Self>| {
            let focused = field.read(cx).is_focused(window);
            div()
                .relative()
                .w_full()
                .h(px(height))
                .rounded(px(8.))
                .border_1()
                .border_color(if focused { t.accent } else { t.border })
                .bg(p.bg)
                .px(px(10.))
                .when(!multiline, |d| d.flex().items_center())
                .when(multiline, |d| d.py(px(6.)))
                .when(!measuring, |d| d.child(div().w_full().child(field.clone())))
        };
        let saving = page.profile_saving;
        let verifying_smtp = editor.smtp.as_ref().is_some_and(|s| s.verifying);
        let smtp_section = editor.smtp.as_ref().map(|smtp| {
            let receive_only = smtp.receive_only;
            let tls = smtp.tls.as_str();
            let seg_btn = |id: &'static str, probe_id: &'static str, text: &'static str, value: &'static str, active: bool, cx: &mut Context<Self>| {
                div()
                    .id(id)
                    .h(px(28.))
                    .px(px(8.))
                    .rounded(px(6.))
                    .border_1()
                    .border_color(if active { t.accent } else { t.border })
                    .bg(if active { t.accent } else { p.bg })
                    .text_color(if active { gpui::white().into() } else { t.ink_2 })
                    .text_size(px(11.5))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .when(saving, |d| d.opacity(0.5))
                    .child(text)
                    .children(probe(probe_id))
                    .when(!saving, |d| {
                        d.on_click(cx.listener(move |app, _, _, cx| app.set_editor_smtp_tls(value, cx)))
                    })
            };
            div()
                .pt(px(10.))
                .border_t_1()
                .border_color(t.border_subtle)
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(div().text_size(px(11.5)).line_height(px(17.)).font_weight(FontWeight::MEDIUM).text_color(t.ink_2).child(lang.t("发信服务器 (SMTP)")))
                .child(
                    div()
                        .id("profile-receive-only")
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(t.ink_2)
                        .cursor_pointer()
                        .child(crate::app::ai_ui::check_box(t, receive_only).when(saving, |d| d.opacity(0.5)))
                        .child(lang.t("仅收信，不配置 SMTP"))
                        .children(probe("profile-receive-only"))
                        .when(!saving, |d| d.on_click(cx.listener(|app, _, _, cx| app.toggle_editor_receive_only(cx)))),
                )
                .when(!receive_only, |d| {
                    d.child(
                        div()
                            .flex()
                            .items_end()
                            .gap(px(8.))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.))
                                    .child(label(lang.t("SMTP 主机")))
                                    .child(boxed(&smtp.host, 32., false, cx).children(probe("profile-smtp-host"))),
                            )
                            .child(
                                div()
                                    .w(px(76.))
                                    .flex_none()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.))
                                    .child(label(lang.t("SMTP 端口")))
                                    .child(boxed(&smtp.port, 32., false, cx).children(probe("profile-smtp-port"))),
                            )
                            .child(
                                div()
                                    .flex_none()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.))
                                    .child(label(lang.t("SMTP 加密")))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(4.))
                                            .child(seg_btn("profile-smtp-tls-tls", "profile-smtp-tls-tls", "SSL/TLS", "tls", tls == "tls", cx))
                                            .child(seg_btn("profile-smtp-tls-starttls", "profile-smtp-tls-starttls", "STARTTLS", "starttls", tls == "starttls", cx)),
                                    ),
                            ),
                    )
                })
                .when_some(smtp.error.as_ref(), |d, err| {
                    d.child(div().text_size(px(11.5)).line_height(px(16.5)).text_color(t.red).child(lang.diagnostic(err)))
                })
        });
        let content = div()
            .pt(px(10.))
            .border_t_1()
            .border_color(t.border_subtle)
            .flex()
            .flex_col()
            .gap(px(10.))
            .child(
                div()
                    .flex()
                    .gap(px(10.))
                    // `space-y-1` in these labels moves nothing: the caption is an inline span.
                    .child(div().flex_1().min_w_0().flex().flex_col().child(label(lang.t("邮箱别名"))).child(boxed(&editor.alias, 32., false, cx)))
                    .child(
                        div().flex_1().min_w_0().flex().flex_col().child(label(lang.t("邮箱分组"))).child(
                            boxed(&editor.group, 32., false, cx)
                                // The list's keys go to it before the field (↑/↓ would move the caret).
                                .capture_key_down(cx.listener(|app, event: &gpui::KeyDownEvent, window, cx| {
                                    if app.group_suggestions_key(&event.keystroke.key, window, cx) {
                                        cx.stop_propagation();
                                    }
                                }))
                                .on_mouse_down(gpui::MouseButton::Left, cx.listener(|app, _, _, cx| app.show_group_suggestions(cx)))
                                .children(probe("profile-group"))
                                .when(!measuring, |d| d.children(self.group_suggestions(cx))),
                        ),
                    ),
            )
            // An inline `<label>` in a block: its line is the page's 16px / 1.5 line, its 11px
            // text on that line's baseline; the textarea, inline-block too, leaves the line's
            // descent below it.
            .child(div().flex().flex_col().child(line_label(lang.t("发件人显示名称"))).child(boxed(&editor.name, 32., false, cx)))
            .child(div().flex().flex_col().pb(px(6.)).child(line_label(lang.t("默认邮件签名"))).child(boxed(&editor.signature, 50., true, cx)))
            .children(smtp_section)
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap(px(6.))
                    .child(
                        press_button(t, "profile-cancel", lang.t("取消"), None, Variant::Ghost, Size::Sm, false, None, saving)
                            .when(!saving, |d| d.on_click(cx.listener(|app, _, _, cx| app.close_profile_editor(cx)))),
                    )
                    .child(
                        press_button(
                            t,
                            "profile-save",
                            lang.t(if verifying_smtp {
                                "验证中…"
                            } else if saving {
                                "保存中…"
                            } else {
                                "保存资料"
                            }),
                            None,
                            Variant::Primary,
                            Size::Sm,
                            false,
                            None,
                            saving,
                        )
                        .children(probe("profile-save"))
                        .when(!saving, |d| d.on_click(cx.listener(|app, _, window, cx| app.save_profile(window, cx)))),
                    ),
            )
            .into_any_element();
        if measuring {
            return reveal.shown.then_some(content);
        }
        reveal.render(&format!("profile-editor-{}", account.id), content, REVEAL)
    }

    fn storage_panel(&self, window: &Window, cx: &mut Context<Self>) -> Option<Div> {
        let account = self.storage_account()?;
        let t = self.theme();
        let p = self.settings_palette();
        let lang = self.lang;
        let storage = &self.mail.accounts_page.storage;
        let busy = storage.busy;
        let days = self.settings.values.sync_window_days.filter(|d| *d > 0);
        let info = storage.info.as_ref().filter(|(id, _)| *id == account).map(|(_, info)| info.clone());
        let mut rows: Vec<Option<AnyElement>> = vec![Some(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(12.))
                .px(px(16.))
                .py(px(10.))
                .child(div().text_size(px(12.5)).line_height(px(18.75)).text_color(t.ink).child(lang.t("本地存储")))
                .child(
                    press_button(t, "storage-toggle", lang.t(if storage.open { "收起" } else { "管理" }), None, Variant::Ghost, Size::Sm, false, None, busy)
                        .children(probe("storage-toggle"))
                        .when(!busy, |d| {
                            d.on_click(cx.listener(|app, _, _, cx| {
                                let storage = &mut app.mail.accounts_page.storage;
                                storage.open = !storage.open;
                                storage.confirm = None;
                                if storage.open {
                                    app.load_storage_info(cx);
                                }
                                cx.notify();
                            }))
                        }),
                )
                .into_any_element(),
        )];
        if storage.open {
            let eligible: Vec<(String, String)> =
                self.mail.details.iter().filter(|a| storage_eligible(a)).map(|a| (a.id.clone(), a.email.clone())).collect();
            let chooser = (eligible.len() > 1).then(|| {
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(16.))
                    .px(px(16.))
                    .py(px(10.))
                    .min_h(px(46.))
                    .child(div().flex_1().min_w_0().child(super::view::row_text(t, lang.t("账号"), None)))
                    .child(self.select_box("storage-account", eligible, &account, window, cx))
            });
            let line = |text: String, button: gpui::Stateful<Div>| {
                div().flex().flex_wrap().items_center().justify_between().gap_x(px(12.)).gap_y(px(4.)).child(div().child(text)).child(button)
            };
            let attachments = info.as_ref().map_or_else(|| "…".to_owned(), |i| bytes(i.attachment_bytes));
            let older = match (&info, days) {
                (Some(i), Some(_)) => bytes(i.older_body_bytes),
                _ => String::new(),
            };
            let can_attachments = !busy && info.as_ref().is_some_and(|i| i.attachment_bytes > 0);
            let can_bodies = !busy && info.as_ref().is_some_and(|i| (days.is_some() && i.older_bodies > 0) || i.reclaimable_db_bytes > 0);
            let confirm = storage.confirm.map(|bodies| {
                div()
                    .rounded(px(8.))
                    .border_1()
                    .border_color(t.border_subtle)
                    .p(px(10.))
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(lang.t(if bodies {
                        "保留邮件列表和主题搜索。再次打开正文时需联网。"
                    } else {
                        "清理已核实可重新下载的附件。再次打开时需联网。"
                    }))
                    .child(
                        div()
                            .flex()
                            .flex_wrap()
                            .gap(px(8.))
                            .child(
                                press_button(t, "storage-cancel", lang.t("取消"), None, Variant::Ghost, Size::Sm, false, None, busy).when(!busy, |d| {
                                    d.on_click(cx.listener(|app, _, _, cx| {
                                        app.mail.accounts_page.storage.confirm = None;
                                        cx.notify();
                                    }))
                                }),
                            )
                            .child(
                                press_button(t, "storage-confirm", lang.t(if busy { "清理中…" } else { "确认清理" }), None, Variant::Danger, Size::Sm, false, None, busy)
                                    .children(probe("storage-confirm"))
                                    .when(!busy, |d| d.on_click(cx.listener(|app, _, window, cx| app.clear_storage(window, cx)))),
                            ),
                    )
            });
            let details = div()
                .border_t_1()
                .border_color(t.border_subtle)
                .children(chooser)
                .child(
                    div()
                        .px(px(16.))
                        .py(px(10.))
                        .flex()
                        .flex_col()
                        .gap(px(8.))
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(t.ink_2)
                        .child(line(
                            format!("{} {attachments}", lang.t("附件缓存")),
                            press_button(t, "storage-attachments", lang.t("清理附件缓存"), None, Variant::Ghost, Size::Sm, false, None, !can_attachments)
                                .children(probe("storage-attachments"))
                                .when(can_attachments, |d| {
                                    d.on_click(cx.listener(|app, _, _, cx| {
                                        app.mail.accounts_page.storage.confirm = Some(false);
                                        cx.notify();
                                    }))
                                }),
                        ))
                        .child(line(
                            format!("{} {older}", lang.t("同步范围外的正文")),
                            press_button(t, "storage-bodies", lang.t("清理旧邮件正文"), None, Variant::Ghost, Size::Sm, false, None, !can_bodies)
                                .children(probe("storage-bodies"))
                                .when(can_bodies, |d| {
                                    d.on_click(cx.listener(|app, _, _, cx| {
                                        app.mail.accounts_page.storage.confirm = Some(true);
                                        cx.notify();
                                    }))
                                }),
                        ))
                        .when(days.is_none(), |d| d.child(div().child(lang.t("选择有限的同步范围后可清理旧邮件正文"))))
                        .children(confirm),
                );
            rows.push(Some(details.into_any_element()));
        }
        Some(card(t, p, rows))
    }
}

#[cfg(test)]
mod tests {
    use super::datalist_suggestions;

    fn options() -> Vec<String> {
        ["个人", "工作", "Work 2", "Team work"].map(String::from).to_vec()
    }

    #[test]
    fn suggestions_are_every_group_with_nothing_typed() {
        assert_eq!(datalist_suggestions(&options(), ""), options());
    }

    #[test]
    fn suggestions_start_with_the_text_first_then_contain_it() {
        // WebKit: prefix matches (ASCII case ignored), then the others containing the text.
        assert_eq!(datalist_suggestions(&options(), "work"), vec!["Work 2".to_string(), "Team work".to_string()]);
        assert_eq!(datalist_suggestions(&options(), "人"), vec!["个人".to_string()]);
        assert_eq!(datalist_suggestions(&options(), "工"), vec!["工作".to_string()]);
        assert!(datalist_suggestions(&options(), "x").is_empty());
    }
}
