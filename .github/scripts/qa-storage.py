import hashlib, json, os, sqlite3, sys
from pathlib import Path

def seed_legacy_todo(conn):
    source = conn.execute(
        "select id from messages where account_id='demo-waftmail' and in_inbox=1 "
        "and is_draft=0 and is_spam=0 and is_trash=0 and otp_code is null order by date desc limit 1"
    ).fetchone()
    assert source
    conn.execute("insert into mail_todo_scans (message_id) values (?)", source)
    conn.execute(
        "insert into mail_todos (id, message_id, title, completed) values ('qa-retained-todo', ?, 'Review the upgrade checklist', 1)",
        source,
    )

mode, db = sys.argv[1:3]
with sqlite3.connect(Path(db).resolve().as_uri() + "?mode=rw", uri=True,timeout=15) as conn:
    assert conn.execute("pragma integrity_check").fetchone() == ("ok",)
    expected = 14
    if mode in ("after", "windows"):
        schema = {name for name, in conn.execute("select name from sqlite_master")}
        assert {"idx_attachments_path", "idx_pending_ops_seq", "removed_account_files"}.issubset(schema)
    assert conn.execute("pragma user_version").fetchone() == (expected,), conn.execute("pragma user_version").fetchone()
    accounts = conn.execute("select id,email from accounts order by id").fetchall()
    assert accounts and accounts[0][0] == "demo-waftmail"
    if mode == "seed-todo":
        seed_legacy_todo(conn)
        conn.commit()
        sys.exit(0)
    marker = "Waft 0.4.8 upgrade acceptance"
    contact = ("upgrade-fixture@example.test", "Upgrade fixture")
    if mode == "windows":
        row = conn.execute("select m.id,b.text,d.state,d.request from messages m join message_bodies b on b.message_id=m.id join draft_payloads d on d.message_id=m.id where m.is_draft=1 and m.subject=?", (marker,)).fetchone()
        assert row and row[1] == marker and row[2]=="draft" and json.loads(row[3])["subject"] == marker
    else:
        if mode == "before":
            draft = conn.execute("select id from messages where is_draft=1 order by id limit 1").fetchone()
            assert draft
            conn.execute("update messages set subject=? where id=?", (marker, draft[0]))
            conn.execute("insert into address_book (email, name) values (?, ?)", contact)
            saved = conn.execute("update kv_settings set value_json=json_set(value_json, '$.language', 'zh-CN') where key='app_settings'")
            assert saved.rowcount == 1
            seed_legacy_todo(conn)
            conn.commit()
        else:
            assert conn.execute("select count(*) from messages where is_draft=1 and subject=?", (marker,)).fetchone() == (1,)
    assert conn.execute("select json_extract(value_json, '$.language') from kv_settings where key='app_settings'").fetchone() == ("zh-CN",)
    records = conn.execute("select id,subject from messages order by id").fetchall()
    bodies = conn.execute("select message_id,html,text from message_bodies order by message_id").fetchall()
    contacts = conn.execute("select email,name from address_book order by email").fetchall()
    assert len(records) >= 5 and len(bodies) >= 5 and any("849201" in text for _,_,text in bodies)
    assert contacts == [contact]
    todo = conn.execute("select message_id,title,completed from mail_todos where id='qa-retained-todo'").fetchone()
    assert todo and todo[0] in {message_id for message_id, _ in records}
    assert todo[1:] == ("Review the upgrade checklist", 1)
    snapshot = hashlib.sha256(json.dumps([accounts, records, bodies, contacts, todo], ensure_ascii=False).encode()).hexdigest()
    proof = Path(os.environ["RUNNER_TEMP"]) / "waft-snapshot-048"
    if mode == "before":
        proof.write_text(snapshot)
    elif mode == "after":
        assert proof.read_text() == snapshot
    print(f"Validated {len(accounts)} synthetic mailbox, {len(records)} messages, {len(bodies)} cached bodies, draft, address book and completed to-do ({mode}).")
