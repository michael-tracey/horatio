"""Whether one shape on a map lies inside another (#1543): a feeding territory inside
its domain's border. Shapes are polygons of [x, y] points in the map's own coordinates
(horatio.maps), worked in the plane: on a real-world map, longitude and latitude over a
city are near enough flat.

A shape is inside when every point of its outline is inside the other or on its
border: its corners, and every stretch of each side between the places it meets the
border. A shape drawn to share a side, or a corner, with its border is inside.
"""

from collections.abc import Sequence

Point = Sequence[float]
# How near counts as on the border, in the map's units: about a centimetre on a
# real-world map, and a ten-thousandth of a picture.
NEAR = 1e-7


def _cross(o: Point, a: Point, b: Point) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _on_segment(p: Point, a: Point, b: Point) -> bool:
    length = max(abs(b[0] - a[0]), abs(b[1] - a[1]), NEAR)
    if abs(_cross(a, b, p)) > NEAR * length:
        return False
    return (
        min(a[0], b[0]) - NEAR <= p[0] <= max(a[0], b[0]) + NEAR
        and min(a[1], b[1]) - NEAR <= p[1] <= max(a[1], b[1]) + NEAR
    )


def _sides(shape: Sequence[Point]) -> list[tuple[Point, Point]]:
    return [(shape[i], shape[(i + 1) % len(shape)]) for i in range(len(shape))]


def covers(shape: Sequence[Point], p: Point) -> bool:
    """The point is inside the shape, or on its border."""
    if any(_on_segment(p, a, b) for a, b in _sides(shape)):
        return True
    inside = False
    for a, b in _sides(shape):
        if (a[1] > p[1]) != (b[1] > p[1]):
            x = a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            if x > p[0]:
                inside = not inside
    return inside


def _meets(a: Point, b: Point, c: Point, d: Point) -> list[float]:
    """Where along a→b (0 to 1) the side c→d meets it, its ends if they overlap."""
    r = (b[0] - a[0], b[1] - a[1])
    s = (d[0] - c[0], d[1] - c[1])
    denominator = r[0] * s[1] - r[1] * s[0]
    if abs(denominator) < 1e-18:
        # Parallel: where c and d fall along a→b, if they lie on it.
        length = r[0] * r[0] + r[1] * r[1]
        if length == 0:
            return []
        return [
            ((q[0] - a[0]) * r[0] + (q[1] - a[1]) * r[1]) / length
            for q in (c, d)
            if _on_segment(q, a, b)
        ]
    t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / denominator
    u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / denominator
    if -1e-9 <= t <= 1 + 1e-9 and -1e-9 <= u <= 1 + 1e-9:
        return [t]
    return []


def inside(inner: Sequence[Point], outer: Sequence[Point]) -> bool:
    """Every point of `inner`'s outline is inside `outer` or on its border."""
    if not all(covers(outer, p) for p in inner):
        return False
    for a, b in _sides(inner):
        cuts = sorted(
            {0.0, 1.0, *(t for c, d in _sides(outer) for t in _meets(a, b, c, d) if 0 < t < 1)}
        )
        for t0, t1 in zip(cuts, cuts[1:], strict=False):
            t = (t0 + t1) / 2
            middle = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            if not covers(outer, middle):
                return False
    return True
