# SilentShield

Lightweight security for a city's smart electricity meters (simulation). Team PARADOX, PS4: Protecting the City's Data.

## Run it

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m pytest
.venv\Scripts\python -m uvicorn silentshield.api.app:app --reload
```

Then open http://127.0.0.1:8000/health

See `PLAN.md` for the design and build phases.
