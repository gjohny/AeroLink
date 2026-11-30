from functools import lru_cache

from scripts.import_airports import COLUMNS, DEFAULT_SOURCE, clean_airports

from ..airports import lookup_airports
from ..alerts.flight_plan import flight_airport_codes
from ..extensions import db
from ..models import Flight, TripFlight
from . import providers
from .service import iso, location_value


@lru_cache(maxsize=1)
def bundled_airports():
    records, _ = clean_airports(DEFAULT_SOURCE)
    airports = {}
    for record in records:
        airport = dict(zip(COLUMNS, record))
        airports[airport["iata_code"]] = {
            "name": airport["name"], "city": airport["municipality"],
            "latitude": airport["latitude_deg"], "longitude": airport["longitude_deg"],
        }
    return airports


def flight_suggestion(trip, outbound_id, return_id):
    if outbound_id is None and return_id is None:
        raise ValueError("Choose at least one flight to use.")
    if outbound_id is not None and outbound_id == return_id:
        raise ValueError("Choose a different flight for each leg.")

    records = db.session.execute(
        db.select(TripFlight, Flight)
        .outerjoin(Flight, (Flight.flight_number == TripFlight.flight_number)
                   & (Flight.flight_date == TripFlight.flight_date))
        .where(TripFlight.trip_id == trip.id, TripFlight.id.in_(
            flight_id for flight_id in (outbound_id, return_id) if flight_id is not None))
    ).all()
    by_id = {flight.id: (flight, status) for flight, status in records}

    def leg(flight_id, date):
        if flight_id is None:
            return None, None, None
        record = by_id.get(flight_id)
        if record is None or record[0].flight_date != date:
            raise ValueError("Choose a flight saved for that trip date.")
        flight, status = record
        if status and status.status == "cancelled":
            raise ValueError("That flight is cancelled. Choose another flight.")
        departure, arrival = flight_airport_codes(flight, status)
        return departure, arrival, status.scheduled_departure if status else None

    outbound, outbound_arrival, outbound_time = leg(outbound_id, trip.start_date)
    returning, return_arrival, return_time = leg(return_id, trip.end_date)
    codes = {code for code in (outbound, outbound_arrival, returning, return_arrival) if code}
    airports = lookup_airports(codes)
    missing_codes = codes.difference(airports)
    if missing_codes:
        fallback = bundled_airports()
        airports.update({code: fallback[code] for code in missing_codes if code in fallback})

    def airport_location(*codes):
        for code in dict.fromkeys(codes):
            airport = airports.get(code)
            if airport is None:
                continue
            try:
                latitude, longitude = airport["latitude"], airport["longitude"]
                zone = providers.coordinate_timezone(latitude, longitude)
                location = location_value({
                    "label": f"{airport['city'] or airport['name']} ({code})",
                    "latitude": latitude, "longitude": longitude, "timezone": zone,
                })
                return location, code
            except (providers.ProviderError, ValueError):
                continue
        return None, None

    origin, origin_code = airport_location(outbound, return_arrival)
    destination, _ = airport_location(outbound_arrival, returning)
    return {
        "origin": origin, "destination": destination,
        "outbound_departure": iso(outbound_time) if outbound_time and origin_code == outbound else None,
        "return_departure": iso(return_time) if return_time and returning in airports else None,
    }
