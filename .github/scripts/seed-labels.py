"""Add test labels to the isolated desktop installer's sample mailbox."""

from pathlib import Path
import sqlite3
import sys


database = Path(sys.argv[1]).resolve(strict=True)
mode = sys.argv[2]
account_id = "demo-waftmail"
custom = "qa-label-custom"
system = "qa-label-system"
renamed = "qa-label-renamed"

with sqlite3.connect(database, timeout=10) as connection:
    accounts = connection.execute("SELECT id,provider,auth_method FROM accounts").fetchall()
    if accounts not in [[(account_id, "demo", "demo")], [(account_id, "gmail", "oauth")]]:
        sys.exit("Expected a clean installer test profile with only the sample mailbox.")

    if mode == "prepare":
        connection.execute(
            "UPDATE accounts SET provider='gmail', auth_method='oauth' WHERE id=?",
            (account_id,),
        )
        connection.executemany(
            """INSERT INTO folders (id,account_id,name,remote_name,role,is_system,sort_order)
               VALUES (?,?,?,?,'label',?,?)""",
            [
                (custom, account_id, "项目归档 · Product planning and handoff 2026 Q4", "Label_qa", 0, 10),
                (system, account_id, "重要 · Priority", "[Gmail]/Important", 1, 11),
            ],
        )
    elif mode == "refresh":
        connection.execute("UPDATE folders SET is_present=0 WHERE id=?", (custom,))
        connection.execute(
            """INSERT INTO folders (id,account_id,name,remote_name,role,sort_order)
               VALUES (?,?,?,?,'label',10)""",
            (renamed, account_id, "项目归档 · Renamed on the web", "Label_qa_renamed"),
        )
    elif mode == "restore":
        connection.execute("DELETE FROM folders WHERE id IN (?,?,?)", (custom, system, renamed))
        connection.execute("UPDATE accounts SET provider='demo', auth_method='demo' WHERE id=?", (account_id,))
    else:
        sys.exit("Expected prepare, refresh or restore.")
