"""Phase 4 tests: the gateway's 7 checks, the window, clones and alerts."""

import copy

import pytest

from silentshield.crypto.keys import KeyStore, demo_master_key, derive_device_key
from silentshield.devices.fleet import Fleet
from silentshield.devices.meter import SmartMeter
from silentshield.gateway.replay import WINDOW, ReplayWindow, Seen
from silentshield.gateway.verify import Gateway, Verdict
from silentshield.grid.model import City
from silentshield.net.link import Link, LinkConfig


@pytest.fixture
def store():
    return KeyStore(demo_master_key(seed=42))


@pytest.fixture
def meter(store):
    return SmartMeter.install(47, store.register(47))


@pytest.fixture
def gw(store, meter):
    return Gateway(store, roles={47: "house"})


def send(meter, kwh=0.3):
    meter.add_usage(kwh)
    return meter.report()


def flip(packet, byte=-1):
    b = bytearray(packet)
    b[byte] ^= 0x01
    return bytes(b)


# ------------------------------------------------------------------ happy path
def test_genuine_reading_is_accepted_and_logged(gw, meter):
    d = gw.receive(send(meter, 0.42), now=0)
    assert d.accepted and d.total_wh == 420
    assert gw.log.reason_counts() == {"ACCEPTED": 1}


def test_a_week_of_readings_all_accepted(gw, meter):
    for i in range(7 * 96):
        assert gw.receive(send(meter), now=i * 15).accepted


# ------------------------------------------------------------------ window
def test_network_duplicate_is_dropped_quietly(gw, meter):
    p = send(meter)
    assert gw.receive(p, now=0).accepted
    d = gw.receive(p, now=0)
    assert d.verdict is Verdict.DUPLICATE
    assert d.alert is None and gw.log.alerts() == []


def test_late_message_fills_its_gap(gw, meter):
    p1, p2, p3 = (send(meter) for _ in range(3))
    assert gw.receive(p1, 0).accepted
    assert gw.receive(p3, 15).accepted
    assert gw.receive(p2, 30).accepted                     # late, smaller total, still fine
    assert gw.receive(p2, 45).verdict is Verdict.DUPLICATE


def test_gateway_never_waits_for_a_lost_message(gw, meter):
    """#2 is lost forever; #3, #4, #5 must still be accepted (no head-of-line blocking)."""
    packets = [send(meter) for _ in range(5)]
    for i, p in enumerate(packets):
        if i == 1:
            continue
        assert gw.receive(p, i * 15).accepted


def test_replay_older_than_window_is_refused(gw, meter):
    first = send(meter)
    gw.receive(first, 0)
    for i in range(WINDOW + 5):
        gw.receive(send(meter), (i + 1) * 15)
    assert gw.receive(first, 10_000).verdict is Verdict.TOO_OLD


def test_fake_901_cannot_block_the_real_901(store, gw, meter):
    """Hacker guesses the next token and races the real meter with a made-up seal."""
    real = send(meter, 0.5)
    impostor = SmartMeter.install(47, derive_device_key(bytes(32), 47))
    impostor.counter = meter.counter - 1                    # same token number as `real`
    impostor.add_usage(0.01)
    fake = impostor.report()
    assert fake[:8] == real[:8]                             # identical header: same meter, same token
    assert gw.receive(fake, 0).verdict is Verdict.TAG_FAIL
    assert gw.receive(real, 0).accepted                    # the real one still gets in


def test_window_memory_stays_small():
    w = ReplayWindow()
    for c in range(1, 2000):
        w.mark(c, c.to_bytes(16, "big"))
    assert len(w.prints) == WINDOW
    assert w.memory_bytes() <= 4 + 8 + 4 * WINDOW


def test_window_check_never_changes_state():
    w = ReplayWindow()
    w.mark(10, bytes(16))
    before = (w.highest, w.bitmap, dict(w.prints))
    for c in (5, 10, 11, 500):
        w.check(c, bytes(16))
    assert (w.highest, w.bitmap, w.prints) == before
    assert w.check(11, bytes(16)) is Seen.NEW


# ------------------------------------------------------------------ clone
def test_clone_meter_is_detected_and_quarantined(gw, meter):
    clone = copy.deepcopy(meter)                            # attacker copied the whole meter + key
    meter.add_usage(0.5)
    clone.add_usage(0.01)                                   # clone under-reports
    real, fake = meter.report(), clone.report()
    assert gw.receive(fake, 0).accepted                     # clone wins the race...
    d = gw.receive(real, 0)
    assert d.verdict is Verdict.CLONE_DETECTED              # ...but the contradiction exposes it
    assert d.alert == "CLONE_DETECTED"
    assert 47 in gw.quarantined
    assert gw.receive(send(meter), 15).verdict is Verdict.QUARANTINED


# ------------------------------------------------------------------ sanity
def test_total_going_down_is_rejected_with_alert(gw, meter):
    meter.add_usage(5.0)
    assert gw.receive(meter.report(), 0).accepted
    meter.total_wh -= 3000                                  # thief with the key rolls the odometer back
    d = gw.receive(meter.report(), 15)
    assert d.verdict is Verdict.TOTAL_WENT_DOWN
    assert d.alert == "TOTAL_WENT_DOWN"


def test_impossible_jump_is_rejected(gw, meter):
    assert gw.receive(send(meter, 0.3), 0).accepted
    assert gw.receive(send(meter, 50.0), 15).verdict is Verdict.IMPOSSIBLE_JUMP


def test_transformer_can_carry_much_more_than_a_house(store):
    tr = SmartMeter.install(9001, store.register(9001), role="transformer")
    gw = Gateway(store, roles={9001: "transformer"})
    assert gw.receive(send(tr, 0.3), 0).accepted
    assert gw.receive(send(tr, 50.0), 15).accepted


# ------------------------------------------------------------------ other checks
def test_unknown_and_malformed(gw, store):
    stranger = SmartMeter.install(999, derive_device_key(demo_master_key(1), 999))
    assert gw.receive(send(stranger), 0).verdict is Verdict.UNKNOWN_DEVICE
    assert gw.receive(b"\x01\x00", 0).verdict is Verdict.MALFORMED


def test_fakes_never_spend_a_real_meters_tickets(gw, meter):
    """v5: broken-seal fakes die at the seal and do NOT use up the meter's tickets."""
    p = send(meter)
    verdicts = [gw.receive(flip(p, -1 - (i % 4)), now=0).verdict for i in range(50)]
    assert Verdict.RATE_LIMIT not in verdicts
    assert all(v is Verdict.TAG_FAIL for v in verdicts)
    assert gw.receive(send(meter), now=0).accepted          # the real meter still gets through


def test_a_proven_meter_sending_too_fast_hits_the_rate_limit(gw, meter):
    verdicts = [gw.receive(send(meter), now=0).verdict for _ in range(20)]
    assert verdicts.count(Verdict.ACCEPTED) == 8             # 8 tickets
    assert verdicts.count(Verdict.RATE_LIMIT) == 12


def test_cover_open_alarm_quarantines_meter(gw, meter):
    assert gw.receive(send(meter), 0).accepted
    d = gw.receive(meter.open_cover(), 15)
    assert d.accepted and d.alarm.name == "COVER_OPEN"
    assert gw.quarantined[47] == "COVER_OPEN"
    assert any(kind == "QUARANTINED:COVER_OPEN" for _, _, kind, _ in gw.log.alerts())


# ------------------------------------------------------------------ alerts: patterns only
def test_one_tag_fail_is_just_noise(gw, meter):
    d = gw.receive(flip(send(meter)), 0)
    assert d.verdict is Verdict.TAG_FAIL and d.alert is None


def test_five_tag_fails_in_an_hour_is_seal_guessing(gw, meter):
    alerts = [gw.receive(flip(send(meter)), now=i * 10).alert for i in range(5)]
    assert alerts[:4] == [None] * 4
    assert alerts[4] == "SEAL_GUESSING"


def test_repeated_old_replays_raise_replay_alert(gw, meter):
    old = [send(meter) for _ in range(3)]
    for p in old:
        gw.receive(p, 0)
    for i in range(WINDOW + 5):
        gw.receive(send(meter), (i + 1) * 15)
    t = 10_000
    alerts = [gw.receive(p, t + i).alert for i, p in enumerate(old)]
    assert alerts[-1] == "REPLAY_ATTACK"


# ------------------------------------------------------------------ the full rainy day
def test_rainy_day_counts_nothing_twice_and_raises_no_false_alarm(store):
    city = City()
    fleet = Fleet(city, store)
    gw = Gateway(store, Gateway.roles_from_city(city))
    link = Link(LinkConfig.bengaluru_rain())
    accepted = set()
    for t in range(city.slots_per_day()):
        _, packets = fleet.step()
        for p in packets:
            link.send(p, now=t)
        for p in link.deliver(now=t):
            d = gw.receive(p, now=t * 15)
            if d.accepted:
                key = (d.device_id, d.counter)
                assert key not in accepted, "something was counted twice"
                accepted.add(key)
    counts = gw.log.reason_counts()
    assert counts["DUPLICATE"] > 100                        # rain made plenty of copies...
    assert "CLONE_DETECTED" not in counts                   # ...none mistaken for clones
    assert gw.log.alerts() == []                            # and nobody got woken up
    assert gw.quarantined == {}
