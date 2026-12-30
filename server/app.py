#!/usr/bin/env python3
"""
Great Wall Pose Rush - Ultra-lightweight Auth & Ranked Leaderboard API
Zero third-party dependencies (Python 3.9+ stdlib only + SQLite WAL).
Typical RSS footprint: ~20 MB (ideal for Oracle Cloud 1GB Always Free instances).
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

HOST = os.environ.get("POSE_RUSH_HOST", "127.0.0.1")
PORT = int(os.environ.get("POSE_RUSH_PORT", "8002"))
DB_PATH = os.environ.get("POSE_RUSH_DB", "/var/lib/pose-rush/pose_rush.db")
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
COOKIE_NAME = "pose_rush_session"
SESSION_TTL_SEC = 30 * 24 * 3600  # 30 days
COOKIE_PATH = os.environ.get("POSE_RUSH_COOKIE_PATH", "/pose-rush/")
COOKIE_SECURE = os.environ.get("POSE_RUSH_COOKIE_SECURE", "1") == "1"

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_\u4e00-\u9fa5-]{2,24}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

db_lock = threading.Lock()
rate_lock = threading.Lock()
cache_lock = threading.Lock()

# Simple in-memory sliding window rate limits: key -> [timestamps]
rate_buckets: Dict[str, List[float]] = {}
# 5-second leaderboard cache (invalidated immediately on new run or profile change)
leaderboard_cache: Dict[str, Any] = {"ts": 0.0, "data": None}


def get_conn() -> sqlite3.Connection:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    with db_lock:
        conn = get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT UNIQUE,
                    email TEXT UNIQUE,
                    google_sub TEXT UNIQUE,
                    display_name TEXT NOT NULL,
                    avatar_url TEXT DEFAULT '',
                    password_hash TEXT DEFAULT '',
                    provider TEXT NOT NULL DEFAULT 'local',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    score INTEGER NOT NULL,
                    walls_cleared INTEGER NOT NULL DEFAULT 0,
                    walls_total INTEGER NOT NULL DEFAULT 0,
                    perfects INTEGER NOT NULL DEFAULT 0,
                    stars_caught INTEGER NOT NULL DEFAULT 0,
                    max_combo INTEGER NOT NULL DEFAULT 0,
                    elapsed_sec REAL NOT NULL DEFAULT 0,
                    calories REAL NOT NULL DEFAULT 0,
                    hero_id TEXT NOT NULL DEFAULT 'classic',
                    player_count INTEGER NOT NULL DEFAULT 1,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_runs_user_score ON runs(user_id, score DESC);
                CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
                """
            )
            conn.commit()
        finally:
            conn.close()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 180_000)
    return f"pbkdf2_sha256$180000${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    if not stored or "$" not in stored:
        return False
    parts = stored.split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    try:
        iters = int(parts[1])
        salt = bytes.fromhex(parts[2])
        expected = bytes.fromhex(parts[3])
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
    return hmac.compare_digest(dk, expected)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def check_rate_limit(key: str, max_hits: int, window_sec: float) -> bool:
    now = time.time()
    with rate_lock:
        arr = rate_buckets.get(key, [])
        arr = [t for t in arr if now - t < window_sec]
        if len(arr) >= max_hits:
            rate_buckets[key] = arr
            return False
        arr.append(now)
        rate_buckets[key] = arr
        if len(rate_buckets) > 2000:
            rate_buckets.clear()
        return True


def invalidate_leaderboard_cache() -> None:
    with cache_lock:
        leaderboard_cache["ts"] = 0.0
        leaderboard_cache["data"] = None


def verify_google_id_token(id_token: str) -> Tuple[Optional[Dict[str, str]], Optional[str]]:
    if not GOOGLE_CLIENT_ID:
        return None, "服务器尚未配置 Google OAuth Client ID，请先使用本地账号登录"
    url = "https://oauth2.googleapis.com/tokeninfo?id_token=" + urllib.parse.quote(id_token, safe="")
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            if resp.status != 200:
                return None, "Google 凭证验证失败"
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError:
        return None, "Google 登录凭证无效或已过期，请重试"
    except Exception:
        return None, "无法连接 Google 认证服务，请稍后重试或使用本地账号登录"

    aud = str(payload.get("aud", ""))
    iss = str(payload.get("iss", ""))
    email_verified = str(payload.get("email_verified", "")).lower() == "true"
    exp = int(payload.get("exp", "0") or 0)
    sub = str(payload.get("sub", "")).strip()
    email = str(payload.get("email", "")).strip().lower()
    name = str(payload.get("name", "")).strip()
    picture = str(payload.get("picture", "")).strip()

    if aud != GOOGLE_CLIENT_ID:
        return None, "Google Client ID 不匹配"
    if iss not in ("accounts.google.com", "https://accounts.google.com"):
        return None, "Google 颁发者校验失败"
    if not email_verified or not email or not sub:
        return None, "Google 账号邮箱未验证"
    if exp <= int(time.time()):
        return None, "Google 登录凭证已过期，请重试"

    if not name:
        name = email.split("@")[0]

    return {
        "sub": sub,
        "email": email,
        "name": name[:24],
        "picture": picture[:512],
    }, None


def user_row_to_public(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "username": row["username"] or "",
        "email": row["email"] or "",
        "displayName": row["display_name"],
        "avatarUrl": row["avatar_url"] or "",
        "provider": row["provider"],
    }


def create_session(conn: sqlite3.Connection, user_id: int) -> str:
    now = int(time.time())
    token = secrets.token_urlsafe(32)
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
    conn.execute(
        "INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        (hash_token(token), user_id, now + SESSION_TTL_SEC, now),
    )
    return token


def build_leaderboard_payload(current_user_id: Optional[int]) -> Dict[str, Any]:
    now = time.time()
    with cache_lock:
        cached = leaderboard_cache["data"]
        if cached is not None and (now - leaderboard_cache["ts"]) < 5.0:
            base = cached
        else:
            base = None

    if base is None:
        with db_lock:
            conn = get_conn()
            try:
                # Best single Endless run per user (ranked by highest single score, then walls, then earliest)
                best_rows = conn.execute(
                    """
                    WITH ranked_user_runs AS (
                        SELECT
                            r.id,
                            r.user_id,
                            r.score,
                            r.walls_cleared,
                            r.perfects,
                            r.stars_caught,
                            r.max_combo,
                            r.elapsed_sec,
                            r.hero_id,
                            r.player_count,
                            r.created_at,
                            ROW_NUMBER() OVER (
                                PARTITION BY r.user_id
                                ORDER BY r.score DESC, r.walls_cleared DESC, r.perfects DESC, r.created_at ASC
                            ) AS rn
                        FROM runs r
                    ),
                    user_totals AS (
                        SELECT
                            user_id,
                            COUNT(*) AS run_count,
                            SUM(score) AS total_score,
                            SUM(walls_cleared) AS total_walls,
                            SUM(elapsed_sec) AS total_elapsed
                        FROM runs
                        GROUP BY user_id
                    )
                    SELECT
                        u.id AS user_id,
                        u.display_name,
                        u.avatar_url,
                        u.provider,
                        b.score AS best_score,
                        b.walls_cleared,
                        b.perfects,
                        b.stars_caught,
                        b.max_combo,
                        b.elapsed_sec,
                        b.hero_id,
                        b.player_count,
                        b.created_at AS achieved_at,
                        t.run_count,
                        t.total_score,
                        t.total_walls,
                        t.total_elapsed
                    FROM ranked_user_runs b
                    JOIN user_totals t ON t.user_id = b.user_id
                    JOIN users u ON u.id = b.user_id
                    WHERE b.rn = 1
                    ORDER BY b.score DESC, b.walls_cleared DESC, b.perfects DESC, b.created_at ASC
                    """
                ).fetchall()

                all_best = []
                for idx, r in enumerate(best_rows, start=1):
                    all_best.append(
                        {
                            "rank": idx,
                            "userId": r["user_id"],
                            "displayName": r["display_name"],
                            "avatarUrl": r["avatar_url"] or "",
                            "provider": r["provider"],
                            "bestScore": r["best_score"],
                            "totalScore": r["total_score"],
                            "runCount": r["run_count"],
                            "wallsCleared": r["walls_cleared"],
                            "perfects": r["perfects"],
                            "starsCaught": r["stars_caught"],
                            "maxCombo": r["max_combo"],
                            "elapsedSec": round(float(r["elapsed_sec"]), 1),
                            "heroId": r["hero_id"],
                            "playerCount": r["player_count"],
                            "achievedAt": r["achieved_at"],
                        }
                    )

                all_total_sorted = sorted(
                    best_rows,
                    key=lambda r: (-r["total_score"], -r["best_score"], r["achieved_at"]),
                )
                all_total = []
                for idx, r in enumerate(all_total_sorted, start=1):
                    all_total.append(
                        {
                            "rank": idx,
                            "userId": r["user_id"],
                            "displayName": r["display_name"],
                            "avatarUrl": r["avatar_url"] or "",
                            "provider": r["provider"],
                            "totalScore": r["total_score"],
                            "bestScore": r["best_score"],
                            "runCount": r["run_count"],
                            "totalWalls": r["total_walls"],
                            "totalElapsedSec": round(float(r["total_elapsed"]), 1),
                            "heroId": r["hero_id"],
                        }
                    )

                best_by_uid = {item["userId"]: item for item in all_best}
                total_by_uid = {item["userId"]: item for item in all_total}

                base = {
                    "bestTop10": all_best[:10],
                    "totalTop10": all_total[:10],
                    "totalPlayers": len(all_best),
                    "_bestByUid": best_by_uid,
                    "_totalByUid": total_by_uid,
                }
            finally:
                conn.close()

        with cache_lock:
            leaderboard_cache["ts"] = now
            leaderboard_cache["data"] = base

    me = None
    if current_user_id is not None:
        b = base["_bestByUid"].get(current_user_id)
        t = base["_totalByUid"].get(current_user_id)
        if b and t:
            me = {
                "bestRank": b["rank"],
                "bestScore": b["bestScore"],
                "totalRank": t["rank"],
                "totalScore": t["totalScore"],
                "runCount": b["runCount"],
            }
        else:
            me = {
                "bestRank": None,
                "bestScore": 0,
                "totalRank": None,
                "totalScore": 0,
                "runCount": 0,
            }

    return {
        "bestTop10": base["bestTop10"],
        "totalTop10": base["totalTop10"],
        "totalPlayers": base["totalPlayers"],
        "me": me,
    }


class PoseRushHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Quiet logging to avoid disk bloat
        pass

    def _client_ip(self) -> str:
        xff = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return xff or self.headers.get("X-Real-IP") or (self.client_address[0] if self.client_address else "unknown")

    def _send_json(self, status: int, data: Dict[str, Any], extra_headers: Optional[List[Tuple[str, str]]] = None) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None, "无效请求长度"
        if length <= 0 or length > 65536:
            return None, "请求体大小超出限制"
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                return None, "请求格式错误"
            return data, None
        except Exception:
            return None, "JSON 解析失败"

    def _get_session_token(self) -> Optional[str]:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return None
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return None
        morsel = jar.get(COOKIE_NAME)
        return morsel.value if morsel and morsel.value else None

    def _make_cookie_header(self, token: str, clear: bool = False) -> Tuple[str, str]:
        parts = [f"{COOKIE_NAME}={'deleted' if clear else token}", f"Path={COOKIE_PATH}", "HttpOnly", "SameSite=Lax"]
        if COOKIE_SECURE:
            parts.append("Secure")
        parts.append("Max-Age=0" if clear else f"Max-Age={SESSION_TTL_SEC}")
        return ("Set-Cookie", "; ".join(parts))

    def _get_current_user(self) -> Optional[sqlite3.Row]:
        token = self._get_session_token()
        if not token:
            return None
        now = int(time.time())
        with db_lock:
            conn = get_conn()
            try:
                return conn.execute(
                    """
                    SELECT u.*
                    FROM sessions s
                    JOIN users u ON u.id = s.user_id
                    WHERE s.token_hash = ? AND s.expires_at > ?
                    """,
                    (hash_token(token), now),
                ).fetchone()
            finally:
                conn.close()

    def _route_path(self) -> str:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if path.startswith("/pose-rush/api"):
            path = path[len("/pose-rush") :]
        return path.rstrip("/") or "/"

    def do_GET(self) -> None:
        path = self._route_path()
        if path == "/api/health":
            self._send_json(200, {"ok": True, "googleEnabled": bool(GOOGLE_CLIENT_ID)})
            return

        if path == "/api/auth/me":
            user = self._get_current_user()
            self._send_json(
                200,
                {
                    "user": user_row_to_public(user) if user else None,
                    "googleClientId": GOOGLE_CLIENT_ID,
                },
            )
            return

        if path == "/api/leaderboard":
            user = self._get_current_user()
            payload = build_leaderboard_payload(user["id"] if user else None)
            self._send_json(200, payload)
            return

        self._send_json(404, {"error": "接口不存在"})

    def do_POST(self) -> None:
        path = self._route_path()
        ip = self._client_ip()

        if path == "/api/auth/register":
            if not check_rate_limit(f"reg:{ip}", 12, 60):
                self._send_json(429, {"error": "操作过于频繁，请稍后再试"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求无效"})
                return

            username = str(body.get("username", "")).strip()
            email = str(body.get("email", "")).strip().lower()
            password = str(body.get("password", ""))
            display_name = str(body.get("displayName", "")).strip() or username

            if not USERNAME_RE.match(username):
                self._send_json(400, {"error": "用户名需为 2-24 位中英文、数字、下划线或短横线"})
                return
            if email and not EMAIL_RE.match(email):
                self._send_json(400, {"error": "邮箱格式不正确"})
                return
            if len(password) < 6 or len(password) > 72:
                self._send_json(400, {"error": "密码长度需在 6-72 位之间"})
                return
            display_name = display_name[:24]

            now = int(time.time())
            pw_hash = hash_password(password)
            with db_lock:
                conn = get_conn()
                try:
                    existing = conn.execute(
                        "SELECT id, username, email FROM users WHERE lower(username) = lower(?) OR (? != '' AND lower(email) = ?)",
                        (username, email, email),
                    ).fetchone()
                    if existing:
                        if existing["username"] and existing["username"].lower() == username.lower():
                            self._send_json(409, {"error": "该用户名已被注册，请换一个或直接登录"})
                        else:
                            self._send_json(409, {"error": "该邮箱已被注册，请直接登录"})
                        return

                    cur = conn.execute(
                        """
                        INSERT INTO users(username, email, display_name, password_hash, provider, created_at, updated_at)
                        VALUES (?, ?, ?, ?, 'local', ?, ?)
                        """,
                        (username, email or None, display_name, pw_hash, now, now),
                    )
                    uid = cur.lastrowid
                    token = create_session(conn, int(uid))
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                    conn.commit()
                finally:
                    conn.close()

            self._send_json(201, {"user": user_row_to_public(row)}, [self._make_cookie_header(token)])
            return

        if path == "/api/auth/login":
            if not check_rate_limit(f"login:{ip}", 20, 60):
                self._send_json(429, {"error": "尝试次数过多，请 1 分钟后再试"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求无效"})
                return

            account = str(body.get("account", "")).strip()
            password = str(body.get("password", ""))
            if not account or not password:
                self._send_json(400, {"error": "请输入用户名/邮箱与密码"})
                return

            with db_lock:
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT * FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)",
                        (account, account),
                    ).fetchone()
                    if not row:
                        self._send_json(401, {"error": "账号或密码错误"})
                        return
                    if not row["password_hash"]:
                        self._send_json(401, {"error": "该邮箱通过 Google 注册，请点击下方 Google 一键登录"})
                        return
                    if not verify_password(password, row["password_hash"]):
                        self._send_json(401, {"error": "账号或密码错误"})
                        return
                    token = create_session(conn, int(row["id"]))
                    conn.commit()
                finally:
                    conn.close()

            self._send_json(200, {"user": user_row_to_public(row)}, [self._make_cookie_header(token)])
            return

        if path == "/api/auth/google":
            if not check_rate_limit(f"google:{ip}", 20, 60):
                self._send_json(429, {"error": "请求过于频繁，请稍后再试"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求无效"})
                return

            credential = str(body.get("credential", "")).strip()
            if not credential:
                self._send_json(400, {"error": "缺少 Google 登录凭证"})
                return

            info, gerr = verify_google_id_token(credential)
            if gerr or info is None:
                self._send_json(401, {"error": gerr or "Google 认证失败"})
                return

            now = int(time.time())
            with db_lock:
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT * FROM users WHERE google_sub = ? OR lower(email) = ?",
                        (info["sub"], info["email"]),
                    ).fetchone()
                    if row:
                        conn.execute(
                            "UPDATE users SET google_sub = ?, avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END, updated_at = ? WHERE id = ?",
                            (info["sub"], info["picture"], info["picture"], now, row["id"]),
                        )
                        uid = int(row["id"])
                    else:
                        base_name = re.sub(r"[^a-zA-Z0-9_-]", "", info["email"].split("@")[0])[:16] or "player"
                        uname = f"{base_name}_{secrets.token_hex(2)}"
                        cur = conn.execute(
                            """
                            INSERT INTO users(username, email, google_sub, display_name, avatar_url, provider, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, 'google', ?, ?)
                            """,
                            (uname, info["email"], info["sub"], info["name"], info["picture"], now, now),
                        )
                        uid = int(cur.lastrowid)
                    token = create_session(conn, uid)
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                    conn.commit()
                finally:
                    conn.close()

            self._send_json(200, {"user": user_row_to_public(row)}, [self._make_cookie_header(token)])
            return

        if path == "/api/auth/logout":
            token = self._get_session_token()
            if token:
                with db_lock:
                    conn = get_conn()
                    try:
                        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_token(token),))
                        conn.commit()
                    finally:
                        conn.close()
            self._send_json(200, {"ok": True}, [self._make_cookie_header("", clear=True)])
            return

        if path == "/api/auth/profile":
            user = self._get_current_user()
            if not user:
                self._send_json(401, {"error": "请先登录"})
                return
            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求无效"})
                return
            display_name = str(body.get("displayName", "")).strip()
            if len(display_name) < 2 or len(display_name) > 24:
                self._send_json(400, {"error": "昵称长度需为 2-24 个字符"})
                return
            with db_lock:
                conn = get_conn()
                try:
                    conn.execute(
                        "UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?",
                        (display_name, int(time.time()), user["id"]),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                    conn.commit()
                finally:
                    conn.close()
            invalidate_leaderboard_cache()
            self._send_json(200, {"user": user_row_to_public(row)})
            return

        if path == "/api/runs":
            user = self._get_current_user()
            if not user:
                self._send_json(401, {"error": "请先登录后再提交天梯成绩"})
                return
            if not check_rate_limit(f"run:{user['id']}", 6, 30):
                self._send_json(429, {"error": "提交过于频繁，请稍后再试"})
                return

            body, err = self._read_json()
            if err or body is None:
                self._send_json(400, {"error": err or "请求无效"})
                return

            control_mode = str(body.get("controlMode", ""))
            duration = int(body.get("duration", -1))
            if control_mode != "camera" or duration != 0:
                self._send_json(400, {"error": "仅「摄像头体感 + 不限时模式」的成绩可计入天梯排名"})
                return

            try:
                score = int(body.get("score", 0))
                walls_cleared = int(body.get("wallsCleared", 0))
                walls_total = int(body.get("wallsTotal", 0))
                perfects = int(body.get("perfects", 0))
                stars_caught = int(body.get("starsCaught", 0))
                max_combo = int(body.get("maxCombo", 0))
                elapsed_sec = float(body.get("elapsedSec", 0))
                calories = float(body.get("calories", 0))
                player_count = int(body.get("playerCount", 1))
                hero_id = str(body.get("heroId", "classic"))[:32]
            except (TypeError, ValueError):
                self._send_json(400, {"error": "成绩参数格式错误"})
                return

            # Anti-cheat plausibility checks
            if elapsed_sec < 5.0 or score <= 0:
                self._send_json(400, {"error": "本局有效时长不足 5 秒或积分为 0，暂不计入天梯"})
                return
            if walls_cleared < 0 or perfects < 0 or stars_caught < 0 or max_combo < 0:
                self._send_json(400, {"error": "成绩数据异常"})
                return
            max_plausible = max(600, walls_cleared * 380 + stars_caught * 120 + 600)
            if score > max_plausible or (score / max(elapsed_sec, 10.0)) > 140.0:
                self._send_json(400, {"error": "成绩校验未通过"})
                return

            now = int(time.time())
            with db_lock:
                conn = get_conn()
                try:
                    prev_row = conn.execute(
                        "SELECT COALESCE(MAX(score), 0) AS prev_best FROM runs WHERE user_id = ?",
                        (user["id"],),
                    ).fetchone()
                    prev_best = int(prev_row["prev_best"]) if prev_row else 0

                    cur = conn.execute(
                        """
                        INSERT INTO runs(
                            user_id, score, walls_cleared, walls_total, perfects,
                            stars_caught, max_combo, elapsed_sec, calories, hero_id, player_count, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            user["id"],
                            score,
                            walls_cleared,
                            max(walls_cleared, walls_total),
                            min(perfects, max(walls_cleared, perfects)),
                            stars_caught,
                            max_combo,
                            round(elapsed_sec, 1),
                            round(max(0.0, calories), 1),
                            hero_id,
                            2 if player_count == 2 else 1,
                            now,
                        ),
                    )
                    run_id = int(cur.lastrowid)
                    conn.commit()
                finally:
                    conn.close()

            invalidate_leaderboard_cache()
            lb = build_leaderboard_payload(int(user["id"]))
            me = lb["me"] or {}
            self._send_json(
                201,
                {
                    "runId": run_id,
                    "isNewBest": score > prev_best,
                    "prevBestScore": prev_best,
                    "bestRank": me.get("bestRank"),
                    "bestScore": me.get("bestScore", score),
                    "totalRank": me.get("totalRank"),
                    "totalScore": me.get("totalScore", score),
                    "leaderboard": lb,
                },
            )
            return

        self._send_json(404, {"error": "接口不存在"})


def main() -> None:
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), PoseRushHandler)
    print(f"Great Wall Pose Rush API listening on http://{HOST}:{PORT} (DB: {DB_PATH})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
