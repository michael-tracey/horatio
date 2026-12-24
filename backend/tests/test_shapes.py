"""Whether a territory lies inside its domain's border (horatio.shapes, #1543)."""

from horatio.shapes import covers, inside

SQUARE = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
# An L: the square without its top right quarter.
ELL = [(0.0, 0.0), (1.0, 0.0), (1.0, 0.5), (0.5, 0.5), (0.5, 1.0), (0.0, 1.0)]


def test_a_point_on_the_border_is_covered() -> None:
    assert covers(SQUARE, (0.5, 0.5))
    assert covers(SQUARE, (0.0, 0.3)) and covers(SQUARE, (1.0, 1.0))
    assert not covers(SQUARE, (1.2, 0.5))
    assert not covers(ELL, (0.75, 0.75))


def test_a_shape_inside_or_sharing_the_border_is_inside() -> None:
    assert inside([(0.2, 0.2), (0.8, 0.2), (0.5, 0.8)], SQUARE)
    assert inside(SQUARE, SQUARE)
    # Along two of its sides, and touching its corner.
    assert inside([(0.0, 0.0), (0.5, 0.0), (0.0, 0.5)], SQUARE)
    assert inside([(0.0, 0.0), (0.5, 0.0), (0.5, 0.5), (0.0, 0.5)], ELL)


def test_a_shape_reaching_out_is_not() -> None:
    assert not inside([(0.5, 0.5), (1.5, 0.5), (1.0, 0.8)], SQUARE)
    # Every corner inside the L, but a side crossing its missing quarter.
    assert not inside([(0.2, 0.9), (0.9, 0.2), (0.2, 0.2)], ELL)
    # Across the gap of a U, from one arm to the other; and along its inner edge, inside.
    u = [(0, 0), (3, 0), (3, 2), (2, 2), (2, 1), (1, 1), (1, 2), (0, 2)]
    assert not inside([(0.5, 1.5), (2.5, 1.5), (2.5, 0.5), (0.5, 0.5)], u)
    assert inside([(0.5, 1.0), (2.5, 1.0), (2.5, 0.5), (0.5, 0.5)], u)
    # Through the L's inner corner, a side stays inside.
    assert inside([(0.0, 1.0), (1.0, 0.0), (0.0, 0.0)], ELL)


def test_a_shape_snapped_along_a_sloping_border_is_inside() -> None:
    # The map screen puts a point on an edge as a + t * (b - a) (borders.ts, #1624).
    a, b = (-79.39, 43.662), (-79.372, 43.658)
    domain = [a, b, (-79.3727, 43.646), (-79.39, 43.6461)]
    along = [(a[0] + n / 97 * (b[0] - a[0]), a[1] + n / 97 * (b[1] - a[1])) for n in range(98)]
    for one, other in zip(along, along[1:], strict=False):
        assert inside([one, other, (-79.38, 43.65)], domain)


def test_longitude_and_latitude_work_as_a_plane() -> None:
    toronto = [(-79.40, 43.64), (-79.36, 43.64), (-79.36, 43.67), (-79.40, 43.67)]
    assert inside([(-79.39, 43.65), (-79.37, 43.65), (-79.38, 43.66)], toronto)
    assert not inside([(-79.39, 43.65), (-79.35, 43.65), (-79.38, 43.66)], toronto)
