"""Phase 8 charts (PNG, for slides). Palette: validated reference palette, light mode.

blue  #257de0 = series 1 (ours / thieves named)
orange #f47230 = series 2 (transformer flagged); below 3:1 contrast, so every bar is value-labelled
grey  #c2c2c2 = comparison designs (not ours)
"""

from __future__ import annotations

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

BLUE, ORANGE, GREY = "#257de0", "#f47230", "#c2c2c2"
INK, INK2, GRID, AXIS = "#191919", "#666666", "#e7e7e7", "#c2c2c2"


def _style(ax, title: str, subtitle: str) -> None:
    ax.set_title(title, loc="left", fontsize=14, color=INK, pad=24, fontweight="bold")
    ax.text(0, 1.02, subtitle, transform=ax.transAxes, fontsize=10, color=INK2, va="bottom")
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(AXIS)
    ax.tick_params(colors=INK2, labelsize=10)
    ax.set_axisbelow(True)


def bytes_chart(rows: list[dict], path: Path) -> None:
    rows = list(reversed(rows))                          # ours on top
    names = [r["design"] for r in rows]
    sizes = [r["bytes_per_reading"] for r in rows]
    colors = [BLUE if "SilentShield" in n else GREY for n in names]
    fig, ax = plt.subplots(figsize=(9, 4.2), dpi=150)
    ax.barh(names, sizes, color=colors, height=0.6, edgecolor="white", linewidth=2)
    for y, r in enumerate(rows):
        ax.text(r["bytes_per_reading"] + 3, y,
                f'{r["bytes_per_reading"]} B   ·   {r["gb_per_day_1crore"]:g} GB/day for 1 crore meters',
                va="center", fontsize=10, color=INK)
    ax.xaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_xlim(0, max(sizes) * 1.9)
    ax.set_xlabel("bytes per encrypted, tamper-proof reading", color=INK2)
    _style(ax, "Bytes on air per meter reading",
           "SilentShield measured; others estimated from their formats (handshakes not counted)")
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def _paired_bars(rows: list[dict], labels: list[str], title: str, subtitle: str,
                 xlabel: str, path: Path) -> None:
    x = range(len(rows))
    named = [r.get("share_named_5d", r["share_named"]) * 100 for r in rows]
    flagged = [r["share_flagged"] * 100 for r in rows]
    w = 0.38
    crowded = len(rows) > 6
    fig, ax = plt.subplots(figsize=(12 if crowded else 9, 4.6), dpi=150)
    b1 = ax.bar([i - w / 2 for i in x], named, w, color=BLUE, edgecolor="white", linewidth=2,
                label="Thieves named within 5 days (inspector sent to the house)")
    b2 = ax.bar([i + w / 2 for i in x], flagged, w, color=ORANGE, edgecolor="white", linewidth=2,
                label="Transformer flagged (inspector sent to the area)")
    for bars in (b1, b2):
        for bar in bars:
            h = bar.get_height()
            ax.text(bar.get_x() + bar.get_width() / 2, h + 1.5, f"{h:.0f}%", ha="center",
                    fontsize=7.5 if crowded else 9, color=INK)
    ax.set_xticks(list(x), labels)
    ax.set_ylim(0, 115)
    ax.set_yticks([0, 25, 50, 75, 100], ["0%", "25%", "50%", "75%", "100%"])
    ax.yaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_xlabel(xlabel, color=INK2)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.18), ncol=2, frameon=False,
              fontsize=9, labelcolor=INK2)
    _style(ax, title, subtitle)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def collusion_chart(summary: list[dict], path: Path) -> None:
    _paired_bars(summary, [str(r["thieves"]) for r in summary],
                 "Many thieves on one transformer",
                 f"Each hides 70%. Within 5 days (Phase 6b), averaged over {summary[0]['runs']} cities. "
                 f"Innocent houses blamed: {sum(r['innocents_hit'] for r in summary)}",
                 "number of thieves on the same transformer (15 = every house)", path)


def theft_size_chart(summary: list[dict], path: Path) -> None:
    _paired_bars(summary, [f"{r['theft_fraction']:.0%}" for r in summary],
                 "How much must one thief steal before we catch him?",
                 f"One thief. Within 5 days (Phase 6b), averaged over {summary[0]['runs']} cities. "
                 f"Innocent houses blamed: {sum(r['innocents_hit'] for r in summary)}",
                 "share of his real usage the thief hides", path)
