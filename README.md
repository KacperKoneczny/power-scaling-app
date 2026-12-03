# Power Scaling App

A local website where you type in any two combatants and an AI decides who wins, in the style of Death Battle. It gives a profile of each fighter, stat ratings, a short fight scene and a verdict. It runs on your own computer only, at http://127.0.0.1:5000.

## Quick start

You need Python 3.10 or newer and an OpenRouter account.

**Mac (Terminal)**

```bash
cd power-scaling-app
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

**Windows (PowerShell)**

```powershell
cd power-scaling-app
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Create a file called `.env` in the project folder:

```
OPENROUTER_API_KEY=your-key-here
OPENROUTER_MODEL=nvidia/nemotron-3.5-super-vl:free
OPENROUTER_FALLBACK_MODELS=openrouter/free
```

Get the key from https://openrouter.ai/keys. Never commit `.env`; it is already in `.gitignore`.

Then start the app and open http://127.0.0.1:5000:

```bash
python main.py
```

`FLASK_DEBUG=1 python main.py` turns on Flask's debugger and auto-reload. Only use it on your own machine. In PowerShell, use `$env:FLASK_DEBUG = "1"; python main.py` instead. The variable stays set for that PowerShell window, and `Remove-Item Env:FLASK_DEBUG` turns it off.

Once the venv is active, `python main.py`, `python battle_ai.py ...`, `python research.py ...` and `python smoke_test.py` work the same in Terminal and PowerShell.

## OpenRouter settings

**Privacy setting.** Free models need one change: in https://openrouter.ai/settings/privacy, allow free models to use providers that may train on prompts. Without it, requests can fail with a "no endpoints found" error. The only things sent are the two names and the wiki notes about them.

**Free limits.** Free models allow 20 requests a minute. Per day, you get 50 requests if you have bought less than 10 credits in total, or 1000 if you have bought at least 10. A fight usually takes one request. It takes two or three if the AI calls a draw (it is asked once more) or its answer is unreadable (it is retried once). Repeat matchups come from `battles.db` and cost nothing. **Fight again** always asks the AI.

**Changing the model.** Pick a free model from https://openrouter.ai/models?max_price=0 and put its ID in `OPENROUTER_MODEL`. `OPENROUTER_FALLBACK_MODELS` is a comma-separated list that OpenRouter tries in order when the main model is down or busy. OpenRouter accepts at most 3 models in total, so only the first two fallbacks are used. Keep `OPENROUTER_MODEL` to one model ID and put the others in the fallback list, so the order is clear. Restart the app after editing `.env`.

To try a model from the terminal without the website:

```bash
python battle_ai.py "Goku" "Superman"
python battle_ai.py "Goku" "Superman" --model baidu/ernie-5.5-flash-preview:free
python battle_ai.py "Goku" "Superman" --no-wiki
```

## Wiki lookups

Before a new fight, each fighter is looked up on [VS Battles Wiki](https://vsbattles.fandom.com), then [Wikipedia](https://en.wikipedia.org). The AI gets the facts as notes, so it knows the right version, feats and power levels even for fighters it barely knows. Both wikis have free APIs, so no key is needed. Each card on the page links to the page used, or says the profile is from the AI's own knowledge.

- Only exact page titles are used (ignoring capitals), so "goose" never picks the Untitled Goose Game goose.
- A name starting with "a" or "an", such as "a rock", means an ordinary thing, so Wikipedia is tried first.
- On Wikipedia, leading words are dropped until a page is found: "a really angry badger" finds Badger.
- When VS Battles has several versions of a character, the most complete canon one is used ("Superman" gives Superman (Post-Crisis)). To choose a version, type its exact VS Battles page title, such as `Son Goku (DBS Manga)`.
- Lookups are saved in `battles.db`: a found page for 30 days, "nothing found" for 1 day.
- If a wiki is down, the fight goes ahead without notes.

To see what a lookup finds:

```bash
python research.py "Saitama" "a really angry badger"
```

## Tests

```bash
python smoke_test.py
```

This prints PASS or FAIL for each case and exits with code 1 if any failed. OpenRouter and the wikis are replaced with stand-ins, so it spends no requests and needs no internet. It uses a temporary database, so your saved fights in `battles.db` are left alone. It covers fights and the cache, input checks, CSRF, retries, stat clamping, draws, error messages and the wiki lookups.
