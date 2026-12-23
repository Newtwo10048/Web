"""Shared SQLite helpers: one way to open the database and one way to stamp versions."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import sqlite3


# 【說明】所有 API 都用這個函式開資料庫，用法是：with open_database(路徑) as db:
# @contextmanager 是裝飾器，讓這個函式可以搭配 with 使用。
@contextmanager
def open_database(path):
    """A connection that commits on success, rolls back on an error, and is always closed."""
    # 打開資料庫檔案；如果正被別人寫入，最多等 10 秒。
    connection = sqlite3.connect(path, timeout=10)
    # 讓查到的每一筆資料可以用欄位名稱取值，例如 row['name']，不用記它是第幾欄。
    connection.row_factory = sqlite3.Row
    # 打開外鍵檢查：例如不能新增一個「不存在的專案」的任務。
    connection.execute('PRAGMA foreign_keys = ON')
    try:
        # 交易：這一段全部成功才存檔（commit），中途出錯就全部還原（rollback）。
        with connection:
            # yield：先把連線交給 with 裡面的程式用，等它用完，再回來繼續往下執行。
            yield connection
    # finally：不管成功或失敗，都一定會執行，所以連線一定會關閉。
    finally:
        connection.close()


# 【說明】產生現在的時間文字，當成資料的「版本時間」updated_at。
# 保證比上一個版本（previous）晚，兩次存檔才不會剛好一樣。
def now_iso(previous=None):
    # Keep optimistic-lock versions strictly increasing, even within one clock tick.
    current = datetime.now(timezone.utc)
    if previous:
        prior = datetime.fromisoformat(previous)
        if current <= prior:
            current = prior + timedelta(microseconds=1)
    return current.isoformat(timespec='microseconds')
