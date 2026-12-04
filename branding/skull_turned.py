"""Draw the turned flaming skull, branding/skull-turned.svg.

    python3 branding/skull_turned.py

The second skull of the user's sketch (#1231): turned away to the viewer's left,
one eye socket towards us, with its flames streaming back and up to the right.
It is drawn in the logo's colours (blood-red flames, a bone skull, night for its
eye, nose and outline), with the logo's rough, brushy edges. Each shape is a
smooth outline (a spine with a width for a flame, a closed curve for the skull)
roughened by a little seeded noise, so it comes out the same every time. Writes
the SVG here and its shapes for the app, frontend/src/art/turnedSkull.ts.
Needs NumPy.
"""

from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RED = "#a3253a"  # the logo's flames
BONE = "#ece3d3"  # the logo's skull
NIGHT = "#141016"  # --color-night

rng = np.random.default_rng(1231)


def spline(points: list[tuple[float, ...]], closed: bool = False, step: float = 6.0) -> np.ndarray:
    """A Catmull-Rom curve through `points` (x, y and any more columns, such as a
    width), sampled about every `step` units along it."""
    p = np.asarray(points, dtype=float)
    if closed:
        p = np.vstack([p[-1], p, p[0], p[1]])
    else:
        p = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for i in range(1, len(p) - 2):
        p0, p1, p2, p3 = p[i - 1], p[i], p[i + 1], p[i + 2]
        n = max(2, int(np.hypot(*(p2[:2] - p1[:2])) / step))
        for t in np.linspace(0, 1, n, endpoint=False):
            t2, t3 = t * t, t * t * t
            out.append(
                0.5
                * (
                    2 * p1
                    + (-p0 + p2) * t
                    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
                )
            )
    if not closed:
        out.append(p[-2])
    return np.asarray(out)


def wobble(n: int, length: float, amount: float, nicks: int = 0) -> np.ndarray:
    """Noise along an edge of `n` points and `length` units: a slow wave, a fast
    jitter and a few sharp nicks, as a dry brush leaves."""
    s = np.linspace(0, length, n)
    out = np.zeros(n)
    for wavelength, share in ((length / 3 + 40, 0.9), (41, 0.55), (17, 0.2)):
        out += share * np.sin(2 * np.pi * s / wavelength + rng.uniform(0, 2 * np.pi))
    out += rng.normal(0, 0.08, n)
    for _ in range(nicks):
        at, width = rng.uniform(0.1, 0.9) * length, rng.uniform(6, 14)
        out -= rng.uniform(1.5, 3.0) * np.clip(1 - abs(s - at) / width, 0, None)
    return out * amount


def normals(c: np.ndarray, closed: bool = False) -> np.ndarray:
    d = np.roll(c, -1, 0) - np.roll(c, 1, 0) if closed else np.gradient(c, axis=0)
    d /= np.hypot(d[:, 0], d[:, 1])[:, None] + 1e-9
    return np.stack([-d[:, 1], d[:, 0]], 1)


def tongue(
    spine: list[tuple[float, float, float]],
    rough: float = 2.2,
    lumps: float = 0.22,
    flicks: int = 0,
) -> list[np.ndarray]:
    """A flame: the outline of a brush stroke along `spine`, points of (x, y,
    width), lumpy along its length, coming to a point at its end and rounded at
    its start; with `flicks`, small sharp tongues off its sides."""
    c = spline(spine)
    c[:, 2] *= 1.3
    xy = c[:, :2]
    n = normals(xy)
    seg = np.hypot(*np.diff(xy, axis=0).T)
    s = np.concatenate([[0], np.cumsum(seg)])
    length = float(s[-1])
    t = s / length
    w = np.clip(c[:, 2], 0, None) * (1 + lumps * np.sin(2 * np.pi * s / 95 + rng.uniform(0, 6.3)))
    k = np.minimum(w / 14, 1)
    left = xy + n * (w / 2 + wobble(len(xy), length, rough, 3) * k)[:, None]
    right = xy - n * (w / 2 + wobble(len(xy), length, rough, 3) * k)[:, None]
    # A round start: half a circle behind the first point.
    a0 = np.arctan2(n[0, 1], n[0, 0])
    cap = [
        xy[0] + w[0] / 2 * np.array([np.cos(a0 + u), np.sin(a0 + u)])
        for u in np.linspace(0, np.pi, 9)
    ]
    out = [np.vstack([left, right[::-1], np.asarray(cap)])]
    for _ in range(flicks):
        i = int(np.searchsorted(t, rng.uniform(0.25, 0.75)))
        side = rng.choice([-1, 1])
        base = xy[i] + side * n[i] * w[i] * 0.25
        ahead = xy[min(i + 3, len(xy) - 1)] - xy[max(i - 3, 0)]
        ahead /= np.hypot(*ahead)
        out_dir = 0.75 * ahead + 0.65 * side * n[i]
        out_dir /= np.hypot(*out_dir)
        size = rng.uniform(0.7, 1.0) * min(w[i], 60)
        tip = base + out_dir * size * 1.3
        bend = tip + ahead * size * 0.6
        out.extend(
            tongue(
                [
                    (*base, size * 0.6),
                    (*((base + tip) / 2), size * 0.4),
                    (*tip, size * 0.15),
                    (*bend, 0),
                ],
                0.6,
                0,
            )
        )
    return out


def blob(points: list[tuple[float, ...]], rough: float = 1.2, nicks: int = 2) -> np.ndarray:
    """A closed shape through `points`, roughened. A point with a third value of
    1 is a sharp corner, such as a tooth's tip."""
    corners = [q for pt in points for q in ([pt[:2]] * 3 if len(pt) > 2 and pt[2] else [pt[:2]])]
    c = spline(corners, closed=True, step=5.0)
    length = float(np.sum(np.hypot(*np.diff(np.vstack([c, c[:1]]), axis=0).T)))
    return c + normals(c, closed=True) * wobble(len(c), length, rough, nicks)[:, None]


# The shapes, in the sketch's coordinates (its top left skull, about 1000 across).
FLAMES = [
    # The lowest, off the back of the skull, ending in a curl to the right.
    (
        [
            (560, 470, 120),
            (650, 400, 100),
            (760, 350, 80),
            (850, 300, 56),
            (905, 240, 36),
            (915, 180, 22),
            (890, 140, 9),
            (858, 148, 0),
        ],
        1,
    ),
    # The plume above it, up to the S-shaped wisp at the top.
    (
        [
            (480, 380, 140),
            (560, 290, 120),
            (660, 250, 90),
            (740, 215, 66),
            (772, 165, 46),
            (735, 118, 30),
            (660, 95, 18),
            (640, 55, 10),
            (690, 28, 4),
            (750, 20, 0),
        ],
        1,
    ),
    # A short one between them.
    ([(600, 410, 70), (700, 350, 52), (790, 300, 30), (830, 280, 0)], 0),
    # Off the crown, to the small curl top left, and one beside it.
    (
        [
            (360, 360, 120),
            (330, 270, 95),
            (310, 200, 65),
            (335, 145, 40),
            (385, 112, 20),
            (430, 100, 0),
        ],
        1,
    ),
    ([(430, 350, 90), (450, 262, 70), (500, 205, 45), (560, 175, 20), (592, 168, 0)], 0),
    # Rising round the face on the far side, swept back over the brow.
    (
        [
            (240, 500, 80),
            (175, 440, 66),
            (160, 375, 48),
            (190, 312, 32),
            (235, 272, 14),
            (262, 262, 0),
        ],
        0,
    ),
    (
        [
            (222, 700, 76),
            (140, 645, 64),
            (95, 565, 52),
            (85, 485, 38),
            (100, 430, 22),
            (130, 400, 8),
            (150, 396, 0),
        ],
        0,
    ),
    ([(215, 800, 48), (160, 790, 38), (120, 755, 26), (110, 720, 10), (122, 700, 0)], 0),
]


def teeth() -> list[tuple[float, float, int]]:
    """The upper teeth, right to left, with sharp V-shaped gaps between them, as
    the logo has: (x, length) for each, the long ones the fangs."""
    out: list[tuple[float, float, int]] = []
    row = [(466, 22), (432, 26), (394, 96), (346, 24), (306, 24), (260, 82), (228, 18)]
    for i, (x, length) in enumerate(row):
        base = 846 + (492 - x) * 0.07
        half = 17 if length > 60 else 14
        if i:
            out.append((x + half + 4, base - 26, 1))
        if length > 60:  # a fang, curving forward to its point
            out += [
                (x + half, base, 0),
                (x + half * 0.5, base + length * 0.6, 0),
                (x - 6, base + length, 1),
            ]
            out += [(x - half * 0.6, base + length * 0.45, 0), (x - half, base, 0)]
        else:
            out += [
                (x + half, base, 0),
                (x + half * 0.4, base + length * 0.8, 0),
                (x - 2, base + length, 1),
            ]
            out += [(x - half * 0.6, base + length * 0.7, 0), (x - half, base, 0)]
    return out


SKULL = [
    (380, 300),
    (470, 308),
    (545, 345),
    (595, 410),
    (608, 480),
    (598, 555),
    (576, 625),
    (560, 664),
    (582, 690),
    (572, 728),
    (530, 752),
    (482, 762),
    (470, 800),
    (486, 840),
    *teeth(),
    (210, 862),
    (204, 815),
    (210, 760),
    (206, 700),
    # The far eye socket, a notch in the outline.
    (226, 676),
    (232, 640),
    (214, 606),
    (196, 540),
    (204, 450),
    (244, 372),
    (305, 318),
]
EYE = [
    (306, 628),
    (350, 600),
    (430, 574),
    (500, 578),
    (514, 630),
    (490, 694),
    (420, 720),
    (350, 712),
    (308, 680),
]
NOSE = [(266, 712, 1), (300, 760), (332, 800, 1), (284, 808), (234, 812, 1), (246, 768)]


def path(poly: np.ndarray, scale: float, origin: np.ndarray) -> str:
    """An SVG path for a closed polygon, in whole units, mostly relative."""
    pts = np.round((poly - origin) * scale).astype(int)
    keep = [pts[0]]
    for p in pts[1:]:
        if not np.array_equal(p, keep[-1]):
            keep.append(p)
    pts = np.asarray(keep)
    out = f"M{pts[0][0]} {pts[0][1]}l"
    deltas = np.diff(pts, axis=0)
    out += " ".join(f"{dx} {dy}" for dx, dy in deltas)
    return out.replace(" -", "-") + "z"


def shapes() -> dict[str, list[np.ndarray]]:
    return {
        "flames": [p for f, flicks in FLAMES for p in tongue(f, flicks=flicks)],
        "skull": [blob(SKULL, 1.0, 3)],
        "holes": [blob(EYE, 1.2, 1), blob(NOSE, 0.8, 0)],
    }


def main() -> None:
    parts = shapes()
    every = np.vstack([p for ps in parts.values() for p in ps])
    lo, hi = every.min(0) - 14, every.max(0) + 14
    scale = 360 / max(hi - lo)
    w, h = np.ceil((hi - lo) * scale).astype(int)
    d = {k: "".join(path(p, scale, lo) for p in ps) for k, ps in parts.items()}
    outline = round(16 * scale, 1)
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}">'
        f'<path fill="{RED}" d="{d["flames"]}"/>'
        f'<path fill="{BONE}" stroke="{NIGHT}" stroke-width="{outline}" stroke-linejoin="round" paint-order="stroke" d="{d["skull"]}"/>'
        f'<path fill="{NIGHT}" d="{d["holes"]}"/>'
        "</svg>\n"
    )
    (ROOT / "branding" / "skull-turned.svg").write_text(svg)
    ts = (
        "// Made by branding/skull_turned.py, which draws it: change that and run it again.\n"
        "export const TURNED_SKULL = {\n"
        f"  width: {w},\n  height: {h},\n  outline: {outline},\n"
        + "".join(f'  {k}: "{v}",\n' for k, v in d.items())
        + "} as const;\n"
    )
    (ROOT / "frontend" / "src" / "art" / "turnedSkull.ts").write_text(ts)
    print(f"{w}x{h}, {len(svg)} bytes")


if __name__ == "__main__":
    main()
