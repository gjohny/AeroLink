#Tests for editing a trip's dates, travelers, and budget (PATCH /api/trips/<id>)

#Run from the backend folder with:  python -m unittest tests.test_trip_edit -v

import os
import unittest
from unittest.mock import patch

os.environ.setdefault("SECRET_KEY", "test-secret-key")

from app import create_app
from app.extensions import db
from config import Config


class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"


TRIP = {"destination": "Rome, Italy", "start_date": "2026-12-01", "end_date": "2026-12-08", "travelers": 2, "use_saved_preferences": True}


class TripEditTests(unittest.TestCase):
    def setUp(self):
        #Don't contact Unsplash during tests
        photo_patch = patch("app.trips.find_destination_photo", return_value = None)
        photo_patch.start()
        self.addCleanup(photo_patch.stop)

        self.app = create_app(TestConfig)
        self.ctx = self.app.app_context()
        self.ctx.push()

        self.owner = self.make_user("Owner", "owner@example.com")
        self.friend = self.make_user("Friend", "friend@example.com")
        self.stranger = self.make_user("Stranger", "stranger@example.com")

        self.trip_id = self.owner.post("/api/trips", json = TRIP).get_json()["trip"]["id"]

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def make_user(self, name, email):
        client = self.app.test_client()
        client.post("/api/auth/register", json = {"name": name, "email": email, "password": "password1234"})
        return client

    def edit(self, client = None, **fields):
        return (client or self.owner).patch(f"/api/trips/{self.trip_id}", json = fields)

    def test_add_a_budget_to_a_trip_without_one(self):
        res = self.edit(budget = 2500)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json()["trip"]["budget"], 2500)
        self.assertEqual(self.owner.get(f"/api/trips/{self.trip_id}").get_json()["trip"]["budget"], 2500)

    def test_change_dates_and_travelers(self):
        trip = self.edit(start_date = "2026-12-03", end_date = "2026-12-10", travelers = 4).get_json()["trip"]
        self.assertEqual((trip["start_date"], trip["end_date"], trip["travelers"]), ("2026-12-03", "2026-12-10", 4))

    def test_fields_left_out_keep_their_value(self):
        self.edit(budget = 900)
        trip = self.edit(travelers = 3).get_json()["trip"]
        self.assertEqual(trip["budget"], 900)
        self.assertEqual(trip["start_date"], "2026-12-01")

    def test_clearing_the_budget(self):
        self.edit(budget = 900)
        self.assertIsNone(self.edit(budget = "").get_json()["trip"]["budget"])

    def test_destination_and_preferences_are_not_changed(self):
        trip = self.edit(destination = "Paris", budget = 100).get_json()["trip"]
        self.assertEqual(trip["destination"], "Rome, Italy")

    def test_bad_values_are_rejected(self):
        self.assertEqual(self.edit(end_date = "2026-11-01").status_code, 400)
        self.assertEqual(self.edit(start_date = "soon").status_code, 400)
        self.assertEqual(self.edit(travelers = 0).status_code, 400)
        self.assertEqual(self.edit(travelers = "2").status_code, 400)
        self.assertEqual(self.edit(budget = -5).status_code, 400)
        self.assertEqual(self.edit(budget = "lots").status_code, 400)
        self.assertEqual(self.owner.patch(f"/api/trips/{self.trip_id}", data = "nope", content_type = "text/plain").status_code, 400)

    def test_a_rejected_edit_changes_nothing(self):
        self.edit(start_date = "2026-12-20", budget = 50)
        trip = self.owner.get(f"/api/trips/{self.trip_id}").get_json()["trip"]
        self.assertEqual((trip["start_date"], trip["budget"]), ("2026-12-01", None))

    def test_shared_members_cannot_edit(self):
        code = self.owner.post(f"/api/trips/{self.trip_id}/share").get_json()["code"]
        self.friend.post("/api/trips/join", json = {"code": code})

        self.assertEqual(self.edit(self.friend, budget = 1200).status_code, 403)
        self.assertIsNone(self.owner.get(f"/api/trips/{self.trip_id}").get_json()["trip"]["budget"])

    def test_owner_edit_shows_up_for_members(self):
        code = self.owner.post(f"/api/trips/{self.trip_id}/share").get_json()["code"]
        self.friend.post("/api/trips/join", json = {"code": code})

        self.edit(budget = 1200)
        self.assertEqual(self.friend.get(f"/api/trips/{self.trip_id}").get_json()["trip"]["budget"], 1200)

    def test_strangers_and_logged_out_users_cannot_edit(self):
        self.assertEqual(self.edit(self.stranger, budget = 1).status_code, 404)
        self.assertEqual(self.app.test_client().patch(f"/api/trips/{self.trip_id}", json = {"budget": 1}).status_code, 401)


if __name__ == "__main__":
    unittest.main()