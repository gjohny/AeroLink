import assert from "node:assert/strict";
import test from "node:test";
import { buildItineraryOptions, openingStatus } from "./itineraryPlanner.js";

test("opening hours recognize closed weekdays and visits that outlast closing", () => {
  const hours = "Mo-Fr 09:00-17:00; Sa,Su off";
  assert.equal(openingStatus(hours, "2026-11-29", 10 * 60), false);
  assert.equal(openingStatus(hours, "2026-11-30", 16 * 60, 120), false);
  assert.equal(openingStatus(hours, "2026-11-30", 10 * 60, 120), true);
  assert.equal(openingStatus("", "2026-11-30", 10 * 60), null);
});

test("three itinerary options include saved stops and fill missing categories", () => {
  const trip = {
    start_date: "2026-11-30",
    end_date: "2026-12-01",
    travelers: 2,
    budget: 1200,
  };
  const selected = [{
    id: 1,
    place_key: "museum",
    name: "City Museum",
    category: "activities",
    added_to_itinerary: true,
    place_metadata: {
      latitude: 41.9,
      longitude: 12.5,
      opening_hours: "Mo-Su 09:00-18:00",
    },
  }];
  const recommendations = {
    restaurants: [{
      id: "cafe",
      name: "Local Cafe",
      address: "Main Street",
      latitude: 41.91,
      longitude: 12.51,
      opening_hours: "Mo-Su 08:00-22:00",
      price_estimate_min: 15,
      price_estimate_max: 45,
      price_estimate_currency: "USD",
    }],
    accommodation: [{
      id: "hotel",
      name: "Central Hotel",
      latitude: 41.92,
      longitude: 12.52,
      price_estimate_min: 80,
      price_estimate_max: 220,
      price_estimate_currency: "USD",
    }],
  };

  const options = buildItineraryOptions(trip, selected, recommendations);
  assert.deepEqual(options.map((option) => option.id), ["saver", "balanced", "comfort"]);
  for (const option of options) {
    assert.ok(option.events.some((event) => event.place.name === "City Museum"));
    assert.ok(option.events.some((event) => event.place.name === "Local Cafe"));
    assert.ok(option.events.some((event) => event.place.name === "Central Hotel"));
    assert.equal(option.budget, 1200);
    assert.ok(option.total > 0);
  }
  assert.ok(options[0].total < options[2].total);
});

test("closed selected restaurants move to a later open day at a meal time", () => {
  const options = buildItineraryOptions(
    {
      start_date: "2026-11-29",
      end_date: "2026-11-30",
      travelers: 1,
      budget: null,
    },
    [{
      id: 1,
      place_key: "restaurant",
      name: "Neighborhood Bistro",
      category: "restaurants",
      place_metadata: {
        opening_hours: "Mo-Fr 09:00-17:00; Sa,Su off",
      },
    }],
  );

  const restaurant = options[0].events.find((event) => event.place.name === "Neighborhood Bistro");
  assert.equal(restaurant.date, "2026-11-30");
  assert.equal(restaurant.label, "Lunch");
  assert.equal(restaurant.startMinute, 12 * 60 + 30);
});

test("missing coordinates do not create fabricated travel estimates", () => {
  const options = buildItineraryOptions(
    {
      start_date: "2026-11-30",
      end_date: "2026-11-30",
      travelers: 1,
      budget: null,
    },
    ["Gallery", "Garden"].map((name) => ({
      id: name,
      place_key: name,
      name,
      category: "activities",
      place_metadata: { latitude: null, longitude: null },
    })),
  );

  assert.ok(options[0].events.every((event) => event.travel === null));
});
