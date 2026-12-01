"""Power Scaling App: type in two combatants and an AI decides who wins.

Run with `python main.py` and open http://127.0.0.1:5000.
"""
import json
import logging
import os
import secrets
import sqlite3
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from flask_wtf.csrf import CSRFError, CSRFProtect
from werkzeug.exceptions import HTTPException

import battle_ai
from battle_ai import BattleError

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", override=True)  # .env wins over values left in the terminal.

# The debugger lets anyone who can open the page run Python code, so it's off unless FLASK_DEBUG=1.
DEBUG = os.environ.get("FLASK_DEBUG") == "1"
MAX_NAME_CHARS = battle_ai.MAX_NAME_CHARS

# Status code for each BattleError kind. The message comes from BattleError itself.
ERROR_STATUS = {
    "no_key": 500,
    "rate_minute": 429,
    "rate_day": 429,
    "timeout": 504,
    "bad_answer": 502,
    "unavailable": 503,
}

log = logging.getLogger(__name__)

app = Flask(__name__)
app.config.update(
    # Signs the session cookie that holds the CSRF token. A new key each start is fine for a local
    # app: an open page just needs reloading after a restart.
    SECRET_KEY=secrets.token_hex(32),
    DATABASE=BASE_DIR / "battles.db",
    MAX_CONTENT_LENGTH=4096,  # Two names fit easily. Bigger bodies get a 413.
    # Only answer to the loopback names. This blocks DNS rebinding, where another website points
    # its own domain at 127.0.0.1 so its scripts can read the page and the CSRF token.
    TRUSTED_HOSTS=["127.0.0.1", "localhost"],
    SESSION_COOKIE_SAMESITE="Lax",
    # The token lasts as long as the browser session, so a page left open for hours still works.
    WTF_CSRF_TIME_LIMIT=None,
)
# Checks the X-CSRFToken header on every POST, so other websites open in the browser can't start
# fights and use up the day's free requests.
csrf = CSRFProtect(app)


# ---------- Saved results ----------

def db():
    conn = sqlite3.connect(app.config["DATABASE"])
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS battles (
                key_a TEXT NOT NULL,
                key_b TEXT NOT NULL,
                name_a TEXT NOT NULL,
                name_b TEXT NOT NULL,
                result TEXT NOT NULL,
                model TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (key_a, key_b)
            )
            """
        )
    conn.close()


def matchup_key(a, b):
    """The two lowercased names in alphabetical order, and whether the typed order was swapped."""
    key_a, key_b = a.casefold(), b.casefold()
    if key_a <= key_b:
        return key_a, key_b, False
    return key_b, key_a, True


def swap_sides(result):
    """The same result with fighter A and fighter B switched."""
    swapped = dict(result)
    swapped["fighter_a"], swapped["fighter_b"] = result["fighter_b"], result["fighter_a"]
    swapped["stats"] = {"a": result["stats"]["b"], "b": result["stats"]["a"]}
    swapped["winner"] = {"a": "b", "b": "a"}.get(result["winner"], result["winner"])
    return swapped


def load_result(key_a, key_b):
    conn = db()
    try:
        row = conn.execute(
            "SELECT result, model, created_at FROM battles WHERE key_a = ? AND key_b = ?",
            (key_a, key_b),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return None
    try:
        return json.loads(row["result"]), row["model"], row["created_at"]
    except ValueError:
        log.warning("Saved result for %r vs %r is unreadable, fighting again", key_a, key_b)
        return None


def save_result(key_a, key_b, name_a, name_b, result, model):
    """Saves a result in alphabetical order, replacing any older one. Returns the time saved."""
    created_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    conn = db()
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO battles (key_a, key_b, name_a, name_b, result, model, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (key_a, key_b) DO UPDATE SET
                    name_a = excluded.name_a, name_b = excluded.name_b,
                    result = excluded.result, model = excluded.model,
                    created_at = excluded.created_at
                """,
                (key_a, key_b, name_a, name_b, json.dumps(result, ensure_ascii=False), model,
                 created_at),
            )
    finally:
        conn.close()
    return created_at


# ---------- Input checks ----------

class BadInput(Exception):
    """The request can't be used. The message is shown on the page."""


def clean_name(value, label):
    """A name trimmed, with repeated spaces collapsed. Raises BadInput if it can't be used."""
    if value is None:
        raise BadInput(f"Enter a name for {label}.")
    if not isinstance(value, str):
        raise BadInput(f"{label} must be text.")
    # Checked before collapsing spaces, because that would quietly turn tabs and newlines into spaces.
    if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        raise BadInput(f"{label} contains characters that aren't allowed.")
    name = " ".join(value.split())
    if not name:
        raise BadInput(f"Enter a name for {label}.")
    if len(name) > MAX_NAME_CHARS:
        raise BadInput(f"{label} must be {MAX_NAME_CHARS} characters or fewer.")
    return name


def read_battle_request():
    """(a, b, fresh) from the JSON body, or raises BadInput."""
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise BadInput('Send JSON like {"a": "Goku", "b": "Superman"}.')
    a = clean_name(body.get("a"), "Fighter A")
    b = clean_name(body.get("b"), "Fighter B")
    fresh = body.get("fresh", False)
    if not isinstance(fresh, bool):
        raise BadInput('"fresh" must be true or false.')
    return a, b, fresh


def error_response(message, status, kind):
    return jsonify({"error": message, "kind": kind}), status


# ---------- Routes ----------

@app.get("/")
def index():
    return render_template("index.html", max_name_chars=MAX_NAME_CHARS)


@app.post("/api/battle")
def battle():
    try:
        a, b, fresh = read_battle_request()
    except BadInput as exc:
        return error_response(str(exc), 400, "bad_input")

    key_a, key_b, swapped = matchup_key(a, b)
    saved = None if fresh else load_result(key_a, key_b)
    if saved:
        result, model, created_at = saved
        cached = True
    else:
        try:
            # The AI is always asked in alphabetical order, so the saved copy matches the key.
            first, second = (b, a) if swapped else (a, b)
            result, model = battle_ai.run_battle(first, second)
        except BattleError as exc:
            return error_response(exc.message, ERROR_STATUS[exc.kind], exc.kind)
        except ValueError as exc:  # Names are checked above, so this shouldn't happen.
            return error_response(str(exc).capitalize() + ".", 400, "bad_input")
        created_at = save_result(key_a, key_b, first, second, result, model)
        cached = False

    if swapped:
        result = swap_sides(result)
    return jsonify({"result": result, "model": model, "cached": cached, "saved_at": created_at})


# ---------- Errors ----------

@app.errorhandler(CSRFError)
def csrf_error(exc):
    log.warning("CSRF check failed: %s", exc.description)
    return error_response("The page is out of date. Reload it and try again.", 400, "csrf")


@app.errorhandler(HTTPException)
def http_error(exc):
    # The API always answers in JSON so the page can show the message. Other pages keep Flask's.
    if request.path.startswith("/api/"):
        return error_response(exc.description, exc.code, "http")
    return exc


@app.errorhandler(Exception)
def unexpected_error(exc):
    log.exception("Unexpected error")
    if request.path.startswith("/api/"):
        return error_response("Something went wrong. Try again.", 500, "server")
    return "Something went wrong.", 500


logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
init_db()

if __name__ == "__main__":
    # Loopback only, so other machines can't reach the app. Never use 0.0.0.0.
    app.run(host="127.0.0.1", port=5000, debug=DEBUG)
