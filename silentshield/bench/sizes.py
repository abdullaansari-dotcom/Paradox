"""Phase 8.1: bytes on air. Ours are MEASURED (real sealed packets); others are
ESTIMATES built from their published formats, with every assumption written down.

Only the message itself is counted. The radio adds its own framing, but that is
the same for every design, so it doesn't change the comparison.
"""

from __future__ import annotations

from silentshield.crypto.keys import demo_master_key, derive_device_key
from silentshield.crypto.packet import (
    Ack, Action, AlarmCode, CmdResult, Command, MsgClass, encode_ack, encode_alarm, encode_command,
    encode_total, seal_message,
)

METERS = 10_000_000          # 1 crore meters
READINGS_PER_DAY = 96        # one every 15 minutes
TOTAL_BYTES = 4              # the running total itself


def measured() -> list[dict]:
    """Seal one real message of every class and count its bytes."""
    key = derive_device_key(demo_master_key(1), 47)
    payloads = {
        MsgClass.READING: encode_total(123_456),
        MsgClass.ALARM: encode_alarm(AlarmCode.COVER_OPEN),
        MsgClass.COMMAND: encode_command(Command(Action.OFF, expires_at=600, approver=7)),
        MsgClass.ACK: encode_ack(Ack(12, CmdResult.DONE, False)),
    }
    rows = []
    for cls, payload in payloads.items():
        packet = seal_message(key, cls, 47, 1, payload)
        rows.append({"message": cls.name, "payload_bytes": len(payload),
                     "seal_bytes": len(packet) - 8 - len(payload), "total_bytes": len(packet)})
    return rows


def _json_https_example() -> int:
    body = '{"device_id":47,"counter":1234,"total_wh":123456,"ts":"2026-12-12T16:00:00Z"}'
    head = ("POST /api/readings HTTP/1.1\r\nHost: meters.example.in\r\n"
            "Content-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body))
    tls_record = 5 + 8 + 16              # TLS 1.2 AES-GCM record: header + explicit nonce + tag
    return len(head) + len(body) + tls_record


def compare_reading() -> list[dict]:
    """One reading, several designs. All give encryption + tamper-proofing."""
    ours = next(r["total_bytes"] for r in measured() if r["message"] == "READING")
    designs = [
        ("SilentShield (measured)", ours,
         "8 B header + 4 B total + 4 B seal (risk-sized)"),
        ("Same, 16 B seal on everything", 8 + TOTAL_BYTES + 16,
         "our format without risk-sized seals"),
        ("DTLS 1.2 record, AES-CCM", 13 + 8 + 16 + TOTAL_BYTES,
         "13 B record header + 8 B explicit nonce + 16 B tag + 4 B total; handshake NOT counted"),
        ("JSON over HTTPS (example)", _json_https_example(),
         "minimal HTTP POST + JSON body + TLS 1.2 record; handshake NOT counted"),
    ]
    rows = []
    for name, size, assumption in designs:
        gb_day = size * METERS * READINGS_PER_DAY / 1e9
        rows.append({"design": name, "bytes_per_reading": size, "gb_per_day_1crore": round(gb_day, 2),
                     "vs_ours": round(size / ours, 2), "assumption": assumption})
    return rows
