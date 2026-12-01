# Power Scaling App

A local website where you type in any two combatants and an AI decides who wins. It runs on your own computer only, at http://127.0.0.1:5000.

## Quick start

You need Python 3.10 or newer and an OpenRouter account.

```bash
cd power-scaling-app
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # then fill in the values
python main.py
```

Open http://127.0.0.1:5000.

In `.env`, set `OPENROUTER_API_KEY` to a key from https://openrouter.ai/keys and `OPENROUTER_MODEL` to a free model from https://openrouter.ai/models?max_price=0. Never commit `.env`; it is already in `.gitignore`.

Free models need one OpenRouter setting: in https://openrouter.ai/settings/privacy, allow free models to use providers that may train on prompts. Without it, requests can fail with a "no endpoints found" error.

To check the OpenRouter connection, run `python test_openrouter.py`. It sends one request and prints the reply.

`FLASK_DEBUG=1 python main.py` turns on Flask's debugger and auto-reload. Only use it on your own machine.
