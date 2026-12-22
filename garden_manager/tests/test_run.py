"""Starting and stopping the way Home Assistant does it."""

import os
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from app.main import VERSION

FOLDER = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(os.name == "nt", reason="needs bash and signals")
def test_stopping_turns_the_water_off_and_is_not_an_error(tmp_path):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env = {k: v for k, v in os.environ.items() if k != "SUPERVISOR_TOKEN"} | {
        "PATH": f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}",
        "HOST": "127.0.0.1", "PORT": str(port), "GARDEN_DB_PATH": str(tmp_path / "garden.db"),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    with subprocess.Popen(["bash", FOLDER / "run.sh"], env=env) as process:
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False) as web:
                for _ in range(100):
                    try:
                        web.get("/api/health").raise_for_status()
                        break
                    except httpx.HTTPError:
                        time.sleep(0.1)
                bed = web.post("/api/beds", json={"name": "Drip bed", "width_cm": 100, "length_cm": 100,
                                                  "water_entity": "switch.veggie_bed_drip"}).json()
                web.post(f"/api/beds/{bed['id']}/water/start", json={"minutes": 5}).raise_for_status()
            process.send_signal(signal.SIGTERM)
            assert process.wait(15) == 0
        finally:
            process.kill()
    with sqlite3.connect(tmp_path / "garden.db") as conn:
        assert conn.execute("SELECT status FROM water_runs").fetchall() == [("stopped",)]


def test_home_assistant_is_told_the_right_version():
    assert f'version: "{VERSION}"' in (FOLDER / "config.yaml").read_text(encoding="utf-8")
    assert f"## {VERSION}\n" in (FOLDER / "CHANGELOG.md").read_text(encoding="utf-8")
