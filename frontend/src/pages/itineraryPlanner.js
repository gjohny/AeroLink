const DAY_CODES = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const DAY_INDEX = Object.fromEntries(DAY_CODES.map((day, index) => [day, index]));
const PRICE_RANGES = {
  activities: [10, 40],
  restaurants: [15, 45],
  accommodation: [80, 220],
};
const PLAN_OPTIONS = [
  { id: "saver", name: "Saver", description: "Lower-cost estimates", level: 0 },
  { id: "balanced", name: "Balanced", description: "Mid-range estimates", level: 0.5 },
  { id: "comfort", name: "Comfort", description: "Higher-comfort estimates", level: 1 },
];

function getPlaceData(place) {
  const metadata = place.place_metadata || {};
  const tags = metadata.osm_tags || place.osm_tags || {};
  return {
    ...place,
    place_key: place.place_key || place.id,
    opening_hours: metadata.opening_hours || place.opening_hours || "",
    latitude: metadata.latitude ?? place.latitude ?? null,
    longitude: metadata.longitude ?? place.longitude ?? null,
    price_amount: metadata.price_amount ?? place.price_amount ?? null,
    price_estimate_min: metadata.price_estimate_min ?? place.price_estimate_min ?? null,
    price_estimate_max: metadata.price_estimate_max ?? place.price_estimate_max ?? null,
    price_currency: metadata.price_currency || place.price_currency || "USD",
    price_estimate_currency: metadata.price_estimate_currency || place.price_estimate_currency || "USD",
    cuisine: typeof tags.cuisine === "string" ? tags.cuisine : "",
  };
}

function dayNumbers(selector) {
  const matches = [...selector.matchAll(/\b(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?\b/g)];
  if (!matches.length) return null;

  const days = new Set();
  for (const match of matches) {
    const first = DAY_INDEX[match[1]];
    const last = DAY_INDEX[match[2] || match[1]];
    let current = first;
    days.add(current);
    while (current !== last) {
      current = (current + 1) % 7;
      days.add(current);
    }
  }
  return days;
}

function dateWeekday(date) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
}

function parseClock(value) {
  const [hours, minutes] = value.split(":").map(Number);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes !== 0)) return null;
  return hours * 60 + minutes;
}

export function openingStatus(openingHours, date, startMinute, durationMinutes = 0) {
  if (!openingHours || typeof openingHours !== "string") return null;
  if (/\b24\/7\b/i.test(openingHours.trim())) return true;

  const weekday = dateWeekday(date);
  let applicableRule = false;
  let open = null;
  const rules = openingHours.split(";");

  for (const rule of rules) {
    const times = [...rule.matchAll(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g)];
    const daySelector = dayNumbers(rule);
    if (daySelector && !daySelector.has(weekday)) continue;
    if (!daySelector && /\b(?:Mo|Tu|We|Th|Fr|Sa|Su)\b/.test(rule)) continue;

    applicableRule = true;
    if (/\b(?:off|closed)\b/i.test(rule)) {
      open = false;
      continue;
    }
    if (!times.length) {
      open = null;
      continue;
    }

    const matchingInterval = times.some((match) => {
      const start = parseClock(match[1]);
      let end = parseClock(match[2]);
      if (start === null || end === null) return false;
      if (end <= start) end += 24 * 60;
      const visitEnd = startMinute + durationMinutes;
      return startMinute >= start && visitEnd <= end;
    });
    open = matchingInterval;
  }

  return applicableRule ? open : null;
}

function addDays(date, amount) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + amount, 12));
  return next.toISOString().slice(0, 10);
}

function tripDays(trip) {
  const dates = [];
  const start = new Date(`${trip.start_date}T12:00:00Z`);
  const end = new Date(`${trip.end_date}T12:00:00Z`);
  const total = Math.max(1, Math.floor((end - start) / 86400000) + 1);
  for (let index = 0; index < total; index += 1) dates.push(addDays(trip.start_date, index));
  return dates;
}

function distanceBetween(from, to) {
  const rawValues = [from?.latitude, from?.longitude, to?.latitude, to?.longitude];
  if (rawValues.some((value) => value === null || value === undefined || value === "")) {
    return null;
  }
  const values = rawValues.map(Number);
  if (values.some((value) => !Number.isFinite(value))) return null;
  if (Math.abs(values[0]) > 90 || Math.abs(values[2]) > 90
    || Math.abs(values[1]) > 180 || Math.abs(values[3]) > 180) return null;
  const [lat1, lon1, lat2, lon2] = values.map((value) => value * Math.PI / 180);
  const latitudeDelta = lat2 - lat1;
  const longitudeDelta = lon2 - lon1;
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function estimatedPrice(place, category, level, travelers) {
  const amount = Number(place.price_amount);
  const currency = place.price_currency || place.place_metadata?.price_currency;
  if (
    Number.isFinite(amount)
    && place.price_amount !== null
    && place.price_amount !== ""
    && currency === "USD"
  ) {
    return category === "accommodation" ? amount : amount * travelers;
  }

  const estimateCurrency = place.price_estimate_currency
    || place.place_metadata?.price_estimate_currency;
  const hasUsdEstimate = !estimateCurrency || estimateCurrency === "USD";
  const minimum = hasUsdEstimate ? Number(place.price_estimate_min) : NaN;
  const maximum = hasUsdEstimate ? Number(place.price_estimate_max) : NaN;
  const fallback = PRICE_RANGES[category] || [0, 0];
  const low = Number.isFinite(minimum) && place.price_estimate_min !== null
    ? minimum
    : fallback[0];
  const high = Number.isFinite(maximum) && place.price_estimate_max !== null
    ? maximum
    : fallback[1];
  const estimate = low + (high - low) * level;

  if (category === "accommodation") {
    return estimate * Math.max(1, Math.ceil(travelers / 2));
  }
  return estimate * travelers;
}

function localTravel(from, to, level, travelers) {
  const distance = distanceBetween(from, to);
  if (distance === null) return null;
  const roadDistance = distance * 1.3;
  const minutes = Math.max(8, Math.ceil((roadDistance / 22) * 60 + 5));
  const costPerKm = 0.8 + level * 1.2;
  const cost = (2 + roadDistance * costPerKm) * travelers;
  return { distance: roadDistance, minutes, cost };
}

function timeText(minutes) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function eventDuration(category) {
  if (category === "activities") return 120;
  if (category === "accommodation") return 30;
  return 75;
}

function buildTasks(places, accommodation, dates) {
  const activities = places.filter((place) => place.category === "activities");
  const restaurants = places.filter((place) => place.category === "restaurants");
  const tasks = [];
  const activityDayCounts = Array(dates.length).fill(0);

  activities.forEach((place, index) => {
    const dayIndex = Math.floor(index * dates.length / Math.max(activities.length, 1));
    const position = activityDayCounts[dayIndex]++;
    tasks.push({
      place,
      category: "activities",
      dayIndex,
      preferredMinute: position === 0 ? 9 * 60 + 30 : 14 * 60 + 30 + (position - 1) * 150,
      duration: eventDuration("activities"),
      label: "Activity",
    });
  });

  restaurants.forEach((place, index) => {
    const dayIndex = Math.floor(index * dates.length / Math.max(restaurants.length, 1));
    const sameDayIndex = restaurants
      .slice(0, index)
      .filter((_, priorIndex) => Math.floor(priorIndex * dates.length / Math.max(restaurants.length, 1)) === dayIndex)
      .length;
    const meal = sameDayIndex % 2 === 0 ? "Lunch" : "Dinner";
    tasks.push({
      place,
      category: "restaurants",
      dayIndex,
      preferredMinute: meal === "Lunch" ? 12 * 60 + 30 : 19 * 60,
      duration: eventDuration("restaurants"),
      label: meal,
    });
  });

  const nights = Math.max(0, dates.length - 1);
  if (accommodation && nights > 0) {
    for (let index = 0; index < nights; index += 1) {
      tasks.push({
        place: accommodation,
        category: "accommodation",
        dayIndex: index,
        preferredMinute: 21 * 60,
        duration: eventDuration("accommodation"),
        label: index === 0 ? "Check in · overnight stay" : "Overnight stay",
      });
    }
  }

  return tasks.sort((left, right) => (
    left.dayIndex - right.dayIndex || left.preferredMinute - right.preferredMinute
  ));
}

function findOpenStart(place, date, preferredMinute, duration, cursor) {
  const first = Math.max(preferredMinute, cursor);
  for (let minute = first; minute <= 21 * 60; minute += 30) {
    const status = openingStatus(place.opening_hours, date, minute, duration);
    if (status !== false) return { minute, hoursStatus: status };
  }
  return null;
}

function scheduleTasks(tasks, dates, level, travelers) {
  const cursors = dates.map(() => 8 * 60 + 30);
  const previousPlaces = dates.map(() => null);
  const scheduled = [];
  const unscheduled = [];

  for (const task of tasks) {
    let result = null;
    for (let dayIndex = task.dayIndex; dayIndex < dates.length; dayIndex += 1) {
      const previous = previousPlaces[dayIndex];
      const travel = previous && task.category !== "accommodation"
        ? localTravel(previous, task.place, level, travelers)
        : null;
      const cursor = cursors[dayIndex] + (travel?.minutes || 0);
      const start = findOpenStart(
        task.place,
        dates[dayIndex],
        task.preferredMinute,
        task.duration,
        cursor,
      );
      if (!start) continue;

      result = {
        ...task,
        date: dates[dayIndex],
        startMinute: start.minute,
        endMinute: start.minute + task.duration,
        travelStartMinute: start.minute - (travel?.minutes || 0),
        travelStartLabel: timeText(start.minute - (travel?.minutes || 0)),
        hoursStatus: start.hoursStatus,
        travel,
        dayIndex,
      };
      cursors[dayIndex] = result.endMinute;
      if (task.category !== "accommodation") previousPlaces[dayIndex] = task.place;
      break;
    }

    if (result) scheduled.push(result);
    else unscheduled.push(task);
  }

  scheduled.sort((left, right) => (
    left.dayIndex - right.dayIndex || left.startMinute - right.startMinute
  ));
  return { scheduled, unscheduled };
}

function pickAccommodation(places, level) {
  const choices = places
    .filter((place) => place.category === "accommodation")
    .sort((left, right) => (
      estimatedPrice(left, "accommodation", 0, 1)
      - estimatedPrice(right, "accommodation", 0, 1)
    ));
  if (!choices.length) return null;
  const index = Math.round(level * (choices.length - 1));
  return choices[index];
}

export function buildItineraryOptions(trip, selectedPlaces, recommendations = {}) {
  const dates = tripDays(trip);
  const selected = selectedPlaces.map((place) => getPlaceData(place));
  const chosenPlaces = [...selected];

  for (const category of ["activities", "restaurants", "accommodation"]) {
    if (selected.some((place) => place.category === category)) continue;
    const candidates = (recommendations[category] || []).map((place) => ({
      ...getPlaceData({ ...place, category }),
      suggested: true,
    }));
    const limit = category === "accommodation"
      ? 3
      : Math.max(1, dates.length * (category === "restaurants" ? 2 : 2));
    chosenPlaces.push(...candidates.slice(0, limit));
  }

  const travelers = Math.max(1, Number(trip.travelers) || 1);
  const options = PLAN_OPTIONS.map((option) => {
    const accommodation = pickAccommodation(chosenPlaces, option.level);
    const tasks = buildTasks(chosenPlaces, accommodation, dates);
    const { scheduled, unscheduled } = scheduleTasks(tasks, dates, option.level, travelers);
    const events = scheduled.map((event) => {
      const price = estimatedPrice(event.place, event.category, option.level, travelers);
      const lodgingCost = event.category === "accommodation"
        ? estimatedPrice(event.place, "accommodation", option.level, travelers)
        : 0;
      const totalCost = event.travel?.cost
        ? event.travel.cost + (event.category === "accommodation" ? lodgingCost : price)
        : event.category === "accommodation" ? lodgingCost : price;
      return {
        ...event,
        price,
        totalCost,
        timeLabel: `${timeText(event.startMinute)} – ${timeText(event.endMinute)}`,
      };
    });
    const total = events.reduce((sum, event) => sum + event.totalCost, 0);
    const budget = Number(trip.budget);

    return {
      ...option,
      events,
      unscheduled,
      accommodation,
      total,
      budget: Number.isFinite(budget) && trip.budget !== null ? budget : null,
      days: dates.map((date) => ({
        date,
        events: events.filter((event) => event.date === date),
      })),
    };
  });

  return options;
}

export function formatDistance(kilometers) {
  return kilometers < 1
    ? `${Math.max(1, Math.round(kilometers * 1000))} m`
    : `${kilometers.toFixed(1)} km`;
}

export function formatCurrency(amount) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(amount);
}
