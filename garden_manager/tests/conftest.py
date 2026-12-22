import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.database import Database  # noqa: E402
from app.ha_client import MockHomeAssistantClient  # noqa: E402
from app.main import create_app  # noqa: E402

OPTIONS = {"climate_zone": "au_wa_perth", "notification_service": "notify.mobile_app_demo_phone",
           "default_unit": "metric"}


@pytest.fixture
def ha():
    return MockHomeAssistantClient()


@pytest.fixture
def make_client(tmp_path, ha):
    """Build the app on a temporary database. Extra arguments replace the defaults."""
    def build(**overrides):
        settings = {"db": Database(tmp_path / "garden.db"), "ha": ha, "options": dict(OPTIONS)} | overrides
        return TestClient(create_app(**settings))
    return build


@pytest.fixture
def client(make_client):
    with make_client() as client:
        yield client


@pytest.fixture
def bed(client):
    return client.post("/api/beds", json={"name": "North bed", "width_cm": 100, "length_cm": 120}).json()
