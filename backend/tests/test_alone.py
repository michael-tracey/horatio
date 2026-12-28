"""One at a time (horatio.alone), for what holds no lock while it asks another service."""

import pytest

from horatio.alone import Busy, alone


def test_the_same_twice_at_once_is_refused_and_free_again_after() -> None:
    with alone("export", 1):
        with pytest.raises(Busy), alone("export", 1):
            pass
        with alone("export", 2):
            pass
    with pytest.raises(ValueError), alone("export", 1):
        raise ValueError
    with alone("export", 1):
        pass
