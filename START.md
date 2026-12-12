# How to run SilentShield v2 on a new laptop

## You need
- **Python 3.13** (3.11 or newer should work): https://www.python.org/downloads/ (tick "Add Python to PATH")
- **Node.js 20 or newer** (built on Node 26): https://nodejs.org/

## One-time setup (PowerShell, in the unzipped folder)

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
npm --prefix ui install
```

## Every time: start it (2 PowerShell windows, both in the unzipped folder)

Window 1 · the API (wait for "Application startup complete"; the first start prepares the demo, about 30–150 s):

```powershell
.venv\Scripts\python -m uvicorn silentshield.api.app:app --port 8000
```

Window 2 · the website:

```powershell
npm --prefix ui run dev
```

Then open **http://localhost:5173**

## Optional
- Run all tests: `.venv\Scripts\python -m pytest -q` (about 2–10 min)
- Re-run the measurements: Proof page → "Re-run measurements" (a few minutes)
- If PowerShell refuses to run scripts: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`
