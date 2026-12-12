"""Smart hackers: the attacker who knows our limits."""
from silentshield.attacks.smart import creeping_blackout
from silentshield.gateway.breaker import CircuitBreaker, Gate
from silentshield.crypto.packet import Action


def test_creeping_blackout_old_fuse_misses_it_new_rules_catch_it():
    r = creeping_blackout("limit", hours=4)
    assert r["before"]["caught_minute"] is None                       # old fuse: no alert at all
    assert r["before"]["dark_share_final"] > 0.9                      # ... and almost the whole city goes dark
    assert r["after"]["caught_minute"] is not None and r["after"]["caught_minute"] <= 30
    assert r["after"]["alerts"][0]["kind"] == "CREEPING_BLACKOUT"
    assert r["after"]["dark_share_final"] <= 0.20 and r["after"]["hospital_on"]


def test_very_slow_attacker_hits_the_20_percent_cap():
    r = creeping_blackout("slow", hours=4)
    assert r["after"]["dark_share_final"] <= 0.20
    assert any(a["kind"] == "BLACKOUT_CAP_REACHED" for a in r["after"]["alerts"])


def test_dark_cap_counts_homes_switched_back_on():
    b = CircuitBreaker(area_size=100, slow_share=1.0)
    t = 0.0
    for dev in range(20):                       # 20 OFFs spread out: 20% = the cap, all allowed
        assert b.submit(dev, Action.OFF, b"", t) is Gate.SEND
        t += 30
    assert b.submit(99, Action.OFF, b"", t) is Gate.HELD and b.trip_reason == "DARK_CAP"
    b.supervisor_release()
    b2 = CircuitBreaker(area_size=100, slow_share=1.0)
    for dev in range(20):
        b2.submit(dev, Action.OFF, b"", dev * 30.0)
    b2.submit(0, Action.ON, b"", 700.0)          # one home back on -> room for one more OFF
    assert b2.submit(50, Action.OFF, b"", 800.0) is Gate.SEND


def test_clone_in_gap_is_caught_and_quarantined_in_both_orders():
    from silentshield.attacks.smart import clone_in_gap
    for order in ("late", "second"):
        r = clone_in_gap(order)
        v = [s["verdict"] for s in r["steps"] if s["verdict"]]
        assert v[0] == "ACCEPTED" and v[1] == "DUPLICATE"          # rain's exact copy: harmless
        assert not r["duplicate_punished"]
        assert r["clone_caught"] and r["quarantined"] and r["why"] == "CLONE_DETECTED"
        assert {"CLONE_DETECTED", "QUARANTINED:CLONE_DETECTED"} <= {a["kind"] for a in r["alerts"]}
        assert r["refused_after"] == 2                              # real meter AND hacker shut out
        dup_fp = r["steps"][1]["packet"]["fingerprint"]
        assert dup_fp == r["steps"][0]["packet"]["fingerprint"]     # duplicate = identical bytes



def test_stolen_key_cannot_lower_the_total():
    from silentshield.attacks.smart import stolen_key_lower
    r = stolen_key_lower()
    assert r["real"]["verdict"] == "ACCEPTED"
    assert r["fake"]["total_wh"] < r["real"]["total_wh"]
    assert r["fake"]["verdict"] == "TOTAL_WENT_DOWN"
    assert any(a["kind"] == "TOTAL_WENT_DOWN" for a in r["alerts"])
