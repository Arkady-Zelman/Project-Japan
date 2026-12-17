from __future__ import annotations

from datetime import date

import pytest

from tracker.models import BookSpec, default_books


@pytest.fixture
def spec() -> BookSpec:
    return default_books(date(2027, 1, 1))[0]
