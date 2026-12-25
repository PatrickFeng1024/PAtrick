"""Run a bounded design probe with temporary synthetic data only."""
from concurrent.futures import ThreadPoolExecutor
import json
from threading import Barrier
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile


def submit(db, key, option, stage="finish"):
    # This is one confirmed question. The identity deliberately excludes channel.
    fingerprint = ("work:w", key, option)
    db.execute("PRAGMA synchronous=FULL")
    assert db.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
    with db:
        db.execute("BEGIN IMMEDIATE")
        read = db.execute(
            "SELECT payload FROM events WHERE owner='o' "
            "AND event_key=?", ("request:" + key,)
        ).fetchone()
        if read:
            return "replay" if tuple(json.loads(read[0])["fingerprint"]) == fingerprint else "mismatch"
        if db.execute(
            "SELECT 1 FROM events WHERE owner='o' "
            "AND event_key='decision:w:q:1'"
        ).fetchone():
            return "already_answered"
        for rev, event_key in enumerate(
            ["request:" + key, "decision:w:q:1", "intent:w:q:1"], 1
        ):
            db.execute(
                "INSERT INTO events(owner,scope,stream,rev,event_key,kind,at_ms,payload) "
                "VALUES ('o','work:w','work:w',?,?,?,?,?)",
                (rev, event_key, event_key.split(":")[0], rev, json.dumps({"v": 1, "fingerprint": fingerprint})),
            )
            if rev == 2 and stage == "before":
                os._exit(31)
    if stage == "after":
        os._exit(32)
    return "accepted"


def race(folder, schema, index):
    database = folder / f"race-{index}.sqlite"
    db = sqlite3.connect(database)
    db.executescript(schema)
    db.close()
    gate = Barrier(2)

    def client(name, choice):
        own = sqlite3.connect(database, timeout=10)
        try:
            gate.wait(timeout=10)
            return submit(own, name, choice)
        finally:
            own.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(client, "desktop", "A")
        b = pool.submit(client, "feishu", "B")
        assert sorted([a.result(), b.result()]) == ["accepted", "already_answered"]
    db = sqlite3.connect(database)
    rows = db.execute("SELECT kind,payload FROM events ORDER BY seq").fetchall()
    db.close()
    assert [r[0] for r in rows] == ["request", "decision", "intent"]
    assert len({r[1] for r in rows}) == 1


def run():
    doc = Path(__file__).resolve().parents[1] / "PAtrick技术设计-V3.0.md"
    schema = re.search(r"CREATE TABLE events \(.*?\) STRICT;", doc.read_text(encoding="utf8"), re.S)[0]
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp)
        dbfile = base / "probe.sqlite"
        db = sqlite3.connect(dbfile)
        db.executescript(schema)
        db.close()
        for stage, code, count in [("before", 31, 0), ("after", 32, 3)]:
            proc = subprocess.run(
                [sys.executable, "-c",
                 "import runpy,sqlite3,sys; "
                 "submit=runpy.run_path(sys.argv[1])['submit']; "
                 "submit(sqlite3.connect(sys.argv[2]),'desktop','A',sys.argv[3])",
                 str(Path(__file__).resolve()), str(dbfile), stage],
                timeout=20, check=False,
            )
            assert proc.returncode == code
            db = sqlite3.connect(dbfile)
            assert db.execute("SELECT count(*) FROM events").fetchone()[0] == count
            assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            db.close()
        db = sqlite3.connect(dbfile)
        assert submit(db, "desktop", "A") == "replay"
        assert submit(db, "desktop", "B") == "mismatch"
        assert submit(db, "feishu", "B") == "already_answered"
        assert db.execute("SELECT count(*) FROM events WHERE kind='intent'").fetchone()[0] == 1
        db.close()

        # Changing scope must not bypass operation uniqueness for this owner.
        db = sqlite3.connect(dbfile)
        try:
            with db:
                db.execute(
                    "INSERT INTO events(owner,scope,stream,rev,event_key,kind,at_ms,payload) "
                    "SELECT owner,'project:p','work:other',1,event_key,kind,at_ms,payload "
                    "FROM events WHERE event_key='request:desktop'"
                )
        except sqlite3.IntegrityError as error:
            assert "events.owner, events.event_key" in str(error)
        else:
            raise AssertionError("cross-scope replay was accepted")
        assert db.execute("SELECT count(*) FROM events").fetchone()[0] == 3
        db.close()
        print("owner operation key across scopes: refused")

        for i in range(32):
            race(base, schema, i)
        print("independent connections, same question, opposite options: 32/32 one intent")
        # Explicit failure window in a naive pair of independent file replaces.
        pending = base / "decision.tmp"
        pending.write_text("A", encoding="utf8")
        pending.replace(base / "decision")
        # Interrupt here, before the send intent is created.
        assert (base / "decision").exists() and not (base / "send-intent").exists()
        print("before=0 after=3 replay=ok mismatch=refused second=refused intents=1")
        print("two plain file replacements: decision visible without matching intent")
        print("SQLite", sqlite3.sqlite_version, "Python", sys.version.split()[0])


if __name__ == "__main__":
    run()
