//! The compose window's drafts through the core, on a database seeded from the synthetic UI
//! fixture: autosave (`persist_draft`, upserting one draft), reopening it (`edit_draft`),
//! staged attachments, address suggestions, and discard with its undo. Nothing is sent and no
//! server is contacted.

use std::path::{Path, PathBuf};

use waftmail_core::models::{ComposeAttachment, ComposeRequest};
use waftmail_core::{sample, Core, ThreadChange, ThreadQuery};

fn scratch(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("waftmail-core-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn drafts(core: &Core) -> Vec<String> {
    core.list_threads(&ThreadQuery::role("drafts")).unwrap().into_iter().map(|t| t.id).collect()
}

#[test]
fn drafts_save_reopen_and_discard_as_the_app_does() {
    let dir = scratch("drafts");
    let core = Core::open(&dir).unwrap();
    let (fixture, mail) = sample::fixture_paths(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    sample::seed_ui_fixture(&core, &fixture, &mail).unwrap();
    let account = core.list_accounts().unwrap().remove(0);
    let before = drafts(&core);

    let staged = core.stage_attachment(b"hello attachment").unwrap();
    assert_eq!(staged.size, 16);
    let mut req = ComposeRequest {
        account_id: account.id.clone(),
        to: vec!["someone@example.test".into()],
        cc: vec![],
        bcc: vec![],
        subject: "Plan".into(),
        html_body: "<p>First</p>".into(),
        text_body: "First".into(),
        in_reply_to: None,
        references: None,
        thread_id: None,
        draft_id: Some(format!("draft:{}", "00000000-0000-4000-8000-000000000001")),
        attachments: vec![ComposeAttachment {
            filename: "note.txt".into(),
            mime_type: "text/plain".into(),
            data_base64: String::new(),
            staged_id: Some(staged.staged_id.clone()),
            size: Some(staged.size),
        }],
    };
    let id = core.save_draft(req.clone()).unwrap();
    assert_eq!(id, "draft:00000000-0000-4000-8000-000000000001");

    // Autosave again with the same id: still one draft, now with the new text.
    req.html_body = "<p>Second</p>".into();
    req.text_body = "Second".into();
    assert_eq!(core.save_draft(req.clone()).unwrap(), id);
    let after = drafts(&core);
    assert_eq!(after.len(), before.len() + 1, "one new draft conversation");
    let stored = core.draft_request(&id).unwrap().expect("stored request");
    assert_eq!(stored.html_body, "<p>Second</p>");
    assert_eq!(stored.to, ["someone@example.test"]);
    assert_eq!(stored.attachments.len(), 1);
    assert_eq!(stored.attachments[0].staged_id.as_deref(), Some(staged.staged_id.as_str()));

    // Reopening it gives the request back.
    let reopened = core.edit_local_draft(&id, false).unwrap().expect("draft");
    assert_eq!(reopened.subject, "Plan");
    assert_eq!(reopened.draft_id.as_deref(), Some(id.as_str()));

    let thread = after.iter().find(|t| !before.contains(t)).unwrap().clone();
    let detail = core.get_thread_detail(&thread, false).unwrap().unwrap();
    assert_eq!(detail.messages.len(), 1);
    assert!(detail.messages[0].is_draft);

    // Discarding the only message of a conversation moves the conversation to the Trash
    // whole; its undo restores it (`undoDiscard`).
    let discarded = core.discard_drafts(&[], Some(&id)).unwrap();
    assert_eq!(discarded.trashed_threads, [thread.clone()]);
    assert!(discarded.requests.is_empty());
    assert_eq!(drafts(&core), before);
    let stale = core.trash_items(&discarded.trashed_threads, Some(&id)).unwrap();
    core.mutate_threads(&discarded.trashed_threads, ThreadChange::Restore, false).unwrap();
    assert!(futures::executor::block_on(core.purge_trash(stale)).is_err());
    assert_eq!(drafts(&core).len(), before.len() + 1);

    // Discard a reply on its own and restore it without moving the received mail.
    let ops_before = core.count_pending_ops(None).unwrap();
    let inbox = core.list_threads(&ThreadQuery::role("inbox")).unwrap();
    let answered = inbox[0].id.clone();
    let original = core.get_thread_detail(&answered, false).unwrap().unwrap();
    let count = original.messages.len();
    let reply = ComposeRequest {
        account_id: original.summary.account_id.clone(),
        to: vec![original.messages[count - 1].from.email.clone()],
        subject: format!("Re: {}", original.summary.subject),
        html_body: "<p>Thanks</p>".into(),
        text_body: "Thanks".into(),
        in_reply_to: Some(original.messages[count - 1].rfc_message_id.clone()),
        thread_id: Some(answered.clone()),
        draft_id: None,
        attachments: vec![],
        ..req.clone()
    };
    let reply_id = core.save_draft(reply).unwrap();
    assert!(reply_id.starts_with("draft:"));
    let with_draft = core.get_thread_detail(&answered, false).unwrap().unwrap();
    assert_eq!(with_draft.messages.len(), count + 1, "the draft joins the conversation it answers");
    let discarded = core.discard_drafts(&[], Some(&reply_id)).unwrap();
    assert_eq!(discarded.trashed_threads.len(), 1);
    let trash = core.get_thread_detail(&discarded.trashed_threads[0], false).unwrap().unwrap();
    assert!(trash.summary.is_trash);
    assert_eq!(trash.messages.len(), 1);
    assert_eq!(trash.messages[0].id, reply_id);
    assert_eq!(core.get_thread_detail(&answered, false).unwrap().unwrap().messages.len(), count);
    core.mutate_threads(&discarded.trashed_threads, ThreadChange::Restore, false).unwrap();
    assert_eq!(core.get_thread_detail(&answered, false).unwrap().unwrap().messages.len(), count + 1);

    assert_eq!(core.count_pending_ops(None).unwrap(), ops_before);

    // The reader's permanent discard removes one local draft and its persisted request.
    let discarded = core.discard_drafts(&[], Some(&id)).unwrap();
    let items = core.trash_items(&discarded.trashed_threads, Some(&id)).unwrap();
    assert_eq!(items.len(), 1);
    futures::executor::block_on(core.purge_trash(items)).unwrap();
    assert!(core.draft_request(&id).unwrap().is_none());
    assert!(core.get_thread_detail(&thread, false).unwrap().is_none());
    assert!(core.trash_items(&[answered.clone()], None).is_err());
    assert_eq!(core.get_thread_detail(&answered, false).unwrap().unwrap().messages.len(), count + 1);

    // The IMAP original is already in Inbox. Moving its reply there from Drafts is still a real move.
    let source = inbox.iter().find(|t| t.account_id == "acct-work" && !t.is_draft).unwrap();
    let mail = core.get_thread_detail(&source.id, false).unwrap().unwrap();
    let reply_id = core.save_draft(ComposeRequest {
        account_id: source.account_id.clone(),
        thread_id: Some(source.id.clone()),
        subject: "File this reply".into(),
        in_reply_to: Some(mail.messages.last().unwrap().rfc_message_id.clone()),
        draft_id: None,
        attachments: vec![],
        ..req.clone()
    }).unwrap();
    let token = core.move_drafts_with_undo(std::slice::from_ref(&source.id), ThreadChange::MoveToInbox).unwrap();
    assert!(!drafts(&core).contains(&source.id));
    let refreshed = core.list_threads(&ThreadQuery::role("inbox")).unwrap();
    assert!(refreshed.iter().any(|t| t.id == source.id && t.message_count == source.message_count));
    let moved = refreshed.iter().find(|t| t.subject == "File this reply").unwrap();
    assert_eq!(core.get_thread_detail(&moved.id, false).unwrap().unwrap().messages[0].id, reply_id);
    assert!(core.undo_moves(vec![token]).unwrap());
    assert!(drafts(&core).contains(&source.id));

    // Address suggestions come from the seeded correspondents.
    let some = core.suggest_contacts("example").unwrap();
    assert!(!some.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}
