"""Phase 7 tests: every attack in the lab is stopped, and a normal day stays quiet."""

import pytest

from silentshield.attacks.lab import ATTACKS, run

ATTACK_CODES = [c for c in ATTACKS if c != "CONTROL"]


def test_there_are_ten_attacks():
    assert ATTACK_CODES == [f"A{i}" for i in range(1, 11)]


@pytest.mark.parametrize("code", ATTACK_CODES)
def test_every_attack_is_stopped(code):
    card = run(code)
    assert card.stopped, f"{code} got through: {card.reasons}"
    assert card.attacker and card.defence and card.stopped_by


def test_normal_rainy_day_raises_nothing():
    card = run("CONTROL")
    assert card.stopped and card.alerts == []


def test_captured_meter_passes_crypto_but_not_physics():
    """A7 is the point of the project: crypto says genuine, the witness says thief."""
    card = run("A7")
    assert card.reasons["crypto: ACCEPTED"] > 0
    assert "QUARANTINED:TRUST_LOW (#17)" in card.alerts


def test_mass_blackout_is_contained():
    card = run("A6")
    assert card.reasons["houses dark"] <= 9
    assert "MASS_DISCONNECT_BLOCKED" in card.alerts


def test_flood_cannot_silence_the_real_meter():
    card = run("A8")
    assert card.stopped
    assert card.reasons.get("RATE_LIMIT", 0) == 0           # v5: fakes never spend tickets
    assert card.reasons["TAG_FAIL"] == 500                  # they all break at the seal


def test_cards_are_json_ready_for_the_ui():
    import json
    json.dumps(run("A2").to_dict())


# ---------------------------------------------------------------- Phase 13: picture data on every card
@pytest.mark.parametrize("code", list(ATTACKS))
def test_every_card_has_picture_data(code):
    v = run(code).visual
    assert v["scene"] and v["try"] and v["stop_label"] and v["stop_reason"] and v["result"]
    if v.get("gates"):
        assert [g["n"] for g in v["gates"]] == list(range(1, 8))
        assert sum(g["state"] == "stop" for g in v["gates"]) <= 1


def test_eavesdrop_card_shows_the_real_gibberish():
    """A1: what the attacker wanted vs the real locked bytes he actually sees."""
    card = run("A1")
    v = card.visual
    assert "kWh" in v["wanted"]
    hexes = v["packet"]["hex"]
    assert len(hexes) == 16 and v["packet"]["size"] == 16
    locked = next(p for p in v["packet"]["parts"] if p["name"] == "Locked data")
    assert v["seen"] == " ".join(hexes[locked["start"]:locked["end"]])
    assert v["seen"].replace(" ", "") not in v["wanted"]


def test_tamper_card_highlights_the_flipped_byte_and_seal_gate():
    v = run("A2").visual
    assert v["flip"]["before"] != v["flip"]["after"]
    assert v["packet"]["hex"][v["flip"]["byte"]] == v["flip"]["after"]
    assert next(g for g in v["gates"] if g["state"] == "stop")["n"] == 5      # the seal check (v5 order)


def test_replay_card_stops_at_the_token_gate():
    v = run("A4").visual
    assert next(g for g in v["gates"] if g["state"] == "stop")["n"] == 4      # replay window (v5 order)
    assert v["token"]["replayed"] < v["token"]["latest"]


def test_rigged_meter_card_has_a_falling_trust_timeline():
    v = run("A7").visual
    assert all(g["state"] == "pass" for g in v["gates"])                      # crypto says genuine
    trusts = [p["trust"] for p in v["series"] if "trust" in p]
    assert trusts[0] > trusts[-1] and trusts[-1] < 20
    assert any(p["sent_kwh"] > p["reported_kwh"] + p["expected_loss_kwh"] for p in v["series"])


def test_mass_blackout_card_counts_add_up():
    v = run("A6").visual
    c = {x["label"]: x["value"] for x in v["counts"]}
    assert c["let through"] + c["held for a supervisor"] == c["OFF commands sent"]
