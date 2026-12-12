"""The bench's steps in plain words, shared by the bench (prints progress) and the API (checklist).

Progress protocol on stdout, one line each:
    STEP <key> start
    STEP <key> done | <one-line result>
"""

STEPS = [
    ("bytes", "Message size",
     "Builds every kind of message for real and counts its bytes; compares with other designs."),
    ("speed", "Gateway speed",
     "Replays one recorded rainy city day through a fresh gateway and times all 7 checks on one laptop core."),
    ("big_thieves", "Big thieves working together",
     "Fake cities with 1, 2, 5, 10 and 15 homes on one street hiding 70% each, watched for 5 days."),
    ("small_thieves", "Small, slow thieves",
     "Fake cities with 1, 2 and 5 homes on one street hiding only 20% each, watched for 5 days."),
    ("theft_size", "How small can a thief be?",
     "One thief hiding 10% up to 90% of his usage: how soon is he named?"),
    ("false_alarms", "False alarms",
     "10 honest cities for 7 days, sunny and rainy radio: does anyone get blamed wrongly?"),
    ("blackout", "Smart blackout attacker",
     "A hacked control room sends OFFs just under the 10-minute limit, every 10 minutes, for 4 hours: "
     "old fuse versus new rules."),
    ("save", "Save the results",
     "Writes summary.json, the CSV files and the charts to bench/out/."),
]
TITLES = {k: t for k, t, _ in STEPS}


def start(key: str) -> None:
    print(f"STEP {key} start", flush=True)


def done(key: str, result: str) -> None:
    print(f"STEP {key} done | {result}", flush=True)
