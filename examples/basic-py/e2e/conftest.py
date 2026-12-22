"""pytest fixtures used by the generated specs of the Python example."""

import pytest


@pytest.fixture
def guest(page):
    return {"page": page}


@pytest.fixture
def user(page):
    return {"page": page}
