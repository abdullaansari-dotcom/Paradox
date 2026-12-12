# Red-team scripts

Attacks against our OWN SilentShield, for measurement. **Scope: only our code and
our own local servers on this laptop.** Nothing here touches any external system.

Run each from the repo root (they print JSON and also write it to
`docs/redteam/results/`):

```powershell
.venv\Scripts\python -m redteam.r01_cross_id_seal_guessing
.venv\Scripts\python -m redteam.r02_rate_limit_silencing
.venv\Scripts\python -m redteam.r03_slow_drip_disconnect
.venv\Scripts\python -m redteam.r04_stealth_theft
.venv\Scripts\python -m redteam.r05_api_surface          # needs the API copy on :8001
.venv\Scripts\python -m redteam.r06_negative_energy_crash
```

| Script | Angle | Headline result |
|---|---|---|
| r01 | gateway-wide seal guessing | all forgeries fail, but **no city-wide alert** |
| r02 | silence a meter by burning its rate-limit tickets | detected instantly (`FLOOD`), no energy lost |
| r03 | slow-drip mass disconnect under the breaker | **72 homes dark, 0 alerts** (the gap) |
| r04 | small / slow theft | not named at house level (known physics limit) |
| r05 | demo API surface (local :8001 only) | unauth control; junk input safely rejected |
| r06 | negative-energy crash | **reproducible crash** when a whole transformer is off |

`r05` only ever talks to `SS_API` (default `http://127.0.0.1:8001`) and **refuses
to run against :8000** so the team's live demo is never disturbed. Start the
red-team API copy with:

```powershell
.venv\Scripts\python -m uvicorn silentshield.api.app:app --port 8001
```

Findings, ranked, with proposed fixes: `../docs/redteam/REPORT.md`.
`common.py` holds the shared harness (fresh sim, inject/jam helpers, result saver).
