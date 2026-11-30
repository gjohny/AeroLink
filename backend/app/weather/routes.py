from datetime import timedelta
from functools import wraps

from flask import Blueprint, jsonify, request, session
from ..extensions import db
from ..trip_sharing import accessible_trip, current_user
from .flight_import import flight_suggestion
from .models import WeatherPlan, WeatherEvent, utcnow
from . import providers
from .service import ensure_plan, validate_settings, local_window, refresh_trip, weather_result

weather_api = Blueprint("weather", __name__, url_prefix="/api")


def trip_weather_access(*, owner_only=False):
    def decorate(function):
        @wraps(function)
        def wrapped(trip_id, **kwargs):
            user = current_user()
            if not user:
                return jsonify(error="Not authenticated."), 401
            trip = accessible_trip(user, trip_id)
            if not trip:
                return jsonify(error="Trip not found."), 404
            if owner_only and trip.user_id != user.id:
                return jsonify(error="Only the trip owner can change weather settings or updates."), 403
            return function(trip, **kwargs)
        return wrapped
    return decorate


@weather_api.get("/weather/locations")
def search_locations():
    if not current_user():
        return jsonify(error="Not authenticated."), 401
    query = request.args.get("q", "").strip()
    if not 2 <= len(query) <= 200:
        return jsonify(error="Enter between 2 and 200 characters."), 400
    try:
        return jsonify(locations=providers.locations(query))
    except providers.ProviderError as exc:
        return jsonify(error=str(exc)), 503


@weather_api.get("/trips/<int:trip_id>/weather-plan")
@trip_weather_access()
def get_plan(trip):
    plan = db.session.get(WeatherPlan, trip.id)
    return jsonify(plan=plan.settings if plan else None, revision=plan.revision if plan else None)


@weather_api.get("/trips/<int:trip_id>/weather-plan/flight-suggestion")
@trip_weather_access(owner_only=True)
def get_flight_suggestion(trip):
    try:
        ids = [int(request.args[key]) if key in request.args else None for key in ("outbound", "return")]
    except ValueError:
        return jsonify(error="Invalid flight selection."), 400
    try:
        return jsonify(flight_suggestion(trip, *ids))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400


@weather_api.put("/trips/<int:trip_id>/weather-plan")
@trip_weather_access(owner_only=True)
def save_plan(trip):
    try:
        settings = validate_settings(request.get_json(silent=True))
        for leg, day, location in (("outbound", trip.start_date, settings.get("origin")),
                                    ("return", trip.end_date, settings["destination"])):
            if location:
                local_window(day, location, settings.get(f"{leg}_time"))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    plan = db.session.get(WeatherPlan, trip.id)
    now = utcnow()
    if plan and plan.lease_until and plan.lease_until > now:
        return jsonify(error="A weather refresh is running. Try saving again when it finishes."), 409
    if not plan:
        plan = WeatherPlan(trip_id=trip.id, settings=settings)
        db.session.add(plan)
    elif plan.settings != settings:
        plan.settings = settings
        plan.revision += 1
        plan.routes = {}
        plan.last_error = None
        plan.last_attempt_at = None
    plan.next_refresh_at = now
    db.session.commit()
    return jsonify(plan=plan.settings, revision=plan.revision)


@weather_api.get("/trips/<int:trip_id>/weather")
@trip_weather_access()
def get_weather(trip):
    plan = db.session.get(WeatherPlan, trip.id)
    if not plan and trip.user_id == session.get("user_id"):
        try:
            plan = ensure_plan(trip)
        except providers.ProviderError as exc:
            return jsonify(status="setup_required", setup_required=True, forecast=None, last_error=str(exc))
    if not plan:
        return jsonify(status="setup_required", setup_required=True, forecast=None,
                       last_error="Confirm your destination using location search to start weather monitoring.")
    # Reads never block on dozens of route forecasts; worker/manual refresh does that work.
    return jsonify(**weather_result(plan))


@weather_api.post("/trips/<int:trip_id>/weather/refresh")
@trip_weather_access(owner_only=True)
def refresh_weather(trip):
    plan = db.session.get(WeatherPlan, trip.id)
    if not plan:
        return jsonify(error="Save a weather plan before refreshing."), 400
    if plan.last_attempt_at and plan.last_attempt_at > utcnow() - timedelta(seconds=60):
        return jsonify(error="Please wait a minute before refreshing again."), 429
    refreshed = refresh_trip(trip.id)
    db.session.expire_all()
    plan = db.session.get(WeatherPlan, trip.id)
    if not plan:
        return jsonify(error="Trip not found."), 404
    return jsonify(**weather_result(plan), refreshed=refreshed)


@weather_api.get("/trips/<int:trip_id>/weather/events")
@trip_weather_access()
def list_events(trip):
    events = db.session.execute(db.select(WeatherEvent).filter_by(trip_id=trip.id)
                               .order_by(WeatherEvent.id.desc()).limit(100)).scalars().all()
    return jsonify(events=[event.to_dict() for event in events])


@weather_api.post("/trips/<int:trip_id>/weather/events/<int:event_id>/read")
@trip_weather_access(owner_only=True)
def read_event(trip, event_id):
    event = db.session.execute(db.select(WeatherEvent).filter_by(id=event_id, trip_id=trip.id)).scalar_one_or_none()
    if not event:
        return jsonify(error="Weather event not found."), 404
    event.is_read = True
    db.session.commit()
    return jsonify(event=event.to_dict())
