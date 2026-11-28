import { useEffect, useMemo, useState } from "react";
import {
  buildItineraryOptions,
  formatCurrency,
  formatDistance,
} from "./itineraryPlanner";
import "../itinerary.css";

const CATEGORIES = ["activities", "restaurants", "accommodation"];
const CATEGORY_LABELS = {
  activities: "Activity",
  restaurants: "Meal",
  accommodation: "Stay",
};

async function readJson(response, fallback) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || fallback);
  }
  return body;
}

function dateLabel(value) {
  return new Date(`${value}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

function recommendationPlace(place, category) {
  return {
    ...place,
    category,
    suggested: true,
    place_metadata: {
      address: place.address || "",
      latitude: place.latitude ?? null,
      longitude: place.longitude ?? null,
      opening_hours: place.opening_hours || "",
      osm_tags: place.osm_tags || {},
      catering: place.catering || {},
      price_amount: place.price_amount ?? null,
      price_currency: place.price_currency || "",
      price_unit: place.price_unit || "",
      price_type: place.price_type || "",
      price_source: place.price_source || "",
      price_estimate_min: place.price_estimate_min ?? null,
      price_estimate_max: place.price_estimate_max ?? null,
      price_estimate_currency: place.price_estimate_currency || "",
    },
  };
}

function ItineraryEvent({ event }) {
  const isExactPrice = event.place.price_amount !== null
    && event.place.price_amount !== undefined
    && event.place.price_type === "osm_reported"
    && event.place.price_currency === "USD";
  const eventCost = event.category === "accommodation"
    ? `${formatCurrency(event.price)} / night`
    : formatCurrency(event.price);

  return (
    <article className="itinerary-event">
      <div className="itinerary-event-time">
        <strong>{event.timeLabel}</strong>
        <span>{event.label}</span>
      </div>
      <div className="itinerary-event-marker" aria-hidden="true" />
      <div className="itinerary-event-content">
        <div className="itinerary-event-heading">
          <div>
            <span className="itinerary-event-category">
              {CATEGORY_LABELS[event.category]}
            </span>
            <h3>{event.place.name}</h3>
          </div>
          {event.place.suggested && (
            <span className="itinerary-suggestion-tag">Suggested</span>
          )}
        </div>
        {(event.place.detail || event.place.place_metadata?.address) && (
          <p className="itinerary-event-address">
            {event.place.place_metadata?.address || event.place.detail}
          </p>
        )}
        {event.place.cuisine && (
          <p className="itinerary-event-note">Cuisine: {event.place.cuisine}</p>
        )}
        {event.category !== "accommodation" && (
          <p className="itinerary-event-note">
            {event.place.opening_hours
              ? `Listed hours: ${event.place.opening_hours}`
              : "Opening hours are not listed; confirm before visiting."}
          </p>
        )}
        {event.place.price_display && event.place.price_currency && event.place.price_currency !== "USD" && (
          <p className="itinerary-event-note">
            Listed price: {event.place.price_display} · not converted to USD
          </p>
        )}
        {event.hoursStatus === false && (
          <p className="itinerary-event-warning" role="status">
            Could not verify an open time for this stop during the trip.
          </p>
        )}
        <div className="itinerary-event-footer">
          <span>
            {isExactPrice ? "Reported admission" : "Approx. cost"}
            {event.category === "accommodation"
              ? " · estimate for room(s)"
              : " · for all travelers"}: {eventCost}
          </span>
          {event.travel && (
            <span>
              Leave around {event.travelStartLabel} · ~{event.travel.minutes} min ·{" "}
              {formatDistance(event.travel.distance)} · about{" "}
              {formatCurrency(event.travel.cost)}
            </span>
          )}
          {!event.travel && event.category !== "accommodation" && (
            <span>Travel to this stop is unavailable without a mapped previous location.</span>
          )}
        </div>
      </div>
    </article>
  );
}

export default function Itinerary({ tripId, onNavigate }) {
  const [trip, setTrip] = useState(null);
  const [selectedPlaces, setSelectedPlaces] = useState([]);
  const [recommendations, setRecommendations] = useState({});
  const [recommendationErrors, setRecommendationErrors] = useState({});
  const [selectedOption, setSelectedOption] = useState("balanced");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    async function loadItineraryInputs() {
      setLoading(true);
      setError("");
      setRecommendationErrors({});
      setTrip(null);
      setSelectedPlaces([]);
      setRecommendations({});

      try {
        const [tripResponse, selectionResponse] = await Promise.all([
          fetch(`/api/trips/${tripId}`, {
            credentials: "same-origin",
            signal: controller.signal,
          }),
          fetch(`/api/trips/${tripId}/itinerary-selections`, {
            credentials: "same-origin",
            signal: controller.signal,
          }),
        ]);
        const [tripBody, selectionBody] = await Promise.all([
          readJson(tripResponse, "Unable to load trip details."),
          readJson(selectionResponse, "Unable to load itinerary selections."),
        ]);
        const loadedTrip = tripBody.trip || tripBody;
        const places = selectionBody.places || [];
        if (!active) return;
        setTrip(loadedTrip);
        setSelectedPlaces(places);

        const missingCategories = CATEGORIES.filter(
          (category) => !places.some((place) => place.category === category),
        );
        const results = await Promise.all(missingCategories.map(async (category) => {
          try {
            const response = await fetch(
              `/api/trips/${tripId}/recommendations?category=${encodeURIComponent(category)}`,
              {
                credentials: "same-origin",
                signal: controller.signal,
              },
            );
            const body = await readJson(response, `Unable to get ${category} suggestions.`);
            return [category, (body.recommendations || []).map((place) => recommendationPlace(place, category)), ""];
          } catch (requestError) {
            if (requestError.name === "AbortError") throw requestError;
            return [category, [], requestError.message];
          }
        }));

        if (!active) return;
        setRecommendations(Object.fromEntries(results.map(([category, placesForCategory]) => [category, placesForCategory])));
        setRecommendationErrors(Object.fromEntries(
          results
            .filter(([, , message]) => message)
            .map(([category, , message]) => [category, message]),
        ));
      } catch (requestError) {
        if (active && requestError.name !== "AbortError") setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }

    loadItineraryInputs();
    return () => {
      active = false;
      controller.abort();
    };
  }, [tripId, reloadKey]);

  const options = useMemo(() => (
    trip ? buildItineraryOptions(trip, selectedPlaces, recommendations) : []
  ), [trip, selectedPlaces, recommendations]);
  const activeOption = options.find((option) => option.id === selectedOption) || options[1];

  if (loading) {
    return (
      <section className="itinerary-page">
        <p className="itinerary-loading">Building your trip plan...</p>
      </section>
    );
  }

  if (error || !trip) {
    return (
      <section className="itinerary-page">
        <button type="button" className="itinerary-back" onClick={() => onNavigate(`/trips/${tripId}`)}>
          ← Back to trip
        </button>
        <p className="itinerary-error" role="alert">{error || "Trip not found."}</p>
      </section>
    );
  }

  return (
    <section className="itinerary-page">
      <header className="itinerary-hero">
        <button type="button" className="itinerary-back" onClick={() => onNavigate(`/trips/${tripId}`)}>
          ← Back to trip
        </button>
        <span className="itinerary-eyebrow">YOUR TRIP, THOUGHTFULLY PLANNED</span>
        <h1>{trip.destination}</h1>
        <p>
          {dateLabel(trip.start_date)} – {dateLabel(trip.end_date)}
          {" · "}
          {trip.travelers} {trip.travelers === 1 ? "traveler" : "travelers"}
        </p>
        <div className="itinerary-hero-actions">
          <button type="button" className="itinerary-secondary" onClick={() => onNavigate(`/trips/${tripId}/recommendations`)}>
            Edit trip selections
          </button>
          <button type="button" className="itinerary-secondary" onClick={() => setReloadKey((value) => value + 1)}>
            Refresh plan
          </button>
        </div>
      </header>

      {recommendationErrors && Object.keys(recommendationErrors).length > 0 && (
        <aside className="itinerary-notice" role="status">
          <strong>Some suggestions could not be loaded.</strong>
          <p>
            Your selected places are still included. Check the recommendation service configuration or try again.
          </p>
          <ul>
            {Object.entries(recommendationErrors).map(([category, message]) => (
              <li key={category}>{CATEGORY_LABELS[category]}: {message}</li>
            ))}
          </ul>
        </aside>
      )}

      <div className="itinerary-intro">
        <div>
          <span className="itinerary-eyebrow">CHOOSE YOUR PACE</span>
          <h2>Three ways to experience your trip</h2>
          <p>
            Every plan includes your selected itinerary stops. Missing categories are filled with clearly marked suggestions when available.
          </p>
        </div>
        <div className="itinerary-selection-count">
          <strong>{selectedPlaces.length}</strong>
          <span>selected places</span>
        </div>
      </div>

      <div className="itinerary-options" role="group" aria-label="Choose an itinerary budget style">
        {options.map((option) => {
          const isSelected = option.id === activeOption?.id;
          const withinBudget = option.budget === null || option.total <= option.budget;
          return (
            <button
              type="button"
              key={option.id}
              className={`itinerary-option${isSelected ? " is-selected" : ""}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedOption(option.id)}
            >
              <span className="itinerary-option-top">
                <strong>{option.name}</strong>
                {isSelected && <span>Selected</span>}
              </span>
              <span className="itinerary-option-description">{option.description}</span>
              <span className="itinerary-option-price">{formatCurrency(option.total)}</span>
              {option.budget !== null ? (
                <span className={`itinerary-budget-status${withinBudget ? " within" : " over"}`}>
                  {withinBudget ? "Within" : "Over"} your {formatCurrency(option.budget)} trip budget
                </span>
              ) : (
                <span className="itinerary-budget-status">No trip budget set</span>
              )}
            </button>
          );
        })}
      </div>

      {activeOption && (
        <>
          <div className="itinerary-summary">
            <div>
              <span className="itinerary-eyebrow">{activeOption.name.toUpperCase()} PLAN</span>
              <h2>{formatCurrency(activeOption.total)} estimated total</h2>
              {activeOption.budget !== null && (
                <p>
                    {activeOption.total <= activeOption.budget
                      ? `${formatCurrency(activeOption.budget - activeOption.total)} remaining in your trip budget`
                      : `${formatCurrency(activeOption.total - activeOption.budget)} over your trip budget`}
                </p>
              )}
            </div>
            <div className="itinerary-cost-legend">
              <span>Includes scheduled admissions, meals, lodging, and estimated local travel.</span>
              <span>USD · local travel uses approximate distances, not live routes or fares. Airfare and taxes are excluded.</span>
              <span>Opening-hour checks use common weekly rules; confirm holiday and special hours.</span>
            </div>
          </div>

          {activeOption.accommodation && (
            <div className="itinerary-stay-summary">
              <span aria-hidden="true">⌂</span>
              <div>
                <strong>Stay: {activeOption.accommodation.name}</strong>
                <p>
                  {activeOption.accommodation.suggested ? "Suggested from recommendations" : "Your selected accommodation"}
                  {" · "}
                  {activeOption.accommodation.price_estimate_min != null
                    ? "Price range is an illustrative planning estimate."
                    : "Lodging uses a broad illustrative estimate unless a price is listed."}
                </p>
              </div>
            </div>
          )}

          {activeOption.unscheduled.length > 0 && (
            <div className="itinerary-warning" role="status">
              <strong>
                {activeOption.unscheduled.length} stop{activeOption.unscheduled.length === 1 ? "" : "s"} could not be scheduled within listed opening hours and trip dates.
              </strong>
              <ul>
                {activeOption.unscheduled.map((event, index) => (
                  <li key={`${event.place.place_key}-${index}`}>{event.place.name}</li>
                ))}
              </ul>
              <span>Confirm current hours or adjust your selections.</span>
            </div>
          )}

          {activeOption.days.map((day) => {
            const dayEvents = day.events;
            return (
              <section className="itinerary-day" key={day.date}>
                <header className="itinerary-day-header">
                  <div>
                    <span className="itinerary-eyebrow">DAY {activeOption.days.indexOf(day) + 1}</span>
                    <h2>{dateLabel(day.date)}</h2>
                  </div>
                  <span>{dayEvents.length} planned stop{dayEvents.length === 1 ? "" : "s"}</span>
                </header>
                {dayEvents.length > 0 ? (
                  <div className="itinerary-timeline">
                    {dayEvents.map((event, index) => (
                      <ItineraryEvent
                        key={`${event.place.place_key}-${event.category}-${event.date}-${index}`}
                        event={event}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="itinerary-empty-day">
                    No saved or recommended stops for this day yet.
                  </p>
                )}
              </section>
            );
          })}

          {selectedPlaces.length === 0 && activeOption.events.length === 0 && (
            <div className="itinerary-empty">
              <h2>No itinerary stops are available yet</h2>
              <p>
                Save places for this trip or retry recommendations to generate suggestions.
              </p>
              <button type="button" className="itinerary-primary" onClick={() => onNavigate(`/trips/${tripId}/recommendations`)}>
                Open recommendations
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
