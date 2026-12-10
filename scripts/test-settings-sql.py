#!/usr/bin/env python3
"""Exercise settings transaction SQL without claiming a compiled Rust/native test."""
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "crates/capsnap-store/src/menu.rs").read_text()


def sql_containing(fragment):
    matches = re.findall(r'sqlx::query\(\s*"([^"]+)"', SOURCE)
    return next(sql for sql in matches if fragment in sql)


DELETE = sql_containing("DELETE FROM menu_items WHERE location_id")
INSERT = sql_containing("INSERT INTO menu_items")
UPSERT = sql_containing("ON CONFLICT (key) DO UPDATE SET value")
MIGRATE = sql_containing("SELECT ?, value FROM settings")


def db():
    conn = sqlite3.connect(":memory:")
    for migration in sorted((ROOT / "crates/capsnap-store/migrations").glob("*.sql")):
        conn.executescript(migration.read_text())
    return conn


def setting(conn, key):
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def replace(conn, location, rows, settings):
    with conn:
        conn.execute(DELETE, (location,))
        for order, (id_, name) in enumerate(rows):
            conn.execute(INSERT, (id_, location, name, "Mains", order, True, "server"))
        for key, value in settings:
            conn.execute(UPSERT, (key, value))


conn = db()
replace(conn, "a", [("a1", "A dish")], [("location_id", "a"), ("location_name", "A")])
replace(conn, "b", [("b1", "B dish")], [("location_id", "b"), ("location_name", "B")])
assert setting(conn, "location_id") == "b"
assert setting(conn, "location_name") == "B"
assert conn.execute("SELECT name FROM menu_items WHERE location_id='a'").fetchone()[0] == "A dish"
print("PASS: fetched menu and location commit together; previous-location menu remains intact")

try:
    replace(conn, "a", [("a2", "Replacement A")], [("location_id", "a"), ("location_name", "x" * 257)])
    raise AssertionError("invalid setting should reject transaction")
except sqlite3.IntegrityError:
    pass
assert setting(conn, "location_id") == "b"
assert setting(conn, "location_name") == "B"
assert conn.execute("SELECT name FROM menu_items WHERE location_id='a'").fetchone()[0] == "A dish"
print("PASS: invalid setting rolls back new cache, location id and name")

try:
    replace(conn, "a", [("same", "One"), ("same", "Two")], [("location_id", "a")])
    raise AssertionError("duplicate menu id should reject transaction")
except sqlite3.IntegrityError:
    pass
assert setting(conn, "location_id") == "b"
assert conn.execute("SELECT name FROM menu_items WHERE location_id='a'").fetchone()[0] == "A dish"
print("PASS: invalid menu row rolls back deleted cache and leaves location unchanged")

with conn:
    conn.execute(UPSERT, ("staff_display_name", "Chef"))
    conn.execute(MIGRATE, ("greeting_name", "staff_display_name"))
    conn.execute(UPSERT, ("staff_display_name", "Maya"))
    conn.execute(MIGRATE, ("greeting_name", "staff_display_name"))
assert setting(conn, "greeting_name") == "Chef"
assert setting(conn, "staff_display_name") == "Maya"
with conn:
    conn.execute(UPSERT, ("greeting_name", ""))
    conn.execute(MIGRATE, ("greeting_name", "staff_display_name"))
assert setting(conn, "greeting_name") == ""
print("PASS: legacy greeting migration preserves custom and explicitly blank local overrides")
