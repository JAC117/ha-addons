import sqlite3
from datetime import date, datetime, timedelta

import pytest

from app import database
from app.database import Database

TODAY = date.today()


def plant(client, bed, crop="tomato", spots=((30, 30),), **extra):
    body = {"bed_id": bed["id"], "crop_id": crop, "positions": [{"x_cm": x, "y_cm": y} for x, y in spots]} | extra
    return client.post("/api/plants", json=body)


# ---------------------------------------------------------------- crops


def test_supplied_crops_are_complete_and_consistent(client):
    crops = {c["id"]: c for c in client.get("/api/crops").json()}
    assert len(crops) >= 25
    for wanted in ("tomato capsicum chilli basil lettuce spinach silverbeet carrot beetroot broccoli zucchini "
                   "cucumber beans peas garlic onion strawberry coriander parsley").split():
        assert wanted in crops
    raw = {c["id"]: c for c in database.load_crop_file()["crops"]}
    required = {"id", "name", "family", "spacing_cm", "days_to_maturity", "sun", "water_needs", "sow_months",
                "transplant_months", "harvest_months", "companions", "antagonists", "notes"}
    for crop_id, crop in raw.items():
        assert required <= crop.keys()
        assert crop["sow_months"] or crop["transplant_months"]
        assert crop["harvest_months"]
        assert crop["sun"] in {"Full Sun", "Part Shade"} and crop["water_needs"] in {"Low", "Medium", "High"}
        assert not set(crop["companions"]) & set(crop["antagonists"])
        assert set(crops[crop_id]["companions"]) == set(crop["companions"])
        for other in crop["companions"]:
            assert crop_id in raw[other]["companions"]
        for other in crop["antagonists"]:
            assert crop_id in raw[other]["antagonists"]


def test_crop_edits_survive_restart_and_can_be_reset(make_client):
    with make_client() as client:
        edited = client.patch("/api/crops/tomato", json={"sow_months": [9, 8, 8], "companions": ["carrot"]}).json()
        assert edited["sow_months"] == [8, 9] and edited["is_edited"]
        basil = next(c for c in client.get("/api/crops").json() if c["id"] == "basil")
        assert "tomato" not in basil["companions"], "links are two-way"
    with make_client() as client:
        crops = {c["id"]: c for c in client.get("/api/crops").json()}
        assert crops["tomato"]["sow_months"] == [8, 9] and crops["tomato"]["companions"] == ["carrot"]
        assert not crops["basil"]["is_edited"] and "tomato" not in crops["basil"]["companions"]
        reset = client.post("/api/crops/tomato/reset").json()
        assert not reset["is_edited"] and "basil" in reset["companions"] and 7 in reset["sow_months"]


def test_custom_crop_lifecycle(client, bed):
    body = {"name": "Okra", "family": "Malvaceae", "spacing_cm": 45, "days_to_maturity": 65, "sun": "Full Sun",
            "water_needs": "Medium", "sow_months": [10, 11], "companions": ["basil"]}
    crop = client.post("/api/crops", json=body).json()
    assert crop["is_custom"] and crop["id"] == "custom_okra"
    assert client.post("/api/crops", json=body).json()["id"] == "custom_okra_2"
    assert plant(client, bed, crop["id"]).status_code == 201
    assert client.delete(f"/api/crops/{crop['id']}").status_code == 409
    assert client.delete("/api/crops/custom_okra_2").status_code == 204
    assert client.delete("/api/crops/tomato").status_code == 409


def test_custom_crop_can_be_deleted_once_its_plants_are_gone(client, bed):
    body = {"name": "Okra", "family": "Malvaceae", "spacing_cm": 45, "days_to_maturity": 65, "sun": "Full Sun",
            "water_needs": "Medium", "companions": ["basil"]}
    okra = client.post("/api/crops", json=body).json()["id"]
    planted = plant(client, bed, okra).json()[0]
    assert "still planted in North bed" in client.delete(f"/api/crops/{okra}").json()["detail"]
    client.post(f"/api/plants/{planted['id']}/remove", json={})
    schedule = feed(client, crop_id=okra).json()
    assert "feeding schedule" in client.delete(f"/api/crops/{okra}").json()["detail"]
    client.delete(f"/api/feeds/{schedule['id']}")
    assert client.delete(f"/api/crops/{okra}").status_code == 204
    crops = {c["id"]: c for c in client.get("/api/crops").json()}
    assert okra not in crops and okra not in crops["basil"]["companions"]
    assert "is_deleted" not in crops["basil"]
    # What grew is still on record, and nothing new can use the crop.
    assert client.get("/api/plants?archived=true").json()[0]["crop_name"] == "Okra"
    assert plant(client, bed, okra).status_code == 404 and client.delete(f"/api/crops/{okra}").status_code == 404
    assert client.patch("/api/crops/basil", json={"companions": [okra]}).status_code == 409
    assert client.post("/api/crops", json=body).json()["name"] == "Okra"


@pytest.mark.parametrize("change", [
    {"sow_months": [13]}, {"spacing_cm": 0}, {"name": None}, {"id": "x"}, {"companions": ["nope"]},
    {"companions": ["tomato"]}, {"companions": ["basil"], "antagonists": ["basil"]},
])
def test_bad_crop_edits_are_rejected(client, change):
    response = client.patch("/api/crops/tomato", json=change)
    assert response.status_code in {409, 422} and isinstance(response.json()["detail"], str)


# ---------------------------------------------------------------- beds and plants


def test_bed_rules(client, bed):
    assert client.post("/api/beds", json={"name": " ", "width_cm": 100, "length_cm": 120}).status_code == 422
    assert client.patch(f"/api/beds/{bed['id']}", json={"water_entity": "light.kitchen"}).status_code == 422
    plant(client, bed, spots=((90, 110),))
    refused = client.patch(f"/api/beds/{bed['id']}", json={"width_cm": 60})
    assert refused.status_code == 409 and "1 plant sits outside" in refused.json()["detail"]
    assert client.patch(f"/api/beds/{bed['id']}", json={"width_cm": 200}).json()["width_cm"] == 200
    assert client.get("/api/beds").json()[0]["length_cm"] == 120


def test_spacing_is_advice_and_never_refuses_a_plant(client, bed):
    assert plant(client, bed, "tomato", spots=((50, 60),)).status_code == 201
    assert plant(client, bed, "pumpkin", spots=((50, 70), (40, 60))).status_code == 201, "right beside it"
    pot = client.post("/api/beds", json={"name": "Pot", "width_cm": 30, "length_cm": 30}).json()
    assert plant(client, pot, "pumpkin", spots=((10, 10), (20, 20))).status_code == 201, "wider than the bed itself"


def test_pots_are_round_and_keep_their_plants_in_the_middle(client):
    pot = client.post("/api/beds", json={"name": "Pot", "kind": "pot", "width_cm": 30, "length_cm": 99}).json()
    assert (pot["kind"], pot["width_cm"], pot["length_cm"]) == ("pot", 30, 30), "as long as it is wide"
    assert plant(client, pot, "lemon", spots=((15, 15),)).status_code == 201
    outside = plant(client, pot, "basil", spots=((3, 3),))
    assert outside.status_code == 409 and "outside the pot" in outside.json()["detail"], "in the corner of its square"
    assert client.patch(f"/api/beds/{pot['id']}", json={"width_cm": 50}).json()["length_cm"] == 50
    assert [(p["x_cm"], p["y_cm"]) for p in client.get("/api/plants").json()] == [(25, 25)], "repotted"
    assert plant(client, pot, "basil", spots=((25, 5),)).status_code == 201
    refused = client.patch(f"/api/beds/{pot['id']}", json={"width_cm": 30})
    assert refused.status_code == 409 and "1 plant sits outside" in refused.json()["detail"]
    assert [p["x_cm"] for p in client.get("/api/plants").json()] == [25, 25], "nothing moved"


def test_sizes_of_beds_and_pots(client, bed):
    assert bed["kind"] == "bed"
    small = {"name": "Small", "width_cm": 15, "length_cm": 15}
    assert client.post("/api/beds", json=small).status_code == 422
    planter = client.post("/api/beds", json=small | {"kind": "planter", "length_cm": 60}).json()
    assert (planter["width_cm"], planter["length_cm"]) == (15, 60)
    assert plant(client, planter, "thyme", spots=((1, 1),)).status_code == 201, "a planter has corners"


@pytest.mark.parametrize(("planted", "months", "today", "window"), [
    ("2020-06-01", [6, 7, 8], "2026-07-10", ("2026-06-01", "2026-08-31")),  # on now
    ("2020-06-01", [6, 7, 8], "2026-09-01", ("2027-06-01", "2027-08-31")),  # over, so the next one
    ("2020-06-01", [1, 2, 11, 12], "2026-12-24", ("2026-11-01", "2027-02-28")),  # across the new year
    ("2020-06-01", [1, 2, 11, 12], "2027-01-05", ("2026-11-01", "2027-02-28")),
    ("2020-06-01", [1, 2, 6], "2027-03-01", ("2027-06-01", "2027-06-30")),  # two seasons a year
    ("2026-12-01", [6, 7, 8], "2026-12-24", ("2030-06-01", "2030-08-31")),  # too young before that
    ("2024-07-15", [6, 7, 8], "2026-12-24", ("2027-07-15", "2027-08-31")),  # its first fruit comes halfway a season
    ("2020-06-01", list(range(1, 13)), "2026-12-24", ("2023-06-01", "2027-12-24")),  # all year
])
def test_a_tree_bears_every_year(make_client, monkeypatch, planted, months, today, window):
    monkeypatch.setattr("app.main.Garden.today", lambda self: date.fromisoformat(today))
    body = {"name": "Macadamia", "family": "Proteaceae", "spacing_cm": 400, "days_to_maturity": 1095, "sun": "Full Sun",
            "water_needs": "Medium", "harvest_months": months, "is_tree": True, "pot_cm": 60}
    with make_client() as client:
        assert client.post("/api/crops", json=body | {"harvest_months": []}).status_code == 422
        tree = client.post("/api/crops", json=body).json()
        assert tree["is_tree"] and tree["pot_cm"] == 60
        yard = client.post("/api/beds", json={"name": "Yard", "width_cm": 500, "length_cm": 500}).json()
        found = plant(client, yard, tree["id"], planted_on=planted).json()[0]
        assert (found["harvest_from"], found["harvest_to"]) == window


def test_a_tree_stays_after_a_harvest(client, bed):
    planted = (TODAY - timedelta(days=2000)).isoformat()
    tree = plant(client, bed, "lemon", planted_on=planted).json()[0]
    assert client.post(f"/api/plants/{tree['id']}/harvest", json={"quantity": 12}).status_code == 200
    after, = client.get("/api/plants").json()
    assert after["harvest_to"] >= TODAY.isoformat(), "never past its window"
    assert not any(h["past"] for h in client.get("/api/dashboard").json()["harvest"])


def test_supplied_trees(client):
    trees = {c["id"]: c for c in client.get("/api/crops").json() if c["is_tree"]}
    assert {"lemon", "lime", "orange", "mandarin", "fig", "apple", "peach", "olive"} <= trees.keys()
    for tree in trees.values():
        assert not tree["sow_months"] and tree["days_to_maturity"] >= 365 and tree["pot_cm"] >= 40
    assert all(c["pot_cm"] for c in client.get("/api/crops").json())


def test_planting_rules_and_harvest_window(client, bed):
    planted = (TODAY - timedelta(days=10)).isoformat()
    seedling = plant(client, bed, planted_on=planted).json()[0]
    assert seedling["harvest_from"] == (date.fromisoformat(planted) + timedelta(days=120 - 45)).isoformat()
    seed = client.patch(f"/api/plants/{seedling['id']}", json={"method": "seed"}).json()
    assert seed["harvest_from"] == (date.fromisoformat(planted) + timedelta(days=120)).isoformat()
    assert plant(client, bed, "basil").status_code == 409, "spot taken"
    assert plant(client, bed, spots=((130, 10),)).status_code == 409, "outside the bed"
    entry, = client.get("/api/activity").json()["items"]
    assert entry["occurred_at"][:10] in {planted, (date.fromisoformat(planted) - timedelta(days=1)).isoformat()}
    # A row is all or nothing.
    assert plant(client, bed, "basil", spots=((10, 10), (30, 30))).status_code == 409
    assert len(client.get(f"/api/plants?bed_id={bed['id']}").json()) == 1
    moved = client.patch(f"/api/plants/{seedling['id']}", json={"x_cm": 50, "y_cm": 60}).json()
    assert (moved["x_cm"], moved["y_cm"]) == (50, 60)


def test_harvest_and_removal(client, bed):
    rows = plant(client, bed, "carrot", spots=((10, 10), (20, 10), (30, 10))).json()
    first = rows[0]["id"]
    client.post(f"/api/plants/{first}/harvest", json={"weight_g": 400})
    assert len(client.get("/api/plants").json()) == 3
    result = client.post(f"/api/plants/{first}/harvest", json={"weight_g": 900, "remove": True, "group": True}).json()
    assert result["affected"] == 3 and result["plant"]["archive_reason"] == "Harvested"
    assert client.get("/api/plants").json() == []
    assert len(client.get("/api/plants?archived=true").json()) == 3
    assert client.post(f"/api/plants/{first}/remove", json={}).status_code == 409
    types = [i["type"] for i in client.get("/api/activity").json()["items"]]
    assert types == ["removal", "harvest", "harvest", "planting"]


def test_harvests_are_listed_for_the_totals(client, bed):
    first, second = plant(client, bed, spots=((30, 30), (30, 90)), planted_on=(TODAY - timedelta(days=90)).isoformat()).json()
    path = f"/api/plants/{first['id']}/harvest"
    earlier = (TODAY - timedelta(days=9)).isoformat()
    client.post(path, json={"weight_g": 400, "quantity": 3})
    client.post(path, json={"weight_g": 250.5, "occurred_at": f"{earlier}T18:30"})
    client.post("/api/activity", json={"type": "note", "notes": "not a harvest"})
    rows = client.get("/api/harvests").json()
    assert [(r["weight_g"], r["quantity"]) for r in rows] == [(250.5, None), (400, 3)], "oldest first"
    assert {(r["crop_name"], r["family"], r["bed_label"]) for r in rows} == {("Tomato", "Solanaceae", "North bed")}
    garden = client.app.state.garden
    assert garden.day_of(rows[0]["occurred_at"]).isoformat() == earlier

    # A harvest that finishes the plant takes it out of the bed on that day.
    done = client.post(f"/api/plants/{second['id']}/harvest", json={"occurred_at": f"{earlier}T18:30", "remove": True}).json()
    assert done["plant"]["archived_on"] == earlier

    too_early = client.post(path, json={"occurred_at": (TODAY - timedelta(days=91)).isoformat() + "T12:00"})
    assert too_early.status_code == 409 and "before it was planted" in too_early.json()["detail"]
    assert client.post(path, json={"occurred_at": "2099-01-01T00:00"}).status_code == 409

    # Totals outlive the bed, and an entry that is deleted from the log no longer counts.
    client.delete(f"/api/beds/{bed['id']}")
    assert [r["bed_label"] for r in client.get("/api/harvests").json()] == ["North bed"] * 3
    entry = client.get("/api/activity?type=harvest").json()["items"][0]
    client.delete(f"/api/activity/{entry['id']}")
    assert len(client.get("/api/harvests").json()) == 2


def test_deleting_a_mistake_corrects_the_log(client, bed):
    rows = plant(client, bed, "carrot", spots=((10, 10), (20, 10)), method="seed").json()
    client.delete(f"/api/plants/{rows[0]['id']}")
    entry, = client.get("/api/activity").json()["items"]
    assert entry["title"] == "Sowed Carrot" and entry["quantity"] == 1
    client.delete(f"/api/plants/{rows[1]['id']}")
    assert client.get("/api/activity").json()["items"] == []


def plantings(client):
    """Planting entries in the log, as (title, day)."""
    zone = client.app.state.garden.timezone
    return sorted((i["title"], datetime.fromisoformat(i["occurred_at"]).astimezone(zone).date())
                  for i in client.get("/api/activity?type=planting").json()["items"])


def test_correcting_a_planting_corrects_the_log(client, bed):
    first, second, third = plant(client, bed, "carrot", spots=((10, 10), (20, 10), (30, 10)), method="seed").json()
    earlier = TODAY - timedelta(days=12)
    client.patch(f"/api/plants/{first['id']}", json={"planted_on": earlier.isoformat()})
    assert plantings(client) == [("Sowed 2 × Carrot", TODAY), ("Sowed Carrot", earlier)]
    client.patch(f"/api/plants/{second['id']}", json={"planted_on": earlier.isoformat()})
    client.patch(f"/api/plants/{third['id']}", json={"planted_on": earlier.isoformat()})
    assert plantings(client) == [("Sowed 3 × Carrot", earlier)], "one entry again, as for one row"
    client.patch(f"/api/plants/{first['id']}", json={"method": "seedling"})
    assert plantings(client) == [("Planted Carrot", earlier), ("Sowed 2 × Carrot", earlier)]
    before = client.get("/api/activity").json()
    client.patch(f"/api/plants/{first['id']}", json={"x_cm": 50, "notes": "moved", "variety": "Nantes"})
    assert client.get("/api/activity").json() == before
    # An entry that was deleted from the log stays deleted.
    entry = next(i for i in before["items"] if i["title"] == "Planted Carrot")
    client.delete(f"/api/activity/{entry['id']}")
    client.patch(f"/api/plants/{first['id']}", json={"planted_on": TODAY.isoformat()})
    assert plantings(client) == [("Sowed 2 × Carrot", earlier)]


def test_planting_dated_ahead_is_logged_on_its_day(client, bed, monkeypatch):
    day = TODAY + timedelta(days=5)
    planned = plant(client, bed, "carrot", spots=((10, 10), (20, 10)), planted_on=day.isoformat()).json()
    assert plantings(client) == []
    garden = client.app.state.garden
    with garden.db.connect() as conn:
        at = conn.execute("SELECT occurred_at FROM activity_logs").fetchone()["occurred_at"]
    assert datetime.fromisoformat(at).astimezone(garden.timezone).date() == day
    # Brought forward to today, it shows up. Taken out before its day, it never does.
    client.patch(f"/api/plants/{planned[0]['id']}", json={"planted_on": TODAY.isoformat()})
    assert plantings(client) == [("Planted Carrot", TODAY)]
    client.post(f"/api/plants/{planned[1]['id']}/remove", json={})
    with garden.db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM activity_logs WHERE type = 'planting'").fetchone()[0] == 1


def test_deleting_a_bed_keeps_its_history(client, bed):
    plant(client, bed)
    assert client.delete(f"/api/beds/{bed['id']}").status_code == 204
    entry = client.get("/api/activity").json()["items"][0]
    assert entry["bed_id"] is None and entry["bed_label"] == "North bed"


# ---------------------------------------------------------------- crop rotation


def ago(days):
    return (TODAY - timedelta(days=days)).isoformat()


def history(client, bed):
    return client.get(f"/api/beds/{bed['id']}/history").json()


def leave(client, bed, crop, planted, gone, **extra):
    """Something that grew in the bed and was taken out again, both given in days ago."""
    rows = plant(client, bed, crop, planted_on=ago(planted), **extra).json()
    with client.app.state.garden.db.connect() as conn:
        conn.executemany("UPDATE plants SET archived_on = ? WHERE id = ?", [(ago(gone), r["id"]) for r in rows])
    return rows


def test_bed_history_comes_from_plants_that_were_removed(client, bed):
    assert history(client, bed) == {"years": 3, "crops": []}
    leave(client, bed, "tomato", 400, 200, spots=((30, 30), (30, 90)))
    leave(client, bed, "carrot", 150, 20, spots=((60, 30),))
    leave(client, bed, "tomato", 400, 180, spots=((80, 30),))  # one of the same planting lasted longer
    plant(client, bed, "beans", spots=((50, 60),), planted_on=ago(60))
    carrot, late, tomato = history(client, bed)["crops"]
    assert (carrot["crop_name"], carrot["family"], carrot["ended_on"]) == ("Carrot", "Apiaceae", ago(20))
    assert tomato["spots"] == [[30, 30], [30, 90]] and tomato["planted_on"] == ago(400) and tomato["area"] is None
    assert late["spots"] == [[80, 30]] and (late["crop_id"], late["spacing_cm"]) == ("tomato", 60)
    assert client.get("/api/beds/999/history").status_code == 404


def test_short_and_planned_plantings_do_not_count_for_rotation(client, bed):
    leave(client, bed, "tomato", 13, 0)
    assert history(client, bed)["crops"] == []
    leave(client, bed, "basil", 14, 0, spots=((60, 60),))
    assert [e["crop_id"] for e in history(client, bed)["crops"]] == ["basil"]
    ahead = plant(client, bed, "beans", spots=((80, 90),), planted_on=ago(-20)).json()[0]
    client.post(f"/api/plants/{ahead['id']}/remove", json={})
    assert len(history(client, bed)["crops"]) == 1


def test_earlier_crops_can_be_entered_by_hand(client, bed):
    half = {"crop_id": "potato", "ended_on": ago(300), "x_cm": 50, "y_cm": 0, "width_cm": 50, "length_cm": 120}
    path = f"/api/beds/{bed['id']}/history"
    added = client.post(path, json=half).json()
    assert added["family"] == "Solanaceae" and added["spots"] is None and added["area"]["x_cm"] == 50
    leave(client, bed, "carrot", 500, 400)
    assert [e["crop_id"] for e in history(client, bed)["crops"]] == ["potato", "carrot"], "in one list, newest first"
    for change, status in (({"ended_on": ago(-1)}, 409), ({"width_cm": 51}, 409), ({"length_cm": 0}, 422), ({"x_cm": -1}, 422),
                           ({"crop_id": "nope"}, 404), ({"ended_on": "0026-01-01"}, 422)):
        assert client.post(path, json=half | change).status_code == status, change
    assert client.post("/api/beds/999/history", json=half).status_code == 404
    assert client.delete(f"/api/history/{added['id']}").status_code == 204
    assert client.delete(f"/api/history/{added['id']}").status_code == 404
    assert client.get("/api/activity?type=note").json()["items"] == [], "it isn't something that happened today"
    client.post(path, json=half)
    assert client.delete(f"/api/beds/{bed['id']}").status_code == 204


def test_rotation_years(client, bed):
    assert client.put("/api/rotation", json={"years": 0}).json() == {"years": 0}
    assert history(client, bed)["years"] == 0
    assert client.put("/api/rotation", json={"years": 11}).status_code == 422
    assert client.put("/api/rotation", json={"years": 4}).status_code == 200 and history(client, bed)["years"] == 4


def test_crop_with_a_past_can_be_deleted(client, bed):
    body = {"name": "Okra", "family": "Malvaceae", "spacing_cm": 45, "days_to_maturity": 65, "sun": "Full Sun",
            "water_needs": "Medium"}
    okra = client.post("/api/crops", json=body).json()["id"]
    client.post(f"/api/beds/{bed['id']}/history", json={
        "crop_id": okra, "ended_on": ago(300), "x_cm": 0, "y_cm": 0, "width_cm": 100, "length_cm": 120})
    assert client.delete(f"/api/crops/{okra}").status_code == 204
    entry, = history(client, bed)["crops"]
    assert entry["crop_name"] == "Okra" and okra not in {c["id"] for c in client.get("/api/crops").json()}


# ---------------------------------------------------------------- feeding


def feed(client, **extra):
    body = {"product": "Liquid seaweed", "feed_type": "liquid", "dose_amount": 10, "dose_per": 9,
            "interval_days": 14, "next_due": (TODAY - timedelta(days=3)).isoformat()} | extra
    return client.post("/api/feeds", json=body)


def test_feeding_schedule(client, bed, ha):
    assert feed(client).status_code == 409, "needs a bed or a crop"
    schedule = feed(client, bed_id=bed["id"], crop_id="tomato").json()
    assert [f["id"] for f in client.get("/api/dashboard").json()["feeds_due"]] == [schedule["id"]]

    sent = client.post("/api/notifications/due").json()
    assert sent["sent_to"] == "notify.mobile_app_demo_phone"
    assert "Liquid seaweed for Tomato in North bed, 10 mL per 9 L (3 days overdue)" in ha.sent_notifications[0]["message"]

    applied = client.post(f"/api/feeds/{schedule['id']}/apply").json()
    assert applied["feed"]["next_due"] == (TODAY + timedelta(days=14)).isoformat()
    assert applied["feed"]["last_applied"] and applied["previous_due"] == schedule["next_due"]
    assert client.get("/api/dashboard").json()["feeds_due"] == []
    assert client.post("/api/notifications/due").json()["sent_to"] is None

    # Undo, the way the page does it.
    client.delete(f"/api/activity/{applied['activity_id']}")
    undone = client.patch(f"/api/feeds/{schedule['id']}", json={"next_due": applied["previous_due"]}).json()
    assert undone["last_applied"] is None and undone["next_due"] == schedule["next_due"]


def test_notifications_need_a_service(make_client, ha):
    options = {"climate_zone": "au_wa_perth", "notification_service": "", "default_unit": "metric"}
    with make_client(options=options) as client:
        assert client.post("/api/notifications/test").status_code == 409
    with make_client(options=options | {"notification_service": "notify.nobody"}) as client:
        assert "notify.nobody" in client.post("/api/notifications/test").json()["detail"]


# ---------------------------------------------------------------- dashboard and activity


def test_dashboard_harvest_groups(client, bed):
    plant(client, bed, "radish", spots=((10, 10), (20, 10)), method="seed",
          planted_on=(TODAY - timedelta(days=25)).isoformat())
    plant(client, bed, "garlic", spots=((50, 50),), method="seed")
    group, = client.get("/api/dashboard").json()["harvest"]
    assert group["crop_name"] == "Radish" and group["count"] == 2 and group["days"] == 5
    for crop in client.get("/api/dashboard").json()["plant_now"]:
        assert crop["sow"] or crop["transplant"]


def test_activity_filters_and_paging(client, bed):
    other = client.post("/api/beds", json={"name": "South bed", "width_cm": 100, "length_cm": 120}).json()
    for n in range(5):
        client.post("/api/activity", json={"type": "watering", "bed_id": bed["id"], "litres": n + 1})
    client.post("/api/activity", json={"type": "note", "bed_id": other["id"], "notes": "<b>aphids</b>"})
    assert len(client.get(f"/api/activity?bed_id={bed['id']}").json()["items"]) == 5
    assert len(client.get("/api/activity?type=note&type=harvest").json()["items"]) == 1
    seen, cursor = [], ""
    while cursor is not None:
        page = client.get("/api/activity?limit=2" + (f"&before={cursor}" if cursor else "")).json()
        seen += [i["id"] for i in page["items"]]
        cursor = page["next"]
    assert len(seen) == len(set(seen)) == 6
    assert client.get("/api/activity?before=1;DROP").status_code == 422
    assert client.post("/api/activity", json={"type": "watering"}).status_code == 422
    assert client.post("/api/activity", json={"type": "note", "notes": "x", "occurred_at": "2099-01-01T00:00"}).status_code == 409


@pytest.mark.parametrize(("method", "path", "body", "status"), [
    ("POST", "plants", {"crop_id": "", "positions": [{"x_cm": 5, "y_cm": 5}]}, 404),
    ("POST", "plants", {"crop_id": "tomato", "planted_on": "9999-12-31", "positions": [{"x_cm": 5, "y_cm": 5}]}, 422),
    ("POST", "feeds", {"product": "x", "feed_type": "liquid", "interval_days": 7, "next_due": "2026-01-01",
                       "crop_id": ""}, 404),
    ("POST", "activity", {"type": "note", "notes": "x", "occurred_at": "0026-12-01T08:00"}, 422),
    ("GET", "plants?bed_id=99999999999999999999", None, 422), ("DELETE", "beds/99999999999999999999", None, 422),
])
def test_absurd_input_gets_a_readable_answer(client, bed, method, path, body, status):
    answer = client.request(method, f"/api/{path}", json=body and {"bed_id": bed["id"], **body})
    assert answer.status_code == status and isinstance(answer.json()["detail"], str)
    assert client.get("/api/plants").json() == []


# ---------------------------------------------------------------- storage


def test_database_from_the_first_version_is_upgraded(tmp_path, monkeypatch):
    path = tmp_path / "garden.db"
    monkeypatch.setattr(database, "MIGRATIONS", database.MIGRATIONS[:1])
    db = Database(path)
    db._migrate()
    with db.connect() as conn:
        conn.execute("INSERT INTO beds (name, width_cm, length_cm, created_at) VALUES ('Old bed', 90, 120, 'x')")
    monkeypatch.undo()
    db.initialise()
    assert db.list_beds()[0]["name"] == "Old bed" and len(db.list_crops()) >= 25


def test_failed_migration_leaves_the_database_alone(tmp_path, monkeypatch):
    path = tmp_path / "garden.db"
    Database(path).initialise()
    version = len(database.MIGRATIONS)
    monkeypatch.setattr(database, "MIGRATIONS", (*database.MIGRATIONS, "CREATE TABLE extra (id); SELECT nope;"))
    with pytest.raises(sqlite3.Error):
        Database(path).initialise()
    conn = sqlite3.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == version
    assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'extra'").fetchone()
    conn.close()
    monkeypatch.undo()
    monkeypatch.setattr(database, "MIGRATIONS", ())
    with pytest.raises(RuntimeError, match="newer version"):
        Database(path).initialise()
