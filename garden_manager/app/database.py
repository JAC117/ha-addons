"""SQLite storage for Garden Manager.

One short-lived connection is opened per operation, so every function here is safe to call
from FastAPI's worker threads. All values reach SQLite as bound parameters. Column names
only ever come from the constants in this module, never from a request.
"""

from __future__ import annotations

import calendar
import json
import logging
import math
import os
import re
import sqlite3
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

log = logging.getLogger("garden_manager.database")

APP_DIR = Path(__file__).resolve().parent
CROP_FILES = {"au_wa_perth": "crops_au_wa.json"}
DEFAULT_ZONE = "au_wa_perth"

# Each entry upgrades the schema by one version (tracked in PRAGMA user_version).
# Never edit a released entry: append a new one.
MIGRATIONS: tuple[str, ...] = (
    """
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE crops (
        id                TEXT PRIMARY KEY,
        name              TEXT NOT NULL,
        family            TEXT NOT NULL,
        spacing_cm        INTEGER NOT NULL CHECK (spacing_cm > 0),
        days_to_maturity  INTEGER NOT NULL CHECK (days_to_maturity > 0),
        seedling_days     INTEGER NOT NULL DEFAULT 0,
        harvest_days      INTEGER NOT NULL DEFAULT 28,
        sun               TEXT NOT NULL,
        water_needs       TEXT NOT NULL,
        sow_months        TEXT NOT NULL DEFAULT '[]',
        transplant_months TEXT NOT NULL DEFAULT '[]',
        harvest_months    TEXT NOT NULL DEFAULT '[]',
        notes             TEXT NOT NULL DEFAULT '',
        is_custom         INTEGER NOT NULL DEFAULT 0,
        is_edited         INTEGER NOT NULL DEFAULT 0
    );

    -- One row per pair, so a companion or antagonist always applies in both directions.
    CREATE TABLE crop_links (
        crop_a TEXT NOT NULL REFERENCES crops(id) ON DELETE CASCADE,
        crop_b TEXT NOT NULL REFERENCES crops(id) ON DELETE CASCADE,
        kind   TEXT NOT NULL CHECK (kind IN ('companion', 'antagonist')),
        PRIMARY KEY (crop_a, crop_b),
        CHECK (crop_a < crop_b)
    ) WITHOUT ROWID;

    CREATE TABLE beds (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        name           TEXT NOT NULL,
        width_cm       INTEGER NOT NULL CHECK (width_cm > 0),
        length_cm      INTEGER NOT NULL CHECK (length_cm > 0),
        orientation    TEXT NOT NULL DEFAULT 'N',
        sun            TEXT NOT NULL DEFAULT 'Full Sun',
        notes          TEXT NOT NULL DEFAULT '',
        water_entity   TEXT,
        water_minutes  INTEGER NOT NULL DEFAULT 10,
        rain_entity    TEXT,
        rain_threshold REAL,
        created_at     TEXT NOT NULL
    );

    CREATE TABLE plants (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        bed_id         INTEGER NOT NULL REFERENCES beds(id) ON DELETE CASCADE,
        crop_id        TEXT NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
        x_cm           REAL NOT NULL,
        y_cm           REAL NOT NULL,
        method         TEXT NOT NULL DEFAULT 'seedling',
        planted_on     TEXT NOT NULL,
        variety        TEXT NOT NULL DEFAULT '',
        notes          TEXT NOT NULL DEFAULT '',
        archived_on    TEXT,
        archive_reason TEXT,
        log_id         INTEGER REFERENCES activity_logs(id) ON DELETE SET NULL,
        created_at     TEXT NOT NULL
    );
    CREATE INDEX idx_plants_bed ON plants(bed_id, archived_on);
    CREATE INDEX idx_plants_crop ON plants(crop_id);

    CREATE TABLE feeds (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        product       TEXT NOT NULL,
        feed_type     TEXT NOT NULL,
        dose_amount   REAL,
        dose_unit     TEXT NOT NULL DEFAULT 'mL',
        dose_per      REAL,
        dose_per_unit TEXT NOT NULL DEFAULT 'L',
        interval_days INTEGER NOT NULL CHECK (interval_days > 0),
        next_due      TEXT NOT NULL,
        bed_id        INTEGER REFERENCES beds(id) ON DELETE CASCADE,
        crop_id       TEXT REFERENCES crops(id) ON DELETE RESTRICT,
        notes         TEXT NOT NULL DEFAULT '',
        created_at    TEXT NOT NULL,
        CHECK (bed_id IS NOT NULL OR crop_id IS NOT NULL)
    );
    CREATE INDEX idx_feeds_due ON feeds(next_due);

    CREATE TABLE activity_logs (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        occurred_at  TEXT NOT NULL,
        type         TEXT NOT NULL,
        source       TEXT NOT NULL,
        title        TEXT NOT NULL,
        notes        TEXT NOT NULL DEFAULT '',
        bed_id       INTEGER REFERENCES beds(id) ON DELETE SET NULL,
        bed_name     TEXT,
        plant_id     INTEGER REFERENCES plants(id) ON DELETE SET NULL,
        crop_id      TEXT REFERENCES crops(id) ON DELETE SET NULL,
        feed_id      INTEGER REFERENCES feeds(id) ON DELETE SET NULL,
        entity_id    TEXT,
        duration_min REAL,
        litres       REAL,
        weight_g     REAL,
        quantity     INTEGER,
        external_key TEXT UNIQUE,
        hidden       INTEGER NOT NULL DEFAULT 0,
        created_at   TEXT NOT NULL
    );
    CREATE INDEX idx_activity_time ON activity_logs(occurred_at DESC, id DESC);
    CREATE INDEX idx_activity_bed ON activity_logs(bed_id, type, occurred_at DESC);

    CREATE TABLE water_runs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_id  TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ends_at    TEXT NOT NULL,
        ended_at   TEXT,
        minutes    INTEGER NOT NULL,
        status     TEXT NOT NULL,
        last_error TEXT
    );
    CREATE INDEX idx_runs_entity ON water_runs(entity_id, started_at);
    CREATE UNIQUE INDEX idx_runs_one_active ON water_runs(entity_id) WHERE status = 'active';
    """,
    # A deleted crop is kept, out of sight, while something that grew earlier still refers to it.
    "ALTER TABLE crops ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0;",
    """
    -- What grew in a bed before it was drawn here, entered by hand for crop rotation.
    CREATE TABLE past_crops (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        bed_id     INTEGER NOT NULL REFERENCES beds(id) ON DELETE CASCADE,
        crop_id    TEXT NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
        x_cm       REAL NOT NULL,
        y_cm       REAL NOT NULL,
        width_cm   REAL NOT NULL,
        length_cm  REAL NOT NULL,
        ended_on   TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE INDEX idx_past_crops_bed ON past_crops(bed_id);
    """,
    "ALTER TABLE beds ADD COLUMN soil_entity TEXT; ALTER TABLE beds ADD COLUMN soil_limit REAL;",
    """
    -- bed, pot (round, as wide as it is long) or planter (a pot with corners)
    ALTER TABLE beds ADD COLUMN kind TEXT NOT NULL DEFAULT 'bed';
    ALTER TABLE crops ADD COLUMN is_tree INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE crops ADD COLUMN pot_cm INTEGER;  -- the narrowest pot in which it does well, if known
    """,
)

CROP_MONTHS = ("sow_months", "transplant_months", "harvest_months")
CROP_COLUMNS = (
    "name", "family", "spacing_cm", "days_to_maturity", "seedling_days", "harvest_days",
    "sun", "water_needs", *CROP_MONTHS, "notes", "is_tree", "pot_cm",
)
CROP_LINKS = {"companions": "companion", "antagonists": "antagonist"}
BED_COLUMNS = (
    "name", "kind", "width_cm", "length_cm", "orientation", "sun", "notes",
    "water_entity", "water_minutes", "rain_entity", "rain_threshold", "soil_entity", "soil_limit",
)
PLANT_COLUMNS = ("bed_id", "crop_id", "x_cm", "y_cm", "method", "planted_on", "variety", "notes")
FEED_COLUMNS = (
    "product", "feed_type", "dose_amount", "dose_unit", "dose_per", "dose_per_unit",
    "interval_days", "next_due", "bed_id", "crop_id", "notes",
)
PAST_CROP_COLUMNS = ("bed_id", "crop_id", "x_cm", "y_cm", "width_cm", "length_cm", "ended_on")
ACTIVITY_COLUMNS = (
    "occurred_at", "type", "source", "title", "notes", "bed_id", "bed_name", "plant_id",
    "crop_id", "feed_id", "entity_id", "duration_min", "litres", "weight_g", "quantity",
    "external_key",
)


SETTLED_DAYS = 14  # a plant that was taken out sooner than this doesn't count for crop rotation


class NotFound(LookupError):
    """The requested row does not exist."""


class Conflict(ValueError):
    """The change contradicts data that is already stored."""


def utc_iso(moment: datetime | None = None) -> str:
    """Format a moment as sortable UTC text, e.g. 2026-12-22T05:30:00Z."""
    moment = moment or datetime.now(UTC)
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc(text: str) -> datetime:
    return datetime.fromisoformat(text)


def default_db_path() -> Path:
    """/data/garden.db inside Home Assistant, ./garden.db on a development machine."""
    override = os.environ.get("GARDEN_DB_PATH")
    if override:
        return Path(override)
    data_dir = Path("/data")
    if data_dir.is_dir() and os.access(data_dir, os.W_OK):
        return data_dir / "garden.db"
    return Path("garden.db")


def load_crop_file(zone: str = DEFAULT_ZONE) -> dict[str, Any]:
    filename = CROP_FILES.get(zone)
    if filename is None:
        log.warning("Unknown climate_zone %r, using %s", zone, DEFAULT_ZONE)
        filename = CROP_FILES[DEFAULT_ZONE]
    data = json.loads((APP_DIR / filename).read_text(encoding="utf-8"))
    for crop in data["crops"]:
        crop.setdefault("is_tree", False)
    return data


class Database:
    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path) if path else default_db_path()
        self.today: Callable[[], date] = date.today  # the garden replaces it with the day in its own time zone

    # ------------------------------------------------------------------ plumbing

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """Yield a connection wrapped in one transaction."""
        conn = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")
        finally:
            conn.close()

    def initialise(self, zone: str = DEFAULT_ZONE) -> dict[str, Any]:
        """Create or upgrade the schema, load the crop file and return its metadata."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._migrate()
        data = load_crop_file(zone)
        self._load_crops(data["crops"])
        return {"region": data["region"], "seasons": data["seasons"]}

    def _migrate(self) -> None:
        conn = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        try:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version > len(MIGRATIONS):
                raise RuntimeError(
                    f"{self.path} was written by a newer version of Garden Manager "
                    f"(schema {version}, this version supports {len(MIGRATIONS)})."
                )
            for number, script in enumerate(MIGRATIONS[version:], start=version + 1):
                log.info("Upgrading database schema to version %d", number)
                try:
                    conn.executescript(
                        f"BEGIN IMMEDIATE;\n{script}\nPRAGMA user_version = {number};\nCOMMIT;"
                    )
                except sqlite3.Error:
                    if conn.in_transaction:
                        conn.execute("ROLLBACK")
                    raise
        finally:
            conn.close()

    def _load_crops(self, crops: list[dict[str, Any]]) -> None:
        """Refresh the supplied crops, leaving custom and user-edited ones alone."""
        columns = ("id", *CROP_COLUMNS)
        updates = ", ".join(f"{c} = excluded.{c}" for c in CROP_COLUMNS)
        sql = (
            f"INSERT INTO crops ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))}) "
            f"ON CONFLICT(id) DO UPDATE SET {updates} WHERE is_custom = 0 AND is_edited = 0"
        )
        with self.connect() as conn:
            for crop in crops:
                conn.execute(sql, [crop["id"], *_crop_values(crop, CROP_COLUMNS)])
            rows = conn.execute("SELECT id FROM crops WHERE is_custom = 0 AND is_edited = 0")
            untouched = {r["id"] for r in rows}
            conn.execute(
                "DELETE FROM crop_links WHERE crop_a IN (SELECT id FROM crops WHERE is_custom + is_edited = 0) "
                "AND crop_b IN (SELECT id FROM crops WHERE is_custom + is_edited = 0)"
            )
            for crop in crops:
                self._add_links(conn, crop, only=untouched)

    @staticmethod
    def _add_links(conn: sqlite3.Connection, crop: dict[str, Any], only: set[str]) -> None:
        if crop["id"] in only:
            conn.executemany(
                "INSERT OR REPLACE INTO crop_links (crop_a, crop_b, kind) VALUES (?, ?, ?)",
                [(*sorted((crop["id"], other)), kind)
                 for field, kind in CROP_LINKS.items() for other in crop[field] if other in only],
            )

    @staticmethod
    def _insert(conn: sqlite3.Connection, table: str, columns: Iterable[str],
                values: dict[str, Any]) -> int:
        used = [c for c in columns if c in values]
        cursor = conn.execute(
            f"INSERT INTO {table} ({', '.join(used)}) VALUES ({', '.join('?' * len(used))})",
            [values[c] for c in used],
        )
        return int(cursor.lastrowid or 0)

    @staticmethod
    def _update(conn: sqlite3.Connection, table: str, columns: Iterable[str],
                row_id: int | str, values: dict[str, Any]) -> None:
        used = [c for c in columns if c in values]
        if used:
            conn.execute(
                f"UPDATE {table} SET {', '.join(f'{c} = ?' for c in used)} WHERE id = ?",
                [*(values[c] for c in used), row_id],
            )

    @staticmethod
    def _get(conn: sqlite3.Connection, table: str, row_id: int | str, label: str) -> sqlite3.Row:
        row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (row_id,)).fetchone()
        if row is None:
            raise NotFound(f"{label} not found.")
        return row

    # ------------------------------------------------------------------ settings

    def get_setting(self, key: str, default: Any = None) -> Any:
        with self.connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else default

    def set_setting(self, key: str, value: Any) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps(value)),
            )

    # ------------------------------------------------------------------ crops

    @staticmethod
    def _crops(conn: sqlite3.Connection, crop_id: str | None = None) -> list[dict[str, Any]]:
        one = crop_id is not None
        where, params = ("AND id = ?", (crop_id,)) if one else ("", ())
        rows = conn.execute(f"SELECT * FROM crops WHERE is_deleted = 0 {where} ORDER BY name COLLATE NOCASE", params)
        crops = {r["id"]: _crop_dict(r) for r in rows}
        where, params = ("WHERE ? IN (crop_a, crop_b)", (crop_id,)) if one else ("", ())
        fields = {kind: field for field, kind in CROP_LINKS.items()}
        for row in conn.execute(f"SELECT * FROM crop_links {where} ORDER BY crop_a, crop_b", params):
            for own, other in ((row["crop_a"], row["crop_b"]), (row["crop_b"], row["crop_a"])):
                if own in crops:
                    crops[own][fields[row["kind"]]].append(other)
        return list(crops.values())

    def _crop(self, conn: sqlite3.Connection, crop_id: str) -> dict[str, Any]:
        found = self._crops(conn, crop_id)
        if not found:
            raise NotFound("Crop not found.")
        return found[0]

    def list_crops(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            return self._crops(conn)

    def get_crop(self, crop_id: str) -> dict[str, Any]:
        with self.connect() as conn:
            return self._crop(conn, crop_id)

    @staticmethod
    def _set_links(conn: sqlite3.Connection, crop_id: str, values: dict[str, Any]) -> None:
        good, bad = set(values["companions"]), set(values["antagonists"])
        known = {r["id"] for r in conn.execute("SELECT id FROM crops WHERE is_deleted = 0")}
        if (good | bad) - known:
            raise Conflict("Companions and antagonists must be crops in the list.")
        if crop_id in good | bad:
            raise Conflict("A crop can't be its own companion or antagonist.")
        if good & bad:
            raise Conflict("A crop can't be both a companion and an antagonist.")
        conn.execute("DELETE FROM crop_links WHERE ? IN (crop_a, crop_b)", (crop_id,))
        conn.executemany(
            "INSERT INTO crop_links (crop_a, crop_b, kind) VALUES (?, ?, ?)",
            [(*sorted((crop_id, other)), kind)
             for others, kind in ((good, "companion"), (bad, "antagonist")) for other in others],
        )

    def create_crop(self, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            taken = {r["id"] for r in conn.execute("SELECT id FROM crops")}
            base = "custom_" + (re.sub(r"[^a-z0-9]+", "_", values["name"].lower()).strip("_") or "crop")
            crop_id, n = base, 2
            while crop_id in taken:
                crop_id, n = f"{base}_{n}", n + 1
            conn.execute(
                f"INSERT INTO crops (id, is_custom, {', '.join(CROP_COLUMNS)}) "
                f"VALUES (?, 1, {', '.join('?' * len(CROP_COLUMNS))})",
                [crop_id, *_crop_values(values, CROP_COLUMNS)],
            )
            self._set_links(conn, crop_id, values)
            return self._crop(conn, crop_id)

    def _write_crop(self, conn: sqlite3.Connection, crop_id: str, values: dict[str, Any], edited: bool) -> None:
        conn.execute(
            f"UPDATE crops SET {', '.join(f'{c} = ?' for c in CROP_COLUMNS)}, is_edited = ? WHERE id = ?",
            [*_crop_values(values, CROP_COLUMNS), edited, crop_id],
        )
        self._set_links(conn, crop_id, values)

    def update_crop(self, crop_id: str, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            current = self._crop(conn, crop_id)
            self._write_crop(conn, crop_id, values, edited=not current["is_custom"])
            return self._crop(conn, crop_id)

    def reset_crop(self, crop_id: str, zone: str) -> dict[str, Any]:
        """Discard the user's edits to a supplied crop, keeping its links to custom crops."""
        original = next((c for c in load_crop_file(zone)["crops"] if c["id"] == crop_id), None)
        if original is None:
            raise Conflict("Only crops supplied with Garden Manager can be reset.")
        with self.connect() as conn:
            current = self._crop(conn, crop_id)
            for field in CROP_LINKS:
                custom = [i for i in current[field] if self._crop(conn, i)["is_custom"]]
                original[field] = [*original[field], *custom]
            self._write_crop(conn, crop_id, original, edited=False)
            return self._crop(conn, crop_id)

    def delete_crop(self, crop_id: str) -> None:
        with self.connect() as conn:
            crop = self._crop(conn, crop_id)
            if not crop["is_custom"]:
                raise Conflict("Supplied crops can't be deleted.")
            beds = [r["name"] for r in conn.execute(
                "SELECT DISTINCT b.name FROM plants p JOIN beds b ON b.id = p.bed_id "
                "WHERE p.crop_id = ? AND p.archived_on IS NULL ORDER BY b.name", (crop_id,))]
            if beds:
                raise Conflict(f"{crop['name']} is still planted in {' and '.join(beds)}. Remove those plants first.")
            if conn.execute("SELECT 1 FROM feeds WHERE crop_id = ?", (crop_id,)).fetchone():
                raise Conflict(f"{crop['name']} has a feeding schedule. Change or delete that first.")
            if conn.execute("SELECT crop_id FROM plants WHERE crop_id = :id UNION "
                            "SELECT crop_id FROM past_crops WHERE crop_id = :id", {"id": crop_id}).fetchone():
                conn.execute("DELETE FROM crop_links WHERE ? IN (crop_a, crop_b)", (crop_id,))
                conn.execute("UPDATE crops SET is_deleted = 1 WHERE id = ?", (crop_id,))
            else:
                conn.execute("DELETE FROM crops WHERE id = ?", (crop_id,))

    # ------------------------------------------------------------------ beds

    def list_beds(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            return [dict(r) for r in conn.execute("SELECT * FROM beds ORDER BY id")]

    def get_bed(self, bed_id: int) -> dict[str, Any]:
        with self.connect() as conn:
            return dict(self._get(conn, "beds", bed_id, "Bed"))

    def create_bed(self, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            bed_id = self._insert(conn, "beds", (*BED_COLUMNS, "created_at"),
                                  {**values, "created_at": utc_iso()})
            return dict(self._get(conn, "beds", bed_id, "Bed"))

    def update_bed(self, bed_id: int, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            before = dict(self._get(conn, "beds", bed_id, "Bed"))
            bed = before | values
            if "bed" not in (before["kind"], bed["kind"]):
                # What stands in the middle of a pot stays there when it gets a bigger one.
                across, down = ((bed[side] - before[side]) / 2 for side in ("width_cm", "length_cm"))
                for table in ("plants", "past_crops"):
                    conn.execute(f"UPDATE {table} SET x_cm = x_cm + ?, y_cm = y_cm + ? WHERE bed_id = ?",
                                 (across, down, bed_id))
            spots = conn.execute("SELECT x_cm, y_cm FROM plants WHERE bed_id = ? AND archived_on IS NULL", (bed_id,))
            outside = sum(not _holds(bed, x, y) for x, y in spots.fetchall())
            if outside:
                noun = "plant sits" if outside == 1 else "plants sit"
                raise Conflict(f"{outside} {noun} outside the new size. Move or remove them first.")
            self._update(conn, "beds", BED_COLUMNS, bed_id, values)
            return dict(self._get(conn, "beds", bed_id, "Bed"))

    def delete_bed(self, bed_id: int) -> None:
        with self.connect() as conn:
            self._get(conn, "beds", bed_id, "Bed")
            conn.execute("DELETE FROM beds WHERE id = ?", (bed_id,))

    def beds_using(self, entity_id: str) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM beds WHERE water_entity = ? ORDER BY id", (entity_id,))
            return [dict(r) for r in rows]

    # ------------------------------------------------------------------ plants

    _PLANT_SELECT = (
        "SELECT p.*, c.name AS crop_name, c.days_to_maturity, c.seedling_days, c.harvest_days, "
        "c.is_tree, c.harvest_months, "
        "b.name AS bed_name FROM plants p JOIN crops c ON c.id = p.crop_id JOIN beds b ON b.id = p.bed_id "
    )

    def list_plants(self, bed_id: int | None = None, archived: bool = False) -> list[dict[str, Any]]:
        where = ["p.archived_on IS NOT NULL" if archived else "p.archived_on IS NULL"]
        params: list[Any] = []
        if bed_id is not None:
            where.append("p.bed_id = ?")
            params.append(bed_id)
        with self.connect() as conn:
            rows = conn.execute(
                f"{self._PLANT_SELECT} WHERE {' AND '.join(where)} ORDER BY p.id", params
            ).fetchall()
        today = self.today()
        return [_plant_dict(r, today) for r in rows]

    def _plant(self, conn: sqlite3.Connection, plant_id: int) -> dict[str, Any]:
        row = conn.execute(f"{self._PLANT_SELECT} WHERE p.id = ?", (plant_id,)).fetchone()
        if row is None:
            raise NotFound("Plant not found.")
        return _plant_dict(row, self.today())

    def get_plant(self, plant_id: int) -> dict[str, Any]:
        with self.connect() as conn:
            return self._plant(conn, plant_id)

    @staticmethod
    def _check_position(conn: sqlite3.Connection, bed: sqlite3.Row, x: float, y: float,
                        ignore_id: int = 0) -> None:
        if not _holds(bed, x, y):
            raise Conflict(f"That position is outside the {'bed' if bed['kind'] == 'bed' else 'pot'}.")
        if conn.execute(
            "SELECT 1 FROM plants WHERE bed_id = ? AND archived_on IS NULL AND id != ? "
            "AND ABS(x_cm - ?) < 1 AND ABS(y_cm - ?) < 1",
            (bed["id"], ignore_id, x, y),
        ).fetchone():
            raise Conflict("Something is already planted in that spot.")

    def create_plants(self, values: dict[str, Any], positions: list[dict[str, float]],
                      occurred_at: str) -> list[dict[str, Any]]:
        """Place one or more plants of the same crop and log the planting once."""
        with self.connect() as conn:
            bed = self._get(conn, "beds", values["bed_id"], "Bed")
            crop = self._crop(conn, values["crop_id"])
            log_id = self._log(
                conn, type="planting", source="manual", occurred_at=occurred_at,
                title=_planting_title(values["method"], len(positions), crop["name"]),
                notes=values.get("variety") or "", bed_id=bed["id"], bed_name=bed["name"],
                crop_id=crop["id"], quantity=len(positions),
            )
            ids = []
            for spot in positions:
                self._check_position(conn, bed, spot["x_cm"], spot["y_cm"])
                ids.append(self._insert(conn, "plants", (*PLANT_COLUMNS, "log_id", "created_at"),
                                        {**values, **spot, "log_id": log_id, "created_at": utc_iso()}))
            return [self._plant(conn, i) for i in ids]

    def update_plant(self, plant_id: int, values: dict[str, Any], logged_at: str) -> dict[str, Any]:
        """Change a plant. logged_at is where its planting date belongs in the activity log."""
        with self.connect() as conn:
            plant = self._plant(conn, plant_id)
            if "x_cm" in values or "y_cm" in values:
                bed = self._get(conn, "beds", plant["bed_id"], "Bed")
                self._check_position(conn, bed, values.get("x_cm", plant["x_cm"]),
                                     values.get("y_cm", plant["y_cm"]), ignore_id=plant_id)
            self._update(conn, "plants", PLANT_COLUMNS, plant_id, values)
            changed = self._plant(conn, plant_id)
            if any(plant[key] != changed[key] for key in ("planted_on", "method")):
                self._relog_planting(conn, plant, changed, logged_at)
            return self._plant(conn, plant_id)

    def _relog_planting(self, conn: sqlite3.Connection, old: dict[str, Any], new: dict[str, Any],
                        logged_at: str) -> None:
        """Move a plant whose date or method was corrected to the planting entry where it now belongs."""
        entry = conn.execute("SELECT * FROM activity_logs WHERE id = ?", (old["log_id"],)).fetchone()
        if entry is None:
            return  # the entry was deleted from the log, so leave it at that
        twin = conn.execute(
            "SELECT log_id FROM plants WHERE bed_id = ? AND crop_id = ? AND planted_on = ? AND method = ? "
            "AND id != ? AND log_id != ? ORDER BY id LIMIT 1",
            (new["bed_id"], new["crop_id"], new["planted_on"], new["method"], new["id"], old["log_id"]),
        ).fetchone()
        log_id = twin["log_id"] if twin else self._log(
            conn, type="planting", source="manual", title="", notes=new["variety"],
            occurred_at=logged_at if new["planted_on"] != old["planted_on"] else entry["occurred_at"],
            bed_id=new["bed_id"], bed_name=new["bed_name"], crop_id=new["crop_id"],
        )
        conn.execute("UPDATE plants SET log_id = ? WHERE id = ?", (log_id, new["id"]))
        self._recount_planting(conn, log_id, new)
        self._recount_planting(conn, old["log_id"], old)

    @staticmethod
    def _recount_planting(conn: sqlite3.Connection, log_id: int | None, plant: dict[str, Any]) -> None:
        """Make a planting entry match the plants that belong to it, or drop it when none are left."""
        left = conn.execute("SELECT COUNT(*) AS n FROM plants WHERE log_id = ?", (log_id,)).fetchone()["n"]
        if left:
            conn.execute("UPDATE activity_logs SET quantity = ?, title = ? WHERE id = ?",
                         (left, _planting_title(plant["method"], left, plant["crop_name"]), log_id))
        else:
            conn.execute("DELETE FROM activity_logs WHERE id = ?", (log_id,))

    def delete_plant(self, plant_id: int) -> None:
        """Erase a plant that was placed by mistake and correct its planting entry."""
        with self.connect() as conn:
            plant = self._plant(conn, plant_id)
            conn.execute("DELETE FROM plants WHERE id = ?", (plant_id,))
            self._recount_planting(conn, plant["log_id"], plant)

    def _same_planting(self, conn: sqlite3.Connection, plant: dict[str, Any], group: bool) -> list[int]:
        """Ids of the plant, plus everything planted with it when group is set."""
        if not group:
            return [plant["id"]]
        rows = conn.execute(
            "SELECT id FROM plants WHERE bed_id = ? AND crop_id = ? AND planted_on = ? "
            "AND method = ? AND archived_on IS NULL",
            (plant["bed_id"], plant["crop_id"], plant["planted_on"], plant["method"]),
        )
        return [r["id"] for r in rows]

    def finish_plant(self, plant_id: int, *, today: str, occurred_at: str, harvest: bool,
                     archive: bool, group: bool, reason: str = "", weight_g: float | None = None,
                     quantity: int | None = None, notes: str = "") -> dict[str, Any]:
        """Log a harvest, remove plants from the bed, or both. today is the day that it happened."""
        with self.connect() as conn:
            plant = self._plant(conn, plant_id)
            if plant["archived_on"]:
                raise Conflict("That plant has already been removed.")
            if harvest and plant["planted_on"] > today:
                raise Conflict("That's before it was planted.")
            ids = self._same_planting(conn, plant, group)
            count = f"{len(ids)} × " if len(ids) > 1 else ""
            common = dict(source="manual", occurred_at=occurred_at, bed_id=plant["bed_id"],
                          bed_name=plant["bed_name"], crop_id=plant["crop_id"], plant_id=plant_id)
            if harvest:
                self._log(conn, type="harvest", title=f"Harvested {plant['crop_name']}",
                          weight_g=weight_g, quantity=quantity, notes=notes, **common)
            if archive:
                conn.executemany(
                    "UPDATE plants SET archived_on = ?, archive_reason = ? WHERE id = ?",
                    [(today, reason or ("Harvested" if harvest else "Removed"), i) for i in ids],
                )
                self._log(conn, type="removal", title=f"Removed {count}{plant['crop_name']}",
                          quantity=len(ids), notes=reason if not harvest else "", **common)
                if plant["planted_on"] > today:  # only planned, so it never went in
                    for one in [self._plant(conn, i) for i in ids]:
                        conn.execute("UPDATE plants SET log_id = NULL WHERE id = ?", (one["id"],))
                        self._recount_planting(conn, one["log_id"], one)
            return {"plant": self._plant(conn, plant_id), "affected": len(ids) if archive else 1}

    # ------------------------------------------------------------------ crop rotation

    _PAST_CROP_SELECT = (
        "SELECT a.*, c.name AS crop_name, c.family, c.spacing_cm FROM past_crops a JOIN crops c ON c.id = a.crop_id "
    )

    def bed_history(self, bed_id: int) -> list[dict[str, Any]]:
        """What grew in a bed before, newest first.

        Plants that left on the same day make one entry with their spots. An entry that was made by
        hand has an id and an area instead.
        """
        with self.connect() as conn:
            self._get(conn, "beds", bed_id, "Bed")
            plants = conn.execute(
                "SELECT p.crop_id, c.name AS crop_name, c.family, c.spacing_cm, p.planted_on, "
                "p.archived_on AS ended_on, p.x_cm, p.y_cm FROM plants p JOIN crops c ON c.id = p.crop_id "
                "WHERE p.bed_id = ? AND p.archived_on >= DATE(p.planted_on, ?) ORDER BY p.id",
                (bed_id, f"+{SETTLED_DAYS} days"),
            ).fetchall()
            by_hand = conn.execute(f"{self._PAST_CROP_SELECT} WHERE a.bed_id = ? ORDER BY a.id", (bed_id,)).fetchall()
        entries: dict[Any, dict[str, Any]] = {}
        for row in map(dict, plants):
            spot = [row.pop("x_cm"), row.pop("y_cm")]
            key = (row["crop_id"], row["planted_on"], row["ended_on"])
            entries.setdefault(key, {"id": None, **row, "spots": [], "area": None})["spots"].append(spot)
        return sorted([*entries.values(), *map(_past_crop_dict, by_hand)], key=lambda e: e["ended_on"], reverse=True)

    def add_past_crop(self, bed_id: int, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            bed = self._get(conn, "beds", bed_id, "Bed")
            self._crop(conn, values["crop_id"])
            right, bottom = values["x_cm"] + values["width_cm"], values["y_cm"] + values["length_cm"]
            if right > bed["width_cm"] or bottom > bed["length_cm"]:
                raise Conflict("That area is outside the bed.")
            past_id = self._insert(conn, "past_crops", (*PAST_CROP_COLUMNS, "created_at"),
                                   {**values, "bed_id": bed_id, "created_at": utc_iso()})
            return _past_crop_dict(conn.execute(f"{self._PAST_CROP_SELECT} WHERE a.id = ?", (past_id,)).fetchone())

    def delete_past_crop(self, past_id: int) -> None:
        with self.connect() as conn:
            self._get(conn, "past_crops", past_id, "Earlier crop")
            conn.execute("DELETE FROM past_crops WHERE id = ?", (past_id,))

    # ------------------------------------------------------------------ feeds

    _FEED_SELECT = (
        "SELECT f.*, b.name AS bed_name, c.name AS crop_name, "
        "(SELECT MAX(occurred_at) FROM activity_logs a WHERE a.feed_id = f.id AND a.hidden = 0) AS last_applied "
        "FROM feeds f LEFT JOIN beds b ON b.id = f.bed_id LEFT JOIN crops c ON c.id = f.crop_id "
    )

    def list_feeds(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(f"{self._FEED_SELECT} ORDER BY f.next_due, f.product COLLATE NOCASE")
            return [dict(r) for r in rows]

    def _feed(self, conn: sqlite3.Connection, feed_id: int) -> dict[str, Any]:
        row = conn.execute(f"{self._FEED_SELECT} WHERE f.id = ?", (feed_id,)).fetchone()
        if row is None:
            raise NotFound("Feeding schedule not found.")
        return dict(row)

    def get_feed(self, feed_id: int) -> dict[str, Any]:
        with self.connect() as conn:
            return self._feed(conn, feed_id)

    def _check_feed_target(self, conn: sqlite3.Connection, feed: dict[str, Any]) -> None:
        if feed.get("bed_id") is None and feed.get("crop_id") is None:
            raise Conflict("Choose a bed or pot, a crop, or both.")
        if feed.get("bed_id") is not None:
            self._get(conn, "beds", feed["bed_id"], "Bed")
        if feed.get("crop_id") is not None:
            self._crop(conn, feed["crop_id"])

    def create_feed(self, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            self._check_feed_target(conn, values)
            feed_id = self._insert(conn, "feeds", (*FEED_COLUMNS, "created_at"),
                                   {**values, "created_at": utc_iso()})
            return self._feed(conn, feed_id)

    def update_feed(self, feed_id: int, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            self._check_feed_target(conn, self._feed(conn, feed_id) | values)
            self._update(conn, "feeds", FEED_COLUMNS, feed_id, values)
            return self._feed(conn, feed_id)

    def delete_feed(self, feed_id: int) -> None:
        with self.connect() as conn:
            self._feed(conn, feed_id)
            conn.execute("DELETE FROM feeds WHERE id = ?", (feed_id,))

    def apply_feed(self, feed_id: int, today: date, occurred_at: str, notes: str = "") -> dict[str, Any]:
        """Log an application and move the due date one interval on from today."""
        with self.connect() as conn:
            feed = self._feed(conn, feed_id)
            log_id = self._log(
                conn, type="feeding", source="manual", occurred_at=occurred_at,
                title=f"Applied {feed['product']}", notes=notes or format_dose(feed),
                bed_id=feed["bed_id"], bed_name=feed["bed_name"], crop_id=feed["crop_id"], feed_id=feed_id,
            )
            next_due = (today + timedelta(days=feed["interval_days"])).isoformat()
            conn.execute("UPDATE feeds SET next_due = ? WHERE id = ?", (next_due, feed_id))
            return {"feed": self._feed(conn, feed_id), "activity_id": log_id,
                    "previous_due": feed["next_due"]}

    # ------------------------------------------------------------------ activity log

    def _log(self, conn: sqlite3.Connection, **values: Any) -> int:
        return self._insert(conn, "activity_logs", (*ACTIVITY_COLUMNS, "created_at"),
                            {**values, "created_at": utc_iso()})

    _ACTIVITY_SELECT = (
        "SELECT a.*, COALESCE(b.name, a.bed_name) AS bed_label, c.name AS crop_name "
        "FROM activity_logs a LEFT JOIN beds b ON b.id = a.bed_id LEFT JOIN crops c ON c.id = a.crop_id "
    )

    def add_activity(self, values: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            if values.get("bed_id") is not None:
                values = {**values, "bed_name": self._get(conn, "beds", values["bed_id"], "Bed")["name"]}
            log_id = self._log(conn, **values)
            return dict(conn.execute(f"{self._ACTIVITY_SELECT} WHERE a.id = ?", (log_id,)).fetchone())

    def add_synced_activity(self, values: dict[str, Any]) -> bool:
        """Store an event read from Home Assistant once, however often it is seen."""
        row = {**values, "source": "ha", "created_at": utc_iso()}
        used = [c for c in (*ACTIVITY_COLUMNS, "created_at") if c in row]
        with self.connect() as conn:
            cursor = conn.execute(
                f"INSERT INTO activity_logs ({', '.join(used)}) VALUES ({', '.join('?' * len(used))}) "
                "ON CONFLICT(external_key) DO NOTHING",
                [row[c] for c in used],
            )
            return cursor.rowcount == 1

    def list_activity(self, *, bed_id: int | None = None, types: list[str] | None = None,
                      before: tuple[str, int] | None = None, limit: int = 50) -> list[dict[str, Any]]:
        """Entries, newest first. A planting that is dated ahead is left out until its day."""
        where = ["a.hidden = 0", "a.occurred_at <= ?"]
        params: list[Any] = [utc_iso(datetime.now(UTC) + timedelta(minutes=5))]
        if bed_id is not None:
            where.append("a.bed_id = ?")
            params.append(bed_id)
        if types:
            where.append(f"a.type IN ({', '.join('?' * len(types))})")
            params.extend(types)
        if before:
            where.append("(a.occurred_at, a.id) < (?, ?)")
            params.extend(before)
        with self.connect() as conn:
            rows = conn.execute(
                f"{self._ACTIVITY_SELECT} WHERE {' AND '.join(where)} "
                "ORDER BY a.occurred_at DESC, a.id DESC LIMIT ?",
                [*params, limit],
            )
            return [dict(r) for r in rows]

    def list_harvests(self) -> list[dict[str, Any]]:
        """Every logged harvest, oldest first, with just what is needed to add them up."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT a.occurred_at, a.crop_id, c.family, a.bed_id, a.weight_g, a.quantity, "
                "COALESCE(c.name, SUBSTR(a.title, LENGTH('Harvested ') + 1)) AS crop_name, "
                "COALESCE(b.name, a.bed_name) AS bed_label "
                "FROM activity_logs a LEFT JOIN beds b ON b.id = a.bed_id LEFT JOIN crops c ON c.id = a.crop_id "
                "WHERE a.type = 'harvest' AND a.hidden = 0 ORDER BY a.occurred_at, a.id"
            )
            return [dict(r) for r in rows]

    def delete_activity(self, activity_id: int) -> None:
        """Remove an entry. Synced entries are hidden so the next sync does not restore them."""
        with self.connect() as conn:
            row = self._get(conn, "activity_logs", activity_id, "Log entry")
            if row["external_key"]:
                conn.execute("UPDATE activity_logs SET hidden = 1 WHERE id = ?", (activity_id,))
            else:
                conn.execute("DELETE FROM activity_logs WHERE id = ?", (activity_id,))

    def last_watered(self) -> dict[int, dict[str, Any]]:
        """The most recent watering entry for each bed."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT bed_id, occurred_at, source, duration_min, litres FROM ("
                "  SELECT *, ROW_NUMBER() OVER (PARTITION BY bed_id ORDER BY occurred_at DESC, id DESC) AS n"
                "  FROM activity_logs WHERE type = 'watering' AND hidden = 0 AND bed_id IS NOT NULL"
                ") WHERE n = 1"
            )
            return {r["bed_id"]: dict(r) for r in rows}

    # ------------------------------------------------------------------ watering runs

    def start_run(self, entity_id: str, started: datetime, minutes: int) -> dict[str, Any]:
        with self.connect() as conn:
            if conn.execute("SELECT 1 FROM water_runs WHERE entity_id = ? AND status = 'active'",
                            (entity_id,)).fetchone():
                raise Conflict("That zone is already running.")
            run_id = self._insert(
                conn, "water_runs", ("entity_id", "started_at", "ends_at", "minutes", "status"),
                {"entity_id": entity_id, "started_at": utc_iso(started), "minutes": minutes,
                 "ends_at": utc_iso(started + timedelta(minutes=minutes)), "status": "active"},
            )
            return dict(self._get(conn, "water_runs", run_id, "Watering run"))

    def active_runs(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            return [dict(r) for r in conn.execute("SELECT * FROM water_runs WHERE status = 'active'")]

    def update_run(self, run_id: int, **values: Any) -> None:
        with self.connect() as conn:
            self._update(conn, "water_runs", ("ends_at", "ended_at", "minutes", "status", "last_error"), run_id, values)

    def run_covers(self, entity_id: str, begun: datetime, tolerance: timedelta) -> bool:
        """Whether an entity that came on at this moment did so for one of Garden Manager's own runs.

        A slow valve reports that it opened well after the run started, so any time up to its end counts.
        """
        with self.connect() as conn:
            return conn.execute(
                "SELECT 1 FROM water_runs WHERE entity_id = ? AND status != 'failed' AND started_at <= ? "
                "AND (started_at >= ? OR ended_at IS NULL OR ended_at >= ?)",
                (entity_id, utc_iso(begun + tolerance), utc_iso(begun - tolerance), utc_iso(begun)),
            ).fetchone() is not None


# ---------------------------------------------------------------------- helpers


def _crop_values(crop: dict[str, Any], columns: Iterable[str]) -> list[Any]:
    return [json.dumps(crop[c]) if c in CROP_MONTHS else crop[c] for c in columns]


def _crop_dict(row: sqlite3.Row) -> dict[str, Any]:
    crop = dict(row) | {field: [] for field in CROP_LINKS}
    for column in CROP_MONTHS:
        crop[column] = json.loads(crop[column])
    crop["is_custom"] = bool(crop["is_custom"])
    crop["is_edited"] = bool(crop["is_edited"])
    crop["is_tree"] = bool(crop["is_tree"])
    del crop["is_deleted"]
    return crop


def _planting_title(method: str, count: int, crop_name: str) -> str:
    verb = "Sowed" if method == "seed" else "Planted"
    return f"{verb} {count} × {crop_name}" if count > 1 else f"{verb} {crop_name}"


def _holds(bed: Any, x: float, y: float) -> bool:
    """Whether a spot is inside a bed or pot."""
    width, length = bed["width_cm"], bed["length_cm"]
    if bed["kind"] == "pot":
        return math.hypot(x - width / 2, y - length / 2) <= width / 2
    return 0 <= x <= width and 0 <= y <= length


def _tree_harvest(first: date, months: list[int], today: date) -> tuple[date, date]:
    """The harvest of a tree that is on now, or else its next one. It bears from its first day on, every year."""
    day = max(first, today)
    if not months or len(months) == 12:
        return first, day + timedelta(days=365)
    begin = day.replace(day=1)
    while begin.month not in months:
        begin = _next_month(begin)
    end = begin
    while (following := _next_month(end)).month in months:
        end = following
    while (previous := (begin - timedelta(days=1)).replace(day=1)).month in months:
        begin = previous
    return max(begin, first), end.replace(day=calendar.monthrange(end.year, end.month)[1])


def _next_month(day: date) -> date:
    return (day.replace(day=1) + timedelta(days=32)).replace(day=1)


def _plant_dict(row: sqlite3.Row, today: date) -> dict[str, Any]:
    """Add the first harvest, and the estimated harvest window, to a plant row. A tree has a window every year."""
    plant = dict(row)
    days, months = plant.pop("days_to_maturity"), json.loads(plant.pop("harvest_months"))
    seedling_days, harvest_days = plant.pop("seedling_days"), plant.pop("harvest_days")
    is_tree = bool(plant.pop("is_tree"))
    if plant["method"] == "seedling" and not is_tree:
        days = max(7, days - seedling_days)
    first = date.fromisoformat(plant["planted_on"]) + timedelta(days=days)
    start, end = _tree_harvest(first, months, today) if is_tree else (first, first + timedelta(days=harvest_days))
    return plant | {"first_harvest": first.isoformat(), "harvest_from": start.isoformat(), "harvest_to": end.isoformat()}


def _past_crop_dict(row: sqlite3.Row) -> dict[str, Any]:
    entry = {k: row[k] for k in ("id", "crop_id", "crop_name", "family", "spacing_cm", "ended_on")}
    area = {k: row[k] for k in ("x_cm", "y_cm", "width_cm", "length_cm")}
    return {**entry, "planted_on": None, "spots": None, "area": area}


def format_dose(feed: dict[str, Any]) -> str:
    """Describe a dose, e.g. '10 mL per 9 L' or '70 g per m²'."""
    if not feed["dose_amount"]:
        return ""
    unit = {"m2": "m²"}.get(feed["dose_per_unit"], feed["dose_per_unit"])
    per = feed["dose_per"] or 1
    quantity = unit if per == 1 and unit != "L" else f"{per:g} {unit}"
    return f"{feed['dose_amount']:g} {feed['dose_unit']} per {quantity}"
