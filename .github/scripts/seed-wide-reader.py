"""Put a wide, dark-declared message into a synthetic installer's inbox."""

from pathlib import Path
import sqlite3
import sys


database = Path(sys.argv[1]).resolve(strict=True)
html = (
    '<meta name="color-scheme" content="light dark">'
    '<div style="background:#181818"><p id="waft-test-ink" style="color:#070707">Project handoff</p>'
    '<p>Here are the figures from the latest review.</p></div>'
    '<div style="min-width:2000px"><p id="waft-test-last-column" style="text-align:right">Final column</p></div>'
)
text = "Project handoff. Here are the figures from the latest review. Final column."

with sqlite3.connect(database, timeout=10) as connection:
    accounts = connection.execute("SELECT id FROM accounts").fetchall()
    if accounts != [("demo-waftmail",)]:
        sys.exit("Expected an isolated Waft profile containing only the demo account.")
    first = connection.execute(
        """SELECT id FROM threads WHERE account_id='demo-waftmail'
           AND in_inbox=1 AND is_trash=0 AND is_spam=0 AND snooze_until IS NULL
           ORDER BY last_date DESC,id DESC LIMIT 1"""
    ).fetchone()
    if not first:
        sys.exit("The demo inbox has no conversation.")
    updated = connection.execute(
        """UPDATE message_bodies SET html=?,text=?,search_text=?,content_bytes=?,
               body_version=body_version+1
           WHERE message_id IN (SELECT id FROM messages WHERE thread_id=?)""",
        (html, text, text, len(html.encode()) + len(text.encode()), first[0]),
    ).rowcount
    if not updated:
        sys.exit("The first inbox conversation has no body to replace.")
