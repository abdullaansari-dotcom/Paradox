"""Phase 3 tests: the bad network, and why running totals survive it."""

from silentshield.crypto.keys import KeyStore, demo_master_key
from silentshield.crypto.packet import decode_total, open_message
from silentshield.devices.meter import SmartMeter
from silentshield.net.link import Link, LinkConfig

PACKET = bytes(range(16))


def send_many(link, n=10_000):
    for i in range(n):
        link.send(PACKET, now=0)
    return link.deliver(now=100)


def test_perfect_link_delivers_everything_once():
    assert len(send_many(Link(LinkConfig.perfect()))) == 10_000


def test_drop_loses_about_the_right_share():
    link = Link(LinkConfig(drop=0.10))
    delivered = send_many(link)
    assert 8_800 < len(delivered) < 9_200
    assert link.stats.dropped == 10_000 - len(delivered)


def test_duplicate_makes_extra_copies():
    delivered = send_many(Link(LinkConfig(duplicate=0.05)))
    assert 10_300 < len(delivered) < 10_700


def test_corrupt_changes_bytes():
    delivered = send_many(Link(LinkConfig(corrupt=0.05)))
    changed = sum(p != PACKET for p in delivered)
    assert 300 < changed < 700


def test_delay_makes_messages_arrive_out_of_order():
    link = Link(LinkConfig(delay=0.3, max_delay_ticks=3))
    for i in range(200):
        link.send(i.to_bytes(2, "big"), now=i)
    arrived = []
    for t in range(210):
        arrived += [int.from_bytes(p, "big") for p in link.deliver(now=t)]
    assert sorted(arrived) == list(range(200))             # nothing lost
    assert arrived != sorted(arrived)                       # but order is scrambled


def test_late_message_is_held_until_it_arrives():
    link = Link(LinkConfig(delay=1.0, max_delay_ticks=1))
    link.send(PACKET, now=0)
    assert link.deliver(now=0) == []
    assert link.in_flight() == 1
    assert link.deliver(now=1) == [PACKET]


def test_outage_drops_everything():
    link = Link()
    link.down = True
    assert send_many(link, 100) == []


def test_same_seed_same_chaos():
    a = send_many(Link(LinkConfig.bengaluru_rain()))
    b = send_many(Link(LinkConfig.bengaluru_rain()))
    assert a == b


def test_noise_shows_up_as_tag_fail_at_the_gateway():
    store = KeyStore(demo_master_key(seed=42))
    meter = SmartMeter.install(47, store.register(47))
    link = Link(LinkConfig(corrupt=1.0))
    meter.add_usage(1.0)
    link.send(meter.report(), now=0)
    (packet,) = link.deliver(now=0)
    assert not open_message(packet, store.key_for).ok


def test_lost_messages_lose_no_energy():
    """Running totals heal gaps: with 30% of messages lost, the energy adds up exactly."""
    store = KeyStore(demo_master_key(seed=42))
    meter = SmartMeter.install(47, store.register(47))
    link = Link(LinkConfig(drop=0.30, seed=5))
    true_wh = 0
    received = []
    for t in range(200):
        meter.add_usage(0.25)
        true_wh += 250
        link.send(meter.report(), now=t)
        for p in link.deliver(now=t):
            opened = open_message(p, store.key_for)
            assert opened.ok
            store.mark_verified(opened.header)
            received.append(decode_total(opened.payload))
    assert link.stats.dropped > 40                         # lots really were lost
    assert received[-1] - received[0] == true_wh - received[0]   # yet nothing is missing between first and last
