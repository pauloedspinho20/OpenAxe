#!/usr/bin/env python3
"""
Synthetic guitar fretboard keypoint label generator (PRD §6.6, §8.4).
Produces exact equal-temperament fret geometry labels (`1 - 2^(-n/12)`) for
training and validating the OpenAxe guitar keypoint network.
"""
import json
import math
from pathlib import Path


def fret_fraction(n: int) -> float:
    """Distance from nut to fret n as a fraction of full scale length."""
    return 1.0 - math.pow(2.0, -n / 12.0)


def generate_sample(
    nut_low=(0.22, 0.42),
    nut_high=(0.22, 0.50),
    bridge=(0.78, 0.56),
    scale_width_ratio=1.28,
) -> dict:
    """Computes consistent 11-keypoint guitar geometry from nut & bridge anchors."""
    nut_mid = ((nut_low[0] + nut_high[0]) / 2.0, (nut_low[1] + nut_high[1]) / 2.0)
    dx = bridge[0] - nut_mid[0]
    dy = bridge[1] - nut_mid[1]

    # Half-width vector perpendicular to neck axis at nut
    wx = (nut_high[0] - nut_low[0]) / 2.0
    wy = (nut_high[1] - nut_low[1]) / 2.0

    # 12th fret sits at exactly 0.5 of scale length
    f12_mid = (nut_mid[0] + dx * 0.5, nut_mid[1] + dy * 0.5)
    f12_w = 1.0 + (scale_width_ratio - 1.0) * 0.5
    fret12_low = (f12_mid[0] - wx * f12_w, f12_mid[1] - wy * f12_w)
    fret12_high = (f12_mid[0] + wx * f12_w, f12_mid[1] + wy * f12_w)

    # 22nd fret end of fretboard
    f22_frac = fret_fraction(22)
    fretboard_end = (nut_mid[0] + dx * f22_frac, nut_mid[1] + dy * f22_frac)
    headstock_tip = (nut_mid[0] - dx * 0.18, nut_mid[1] - dy * 0.18)

    # Four body outline anchors around bridge
    body_outline = [
        (bridge[0] - dx * 0.18, bridge[1] - 0.18),
        (bridge[0] + dx * 0.15, bridge[1] - 0.16),
        (bridge[0] + dx * 0.15, bridge[1] + 0.18),
        (bridge[0] - dx * 0.18, bridge[1] + 0.16),
    ]

    keypoints = [
        [*nut_low, 1.0],
        [*nut_high, 1.0],
        [*fret12_low, 1.0],
        [*fret12_high, 1.0],
        [*fretboard_end, 1.0],
        [*bridge, 1.0],
        [*headstock_tip, 1.0],
        *[[*p, 1.0] for p in body_outline],
    ]
    return {"keypoints": keypoints, "fret12_fraction": fret_fraction(12)}


if __name__ == "__main__":
    out = Path(__file__).parent / "sample_annotation.json"
    out.write_text(json.dumps(generate_sample(), indent=2) + "\n", encoding="utf-8")
    print(f"Wrote sample annotation to {out}")
