"""Phase 6 tests: the transformer witness, trust scores and the line-hook watch."""

import pytest

from silentshield.crypto.packet import Action
from silentshield.commands.issuer import CommandIssuer
from silentshield.gateway.readings import ReadingBook
from silentshield.gateway.trust import Trust, TrustBook
from silentshield.gateway.witness import LossModel, MIN_FIT_HOURS
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

THIEF, NEIGHBOUR, TRANSFORMER = 17, 20, 9002      # houses 16-30 hang off transformer W1-T2


def alerts(sim, kind):
    return [dev for _, dev, k, _ in sim.gateway.log.alerts() if k == kind]


def innocents_ok(sim, guilty=()):
    """No honest house ever dropped out of TRUSTED."""
    return all(st is Trust.TRUSTED for h, st in sim.gateway.trust.status.items() if h not in guilty)


# ------------------------------------------------------------------ the reading book
def test_late_reading_goes_to_its_own_slot():
    book = ReadingBook()
    book.record(1, counter=1, arrival_slot=0, total_wh=100)
    book.record(1, counter=3, arrival_slot=2, total_wh=300)
    assert book.record(1, counter=2, arrival_slot=4, total_wh=200) == 1   # arrived late, measured in slot 1
    assert book.total_at(1, 1) == (200.0, 0.0)


def test_missing_reading_is_filled_in_with_an_error_bar():
    book = ReadingBook()
    book.record(1, 1, 0, 100)
    book.record(1, 3, 2, 500)                     # slot 1 was lost
    total, error = book.total_at(1, 1)
    assert total == 300.0 and error > 0           # straight line, but we admit we guessed
    assert book.total_at(1, 5) is None            # the future: unknown, not guessed


def test_token_jump_reanchors():
    """An ACK or ALARM used up a token: the next reading is still placed in the right slot."""
    book = ReadingBook()
    book.record(1, 1, 0, 100)
    assert book.record(1, 3, 1, 200) == 1          # token 2 was an ACK


# ------------------------------------------------------------------ normal line loss
def test_loss_model_learns_busy_wires_lose_more():
    m = LossModel()
    for sent in range(2, 2 + MIN_FIT_HOURS):
        m.learn(sent, 0.025 + 0.001 * sent)
    assert m.learned
    assert m.expected(10) == pytest.approx(0.035, abs=1e-6)
    assert m.expected(20) > m.expected(5)


def test_loss_model_refuses_to_learn_theft_as_normal():
    m = LossModel()
    for _ in range(50):
        m.learn(10, 0.12)                          # 12% "loss" is not physics, it's theft
    assert not m.learned


# ------------------------------------------------------------------ trust score
def test_one_bad_hour_never_makes_a_suspect():
    t = TrustBook()
    assert t.blame(5, share=1.0) is None
    assert t.status[5] is Trust.TRUSTED


def test_repeat_liar_sinks_fast_and_recovery_is_slow():
    t = TrustBook()
    changes = [t.blame(5, 1.0) for _ in range(5)]
    assert Trust.SUSPECT in changes and changes[-1] is Trust.QUARANTINED
    for _ in range(100):
        t.reward(5)
    assert t.status[5] is Trust.QUARANTINED        # only a human (inspector) can clear it


# ------------------------------------------------------------------ whole system
def test_honest_week_no_false_alarms():
    sim = Simulation()
    reports = sim.run_days(5)
    assert {r.status for r in reports} == {"CLEAN"}
    assert sim.gateway.log.alerts() == []


def test_honest_rainy_days_no_false_alarms():
    sim = Simulation(link=LinkConfig.bengaluru_rain())
    reports = sim.run_days(3)
    statuses = {r.status for r in reports}
    assert statuses <= {"CLEAN", "UNCERTAIN"}      # unsure hours are skipped, never guessed
    assert sim.gateway.log.alerts() == []


def test_meter_thief_is_named_and_quarantined():
    sim = Simulation()
    sim.run_days(2)                                # the gateway learns everyone's habits
    sim.steal(THIEF, 0.7)                          # owner hides 70% (hacked meter or bypass wire)
    sim.run_days(1)
    assert alerts(sim, "THEFT_SUSPECT") == [THIEF]
    assert THIEF in sim.gateway.quarantined
    assert innocents_ok(sim, guilty={THIEF})


def test_meter_thief_caught_even_in_rain():
    sim = Simulation(link=LinkConfig.bengaluru_rain())
    sim.run_days(2)
    sim.steal(THIEF, 0.7)
    sim.run_days(1)
    assert sim.gateway.quarantined.get(THIEF) == "TRUST_LOW"
    assert innocents_ok(sim, guilty={THIEF})


def test_line_hook_flags_the_transformer_and_blames_nobody():
    sim = Simulation()
    sim.run_days(2)
    sim.hook(TRANSFORMER, 1.0)                     # someone with NO meter on the line
    sim.run_hours(12)
    assert alerts(sim, "UNMETERED_LOAD") == [TRANSFORMER]
    assert not any(r.blamed for r in sim.reports)
    assert sim.gateway.quarantined == {}


def test_two_thieves_on_one_transformer_both_caught():
    sim = Simulation()
    sim.run_days(2)
    sim.steal(THIEF, 0.7)
    sim.steal(NEIGHBOUR, 0.7)
    sim.run_days(1)
    assert {THIEF, NEIGHBOUR} <= set(sim.gateway.quarantined)
    assert innocents_ok(sim, guilty={THIEF, NEIGHBOUR})


def test_small_thief_still_raises_the_transformer_alarm():
    """Honest limit: 30% theft hides inside a home's normal wobble, so we can't NAME him,
    but the energy still goes missing, so his transformer gets inspected."""
    sim = Simulation()
    sim.run_days(2)
    sim.steal(THIEF, 0.3)
    sim.run_days(1)
    assert TRANSFORMER in alerts(sim, "UNMETERED_LOAD")
    assert innocents_ok(sim)


def test_thief_from_day_one_cannot_hide():
    """No honest history to compare with: we can't name him, but the gap is never 'normal'."""
    sim = Simulation()
    sim.steal(THIEF, 0.7)
    sim.run_days(2)
    assert TRANSFORMER in alerts(sim, "UNMETERED_LOAD")
    assert innocents_ok(sim)


def test_switched_off_house_is_never_blamed():
    """The company switched a house OFF (Phase 5). It reads zero, but that's not theft,
    even when a hook on the same transformer makes the witness look for culprits."""
    sim = Simulation()
    sim.run_days(2)
    city_hall = CommandIssuer(sim.store)
    off = city_hall.issue(NEIGHBOUR, Action.OFF, now=sim.now)
    ack = sim.fleet.meters[NEIGHBOUR].handle_command(off, sim.now)
    sim.gateway.receive(ack, sim.now)              # gateway learns the relay is OFF from the sealed ACK
    assert NEIGHBOUR in sim.gateway.switched_off
    sim.hook(TRANSFORMER, 1.0)
    sim.run_hours(12)
    assert not any(h == NEIGHBOUR for r in sim.reports for h, _ in r.blamed)
    assert sim.gateway.trust.status[NEIGHBOUR] is Trust.TRUSTED
