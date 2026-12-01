"""Power Scaling App: type in two combatants and an AI decides who wins.

Run with `python main.py` and open http://127.0.0.1:5000.
"""
import os
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", override=True)  # .env wins over values left in the terminal.

# The debugger lets anyone who can open the page run Python code, so it's off unless FLASK_DEBUG=1.
DEBUG = os.environ.get("FLASK_DEBUG") == "1"

app = Flask(__name__)


@app.get("/")
def index():
    # Placeholder until the battle page is built.
    return "Power Scaling App is running."


if __name__ == "__main__":
    # Loopback only, so other machines can't reach the app. Never use 0.0.0.0.
    app.run(host="127.0.0.1", port=5000, debug=DEBUG)
