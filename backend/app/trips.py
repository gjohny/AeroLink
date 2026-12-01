from datetime import date
from math import isfinite

from flask import Blueprint, jsonify, request, session
from requests.exceptions import RequestException

from .geoapify_service import get_places

from .extensions import db
from .models import User, Trip, TravelPreference, SavedPlace, RecommendationFeedback
from .destination_images import find_destination_photo
from .rec_ranker import rank_recommendations
from .trip_sharing import accessible_trip, accessible_trips, remove_sharing, trip_for_user
from .alerts.flight_plan import remove_trip_flights


trips_api = Blueprint("trips_api", __name__, url_prefix="/api/trips")

FIELDS = (
    "interests",
    "cuisines",
    "dietary_restrictions",
    "accommodation_types",
    "amenities",
)


def current_user():
    user_id = session.get("user_id")
    return (
        db.session.get(User, user_id)
        if isinstance(user_id, int)
        else None
    )


def defaults(user_id):
    saved = db.session.execute(
        db.select(TravelPreference).filter_by(user_id=user_id)
    ).scalar_one_or_none()

    return {
        key: list(getattr(saved, key) or []) if saved else []
        for key in FIELDS
    }


def parse_trip(data, user_id):
    if not isinstance(data, dict):
        raise ValueError("Enter valid trip details.")

    destination = data.get("destination")

    if (
        not isinstance(destination, str)
        or not 1 <= len(destination.strip()) <= 200
    ):
        raise ValueError(
            "Destination is required (maximum 200 characters)."
        )

    try:
        start = date.fromisoformat(data["start_date"])
        end = date.fromisoformat(data["end_date"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("Enter valid start and end dates.")

    if end < start:
        raise ValueError(
            "End date must be on or after the start date."
        )

    raw_budget = data.get("budget")

    try:
        budget = (
            float(raw_budget)
            if raw_budget not in (None, "")
            else None
        )
    except (TypeError, ValueError, OverflowError):
        raise ValueError("Budget must be a valid number.")

    if budget is not None and (
        not isfinite(budget) or budget < 0
    ):
        raise ValueError("Budget cannot be negative.")

    travelers = data.get("travelers", 1)

    if (
        isinstance(travelers, bool)
        or not isinstance(travelers, int)
        or not 1 <= travelers <= 100
    ):
        raise ValueError(
            "Travelers must be between 1 and 100."
        )

    use_saved = data.get(
        "use_saved_preferences", True
    )

    if not isinstance(use_saved, bool):
        raise ValueError(
            "Invalid preference selection."
        )

    if use_saved:
        snapshot = defaults(user_id)
    else:
        raw = data.get("preferences", {})

        if not isinstance(raw, dict):
            raise ValueError(
                "Invalid trip preferences."
            )

        snapshot = {}

        for field in FIELDS:
            items = raw.get(field, [])

            if (
                not isinstance(items, list)
                or len(items) > 50
                or any(
                    not isinstance(item, str)
                    or not item.strip()
                    or len(item) > 100
                    for item in items
                )
            ):
                raise ValueError(
                    f"Invalid {field} preferences."
                )

            snapshot[field] = list(items)

    return {
        "destination": destination.strip(),
        "start_date": start,
        "end_date": end,
        "budget": budget,
        "travelers": travelers,
        "preference_snapshot": snapshot,
    }


@trips_api.get("")
def list_trips():
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    # Trips the user owns plus trips shared with them
    trips = accessible_trips(user)

    trip_list = []
    for trip in trips:
        trip_list.append(trip_for_user(trip, user))

    return jsonify(
        trips=trip_list
    )


@trips_api.post("")
def create_trip():
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    data = request.get_json(silent=True)
    try:
        values = parse_trip(data, user.id)
        # Keep an explicit autocomplete selection for weather; free-text trips still work.
        from .weather.service import location_value
        destination_location = location_value(data.get("destination_location"))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400

    # Find an Unsplash photo for the destination.
    # If none is available, the trip is still created.
    photo = find_destination_photo(
        values["destination"]
    )

    trip = Trip(
        user_id=user.id,
        **values,
        **(photo or {}),
    )

    db.session.add(trip)
    if destination_location:
        from .weather.models import WeatherPlan
        db.session.flush()
        db.session.add(WeatherPlan(trip_id=trip.id, settings={
            "destination": destination_location, "origin": None, "mode": "flight",
            "outbound_time": None, "return_time": None,
        }))
    db.session.commit()

    return jsonify(
        trip=trip_for_user(trip, user)
    ), 201


@trips_api.get("/<int:trip_id>")
def get_trip(trip_id):
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    # Owners and members can both open the trip
    trip = accessible_trip(user, trip_id)

    if not trip:
        return jsonify(
            error="Trip not found."
        ), 404

    return jsonify(
        trip=trip_for_user(trip, user)
    ), 200


@trips_api.delete("/<int:trip_id>")
def delete_trip(trip_id):
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    # Owners and members can both open the trip
    trip = accessible_trip(user, trip_id)

    if not trip:
        return jsonify(
            error="Trip not found."
        ), 404

    # Only the owner can delete. Members use "Leave trip" instead.
    if trip.user_id != user.id:
        return jsonify(
            error="Only the trip owner can delete this trip."
        ), 403

    remove_sharing(trip)
    remove_trip_flights(trip)
    # Delete saved places before deleting their parent trip.
    db.session.execute(
        db.delete(SavedPlace).where(SavedPlace.trip_id == trip.id)
    )
    db.session.execute(db.delete(RecommendationFeedback).where(RecommendationFeedback.trip_id == trip.id))
    from .weather.models import delete_weather
    delete_weather([trip.id])
    db.session.delete(trip)
    db.session.commit()

    return jsonify(
        message="Trip deleted."
    )


@trips_api.post("/<int:trip_id>/photo")
def update_trip_photo(trip_id):
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    # Owners and members can both open the trip
    trip = accessible_trip(user, trip_id)

    if not trip:
        return jsonify(
            error="Trip not found."
        ), 404

    photo = find_destination_photo(
        trip.destination
    )

    if not photo:
        return jsonify(
            error=(
                "No destination photo available. "
                "Check your Unsplash API key "
                "or try again later."
            )
        ), 503

    trip.image_url = photo["image_url"]
    trip.image_credit = photo["image_credit"]

    db.session.commit()

    return jsonify(
        trip=trip_for_user(trip, user)
    )


def parse_trip_details(data, trip):
    # Validates an edit to a trip's dates, travelers, and budget.
    # Fields left out keep their current value. Same rules as creating a trip.
    if not isinstance(data, dict):
        raise ValueError("Enter valid trip details.")

    start = trip.start_date
    end = trip.end_date

    try:
        if "start_date" in data:
            start = date.fromisoformat(data["start_date"])
        if "end_date" in data:
            end = date.fromisoformat(data["end_date"])
    except (TypeError, ValueError):
        raise ValueError("Enter valid start and end dates.")

    if end < start:
        raise ValueError(
            "End date must be on or after the start date."
        )

    budget = trip.budget

    if "budget" in data:
        raw_budget = data["budget"]

        try:
            budget = (
                float(raw_budget)
                if raw_budget not in (None, "")
                else None
            )
        except (TypeError, ValueError, OverflowError):
            raise ValueError("Budget must be a valid number.")

        if budget is not None and (
            not isfinite(budget) or budget < 0
        ):
            raise ValueError("Budget cannot be negative.")

    travelers = data.get("travelers", trip.travelers)

    if (
        isinstance(travelers, bool)
        or not isinstance(travelers, int)
        or not 1 <= travelers <= 100
    ):
        raise ValueError(
            "Travelers must be between 1 and 100."
        )

    return {
        "start_date": start,
        "end_date": end,
        "budget": budget,
        "travelers": travelers,
    }


@trips_api.patch("/<int:trip_id>")
def update_trip(trip_id):
    # Edit a trip's dates, travelers, and budget.
    # Only the owner can edit; people the trip is shared with can view it.
    user = current_user()

    if not user:
        return jsonify(
            error="Not authenticated."
        ), 401

    trip = accessible_trip(user, trip_id)

    if not trip:
        return jsonify(
            error="Trip not found."
        ), 404

    if trip.user_id != user.id:
        return jsonify(
            error="Only the trip owner can edit this trip."
        ), 403

    try:
        details = parse_trip_details(
            request.get_json(silent=True),
            trip,
        )
    except ValueError as err:
        return jsonify(
            error=str(err)
        ), 400

    trip.start_date = details["start_date"]
    trip.end_date = details["end_date"]
    trip.budget = details["budget"]
    trip.travelers = details["travelers"]
    db.session.commit()

    return jsonify(
        trip=trip_for_user(trip, user)
    ), 200


@trips_api.patch('/<int:trip_id>/preferences')
def update_trip_preferences(trip_id):
    user = current_user()
    if not user:
        return jsonify(error='Not authenticated.'), 401

    trip = accessible_trip(user, trip_id)

    if not trip:
        return jsonify(error='Trip not found.'), 404

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error='Invalid request.'), 400

    raw = data.get('preferences')
    if not isinstance(raw, dict):
        return jsonify(error='Invalid trip preferences.'), 400

    updated = {}
    for field in FIELDS:
        items = raw.get(field, [])

        if (
            not isinstance(items, list)
            or len(items) > 50
            or any(
                not isinstance(item, str)
                or not item.strip()
                or len(item) > 100
                for item in items
            )
        ):
            return jsonify(
                error=f'Invalid {field} preferences.'
            ), 400

        cleaned = []
        seen = set()

        for item in items:
            value = item.strip()
            if value.casefold() not in seen:
                cleaned.append(value)
                seen.add(value.casefold())

        updated[field] = cleaned

    trip.preference_snapshot = updated
    db.session.commit()

    return jsonify(trip=trip_for_user(trip, user)), 200


def recommendation_trip(trip_id):
    user = current_user()

    if not user:
        return None, 401

    trip = accessible_trip(user, trip_id)

    if not trip:
        return None, 404

    return trip, None


@trips_api.get("/<int:trip_id>/saved-places")
def list_saved_places(trip_id):
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    places = db.session.execute(
        db.select(SavedPlace)
        .filter_by(trip_id=trip.id)
        .order_by(SavedPlace.created_at, SavedPlace.id)
    ).scalars().all()

    return jsonify(
        places=[place.to_dict() for place in places]
    ), 200


@trips_api.post("/<int:trip_id>/saved-places")
def save_place(trip_id):
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify(error="Invalid place data."), 400

    def string_field(key, limit, required=False):
        value = data.get(key, "")

        if value is None and not required:
            return ""

        if not isinstance(value, str):
            raise ValueError(f"Invalid {key}.")

        value = value.strip()

        if len(value) > limit or (required and not value):
            raise ValueError(f"Invalid {key}.")

        return value

    try:
        place_key = string_field("place_key", 100, True)
        name = string_field("name", 200, True)
        category = string_field("category", 30, True)
        detail = string_field("detail", 500)
        price = string_field("price", 100)
        image = string_field("image", 1000)
        why = string_field("why", 1000)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400

    metadata = data.get("place_metadata", {})
    if not isinstance(metadata, dict):
        return jsonify(error="Invalid place metadata."), 400
    # Store a small, known set of display fields only.
    allowed = (
        "address", "latitude", "longitude", "website", "phone",
        "catering", "facilities", "osm_tags", "categories",
        "photo_credit", "photo_source_url", "opening_hours",
        "price_amount", "price_currency", "price_unit", "price_type",
        "price_source", "price_estimate_min", "price_estimate_max",
        "price_estimate_currency",
    )
    metadata = {key: metadata[key] for key in allowed if key in metadata}
    if len(str(metadata)) > 12000:
        return jsonify(error="Place metadata is too large."), 400
    for key in ("latitude", "longitude"):
        value = metadata.get(key)
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value)):
            return jsonify(error="Invalid coordinates."), 400
    string_limits = {
        "address": 1000,
        "website": 1000,
        "phone": 100,
        "photo_credit": 300,
        "photo_source_url": 1000,
        "opening_hours": 1000,
        "price_currency": 8,
        "price_unit": 100,
        "price_type": 40,
        "price_source": 200,
        "price_estimate_currency": 8,
    }
    for key, limit in string_limits.items():
        if key in metadata and (
            not isinstance(metadata[key], str)
            or len(metadata[key]) > limit
        ):
            return jsonify(error="Invalid place metadata."), 400
    for key in (
        "price_amount",
        "price_estimate_min",
        "price_estimate_max",
    ):
        value = metadata.get(key)
        if value is not None and (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not isfinite(value)
            or value < 0
        ):
            return jsonify(error="Invalid place metadata."), 400
    for key in ("catering", "facilities", "osm_tags"):
        if key in metadata and not isinstance(metadata[key], dict):
            return jsonify(error="Invalid place metadata."), 400
    if "categories" in metadata and (not isinstance(metadata["categories"], list) or any(not isinstance(v, str) for v in metadata["categories"])):
        return jsonify(error="Invalid place metadata."), 400

    if category not in (
        "activities",
        "restaurants",
        "accommodation",
    ):
        return jsonify(error="Invalid category."), 400

    existing = db.session.execute(
        db.select(SavedPlace).filter_by(
            trip_id=trip.id,
            place_key=place_key,
        )
    ).scalar_one_or_none()

    if existing:
        return jsonify(place=existing.to_dict()), 200

    place = SavedPlace(
        trip_id=trip.id,
        place_key=place_key,
        name=name,
        category=category,
        detail=detail,
        price=price,
        image_url=image,
        why=why,
        place_metadata=metadata,
    )

    db.session.add(place)
    db.session.commit()

    return jsonify(place=place.to_dict()), 201


@trips_api.delete(
    "/<int:trip_id>/saved-places/<int:place_id>"
)
def remove_saved_place(trip_id, place_id):
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    place = db.session.execute(
        db.select(SavedPlace).filter_by(
            id=place_id,
            trip_id=trip.id,
        )
    ).scalar_one_or_none()

    if not place:
        return jsonify(error="Saved place not found."), 404

    db.session.delete(place)
    db.session.commit()

    return jsonify(message="Place removed."), 200


@trips_api.route("/<int:trip_id>/recommendations", methods=["GET", "POST"])
def get_trip_recommendations(trip_id):
    # Verify authentication and trip ownership.
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    # Read and validate the requested category.
    category = request.args.get("category", "activities")

    valid_categories = (
        "activities",
        "restaurants",
        "accommodation",
    )

    if category not in valid_categories:
        return jsonify(
            error="Invalid recommendation category."
        ), 400

    # POST requests are used by "Find New Places". Keep the
    # original GET behavior for normal loading and feedback refresh.
    excluded_ids = []
    if request.method == "POST":
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify(error="Invalid refresh request."), 400
        excluded_ids = payload.get("excluded_ids", [])
        if (
            not isinstance(excluded_ids, list)
            or len(excluded_ids) > 200
            or any(
                not isinstance(value, str)
                or len(value) != 64
                or any(char not in "0123456789abcdef" for char in value)
                for value in excluded_ids
            )
        ):
            return jsonify(error="Invalid excluded place IDs."), 400
        excluded_ids = list(dict.fromkeys(excluded_ids))

    feedback_records = db.session.execute(
        db.select(RecommendationFeedback)
        .filter_by(trip_id=trip.id)
    ).scalars().all()

    feedback_data = [
        record.to_dict()
        for record in feedback_records
    ]

    # Retrieve real places using the trip destination.
    try:
        places = get_places(
            destination=trip.destination,
            category=category,
            limit=20,
            preferences=trip.preference_snapshot or {},
            feedback_records=feedback_data,
            excluded_ids=excluded_ids,
        )

    except RequestException:
        return jsonify(
            error="Unable to retrieve recommendations right now."
        ), 502

    except RuntimeError:
        return jsonify(
            error="Recommendations service is not configured."
        ), 503

    return jsonify(
        destination=trip.destination,
        category=category,
        recommendations=places,
        exhausted=bool(request.method == "POST" and not places),
    ), 200


@trips_api.get("/<int:trip_id>/feedback")
def get_recommendation_feedback(trip_id):
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    records = db.session.execute(
        db.select(RecommendationFeedback)
        .filter_by(trip_id=trip.id)
    ).scalars().all()

    return jsonify(
        feedback=[record.to_dict() for record in records]
    ), 200


@trips_api.put("/<int:trip_id>/feedback/<place_key>")
def update_recommendation_feedback(trip_id, place_key):
    trip, error = recommendation_trip(trip_id)

    if error:
        return jsonify(
            error="Not authenticated." if error == 401
            else "Trip not found."
        ), error

    if len(place_key) != 64 or any(
        char not in "0123456789abcdef"
        for char in place_key
    ):
        return jsonify(error="Invalid place ID."), 400

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify(error="Invalid feedback."), 400

    preference = data.get("preference")
    category = data.get("category")
    categories = data.get("place_categories", [])

    if preference not in ("more", "less", None):
        return jsonify(error="Invalid feedback choice."), 400

    if category not in (
        "activities", "restaurants", "accommodation"
    ):
        return jsonify(error="Invalid category."), 400

    if (
        not isinstance(categories, list)
        or len(categories) > 50
        or any(
            not isinstance(value, str)
            or not 1 <= len(value) <= 100
            for value in categories
        )
    ):
        return jsonify(error="Invalid place categories."), 400

    existing = db.session.execute(
        db.select(RecommendationFeedback).filter_by(
            trip_id=trip.id,
            place_key=place_key,
        )
    ).scalar_one_or_none()

    if preference is None:
        if existing:
            db.session.delete(existing)
    elif existing:
        existing.preference = preference
        existing.category = category
        existing.place_categories = categories
    else:
        db.session.add(
            RecommendationFeedback(
                trip_id=trip.id,
                place_key=place_key,
                category=category,
                preference=preference,
                place_categories=categories,
            )
        )

    db.session.commit()

    return jsonify(
        place_key=place_key,
        preference=preference,
    ), 200


@trips_api.get("/<int:trip_id>/itinerary-selections")
def list_itinerary_selections(trip_id):
    trip, error = recommendation_trip(trip_id)
    if error:
        return jsonify(error="Not authenticated." if error == 401 else "Trip not found."), error
    places = db.session.execute(
        db.select(SavedPlace).filter_by(trip_id=trip.id, added_to_itinerary=True)
        .order_by(SavedPlace.created_at, SavedPlace.id)
    ).scalars().all()
    return jsonify(places=[place.to_dict() for place in places])


@trips_api.patch("/<int:trip_id>/saved-places/itinerary")
@trips_api.patch("/<int:trip_id>/saved-places/<int:place_id>/itinerary")
def update_itinerary_selection(trip_id, place_id=None):
    trip, error = recommendation_trip(trip_id)
    if error:
        return jsonify(error="Not authenticated." if error == 401 else "Trip not found."), error
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not isinstance(data.get("added_to_itinerary"), bool):
        return jsonify(error="Expected a boolean added_to_itinerary."), 400
    query = db.select(SavedPlace).filter_by(trip_id=trip.id)
    if place_id is not None:
        query = query.filter_by(id=place_id)
    places = db.session.execute(query.order_by(SavedPlace.created_at, SavedPlace.id)).scalars().all()
    if place_id is not None and not places:
        return jsonify(error="Saved place not found."), 404
    for place in places:
        place.added_to_itinerary = data["added_to_itinerary"]
    db.session.commit()
    return jsonify(places=[place.to_dict() for place in places])
