"""Shared SQLite helpers: one way to open the database and one way to stamp versions."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import sqlite3


@contextmanager
def open_database(path):
    """A connection that commits on success, rolls back on an error, and is always closed."""
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA foreign_keys = ON')
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def now_iso(previous=None):
    # Keep optimistic-lock versions strictly increasing, even within one clock tick.
    current = datetime.now(timezone.utc)
    if previous:
        prior = datetime.fromisoformat(previous)
        if current <= prior:
            current = prior + timedelta(microseconds=1)
    return current.isoformat(timespec='microseconds')
