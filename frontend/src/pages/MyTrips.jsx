import { useEffect, useState } from "react";
import "../trips.css";
import WeatherSummary from "../components/WeatherSummary";
import DestinationAutocomplete from "../components/DestinationAutocomplete";
import TripPreferenceFields from "../components/TripPreferenceFields";

const FALLBACK = "/images/aerolink-home-image.jpeg";
const emptyForm = { destination: "", start_date: "", end_date: "", budget: "", travelers: 1, use_saved_preferences: true };
const formatDate = (value) => value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Something went wrong.");
  return result;
}

function TripIcon({ name, size = 21 }) {
  const paths = {
    heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" />,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 18h2" /></>,
    plane: <><path d="M21 3 9 15" /><path d="m21 3-7 18-4-8-8-4 19-6Z" /></>,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
    airport: <><circle cx="12" cy="12" r="8" /><path d="M12 2v20M2 12h20" /><circle cx="12" cy="12" r="2" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export default function MyTrips({ onNavigate, selectedTripId = null }) {
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [destinationLocation, setDestinationLocation] = useState(null);
  const [savedPreferences, setSavedPreferences] = useState({});
  const [customPreferences, setCustomPreferences] = useState({});

  //Trip sharing
  const [joining, setJoining] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinSaving, setJoinSaving] = useState(false);
  const [shareCode, setShareCode] = useState("");
  const [copied, setCopied] = useState(false);
  // In-app confirmation dialog: { eyebrow, title, message, confirmLabel, onConfirm }
  const [confirming, setConfirming] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  // Edit Trip dialog: the form values while open, or null when closed
  const [editForm, setEditForm] = useState(null);
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    Promise.all([api("/api/trips"), api("/api/preferences")])
      .then(([tripData, prefData]) => {
        if (!mounted) return;
        setTrips(tripData.trips || []);
        const prefs = Object.fromEntries(Object.entries(prefData.preferences || {}).filter(([, value]) => Array.isArray(value)));
        setSavedPreferences(prefs);
        setCustomPreferences(prefs);
      })
      .catch((err) => { if (mounted) setError(err.message); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const selectedTrip = selectedTripId ? trips.find((trip) => trip.id === Number(selectedTripId)) : null;

  //Hide the last trip's share code when a different trip is opened
  useEffect(() => {
    setShareCode("");
    setCopied(false);
  }, [selectedTripId]);

  // Escape closes the confirmation dialog
  useEffect(() => {
    if (!confirming) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape" && !confirmBusy) setConfirming(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [confirming, confirmBusy]);
  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));

  async function createTrip(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const payload = {
        ...form,
        travelers: Number(form.travelers),
        budget: form.budget === "" ? null : Number(form.budget),
        preferences: customPreferences,
        destination_location: destinationLocation,
      };
      const result = await api("/api/trips", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      setTrips((old) => [result.trip, ...old]);
      setCreating(false);
      setForm(emptyForm);
      setDestinationLocation(null);
      onNavigate(`/trips/${result.trip.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function photoCredit(trip) {
    const credit = trip.image_credit;
    if (!trip.image_url || !credit?.photographer_url || !credit?.unsplash_url) return null;
    return <span className="trips-photo-credit" onClick={(event) => event.stopPropagation()}>
      Photo by <a href={credit.photographer_url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>{credit.photographer}</a> on <a href={credit.unsplash_url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>Unsplash</a>
    </span>;
  }

  async function shareTrip(trip) {
    setError("");
    try {
      const result = await api(`/api/trips/${trip.id}/share`, { method: "POST" });
      setShareCode(result.code);
      setCopied(false);
    } catch (err) {
      setError(err.message);
    }
  }

  async function copyShareCode() {
    try {
      await navigator.clipboard.writeText(shareCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function joinTrip(event) {
    event.preventDefault();
    setError("");
    setJoinSaving(true);
    try {
      const result = await api("/api/trips/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: joinCode }) });
      setTrips((old) => [result.trip, ...old]);
      setJoining(false);
      setJoinCode("");
      onNavigate(`/trips/${result.trip.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setJoinSaving(false);
    }
  }

  async function runConfirm() {
    setConfirmBusy(true);
    try {
      await confirming.onConfirm();
    } finally {
      setConfirmBusy(false);
      setConfirming(null);
    }
  }

  // Put an updated trip from the server back into the list
  function replaceTrip(updated) {
    setTrips((old) => old.map((item) => (item.id === updated.id ? updated : item)));
  }

  function openEditTrip(trip) {
    setEditForm({ start_date: trip.start_date, end_date: trip.end_date, travelers: trip.travelers, budget: trip.budget == null ? "" : String(trip.budget) });
    setEditError("");
  }

  async function saveTripEdit(event, trip) {
    event.preventDefault();
    setEditError("");
    setEditSaving(true);
    try {
      const body = { ...editForm, travelers: Number(editForm.travelers), budget: editForm.budget === "" ? null : editForm.budget };
      const result = await api(`/api/trips/${trip.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      replaceTrip(result.trip);
      setEditForm(null);
    } catch (err) {
      setEditError(err.message);
    } finally {
      setEditSaving(false);
    }
  }

  // Escape closes the Edit Trip dialog
  useEffect(() => {
    if (!editForm) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape" && !editSaving) setEditForm(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editForm, editSaving]);

  function leaveTrip(trip) {
    setConfirming({
      eyebrow: "LEAVE TRIP",
      title: `Leave ${trip.destination}?`,
      message: `This trip will be removed from your trips. You will need a new code from ${trip.owner_name || "the owner"} to rejoin.`,
      confirmLabel: "Leave Trip",
      onConfirm: async () => {
        try {
          await api(`/api/trips/${trip.id}/leave`, { method: "POST" });
          setTrips((old) => old.filter((item) => item.id !== trip.id));
          onNavigate("/trips");
        } catch (err) {
          setError(err.message);
        }
      },
    });
  }

  function deleteTrip(trip) {
    const sharedNote = trip.shared_with?.length ? " It will also be removed for everyone you shared it with." : "";
    setConfirming({
      eyebrow: "DELETE TRIP",
      title: `Delete ${trip.destination}?`,
      message: `This permanently deletes the trip.${sharedNote} This cannot be undone.`,
      confirmLabel: "Delete Trip",
      onConfirm: async () => {
        try {
          await api(`/api/trips/${trip.id}`, { method: "DELETE" });
          setTrips((old) => old.filter((item) => item.id !== trip.id));
          onNavigate("/trips");
        } catch (err) {
          setError(err.message);
        }
      },
    });
  }

  function removeMember(trip, member) {
    setConfirming({
      eyebrow: "STOP SHARING",
      title: `Remove ${member.name}?`,
      message: `${member.name} will no longer see this trip. Your current share code will stop working, so share again to get a new code for anyone else you want to invite.`,
      confirmLabel: "Remove",
      onConfirm: async () => {
        try {
          const result = await api(`/api/trips/${trip.id}/members/${member.id}`, { method: "DELETE" });
          replaceTrip(result.trip);
          setShareCode("");
        } catch (err) {
          setError(err.message);
        }
      },
    });
  }

  function stopSharing(trip) {
    setConfirming({
      eyebrow: "STOP SHARING",
      title: "Stop sharing this trip?",
      message: "Everyone you shared it with will lose access, and the share code will stop working. The trip stays in your trips.",
      confirmLabel: "Stop Sharing",
      onConfirm: async () => {
        try {
          const result = await api(`/api/trips/${trip.id}/share`, { method: "DELETE" });
          replaceTrip(result.trip);
          setShareCode("");
        } catch (err) {
          setError(err.message);
        }
      },
    });
  }

  const tools = [
    { name: "Recommendations", icon: "heart", description: "Hotels, restaurants and activities", path: "recommendations" },
    { name: "Itineraries", icon: "calendar", description: "Plan each day of your trip", path: "itineraries" },
    { name: "Flight Plan", icon: "plane", description: "Your flights, status, and updates", path: "flight-plan" },
    { name: "Weather", icon: "sun", description: "Forecasts for your destination", path: "weather" },
    { name: "Airport Data", icon: "airport", description: "Nearby airport information", path: "airports" },
  ];

  return (
    <section className="trips-page">
      <header className="trips-hero">
        <div>
          {selectedTrip && (
            <button type="button" className="trips-back-link" onClick={() => onNavigate("/trips")}>
              ← All Trips
            </button>
          )}
          <span className="trips-eyebrow">✈ YOUR TRAVEL PLANS</span>
          <h1>{selectedTrip ? `Plan Your ${selectedTrip.destination.split(",")[0].trim()} Trip` : "My Trips"}</h1>
          <p>{selectedTrip ? "Everything you need to plan your trip, all in one place." : "Your adventures, all in one place."}</p>
        </div>
        {!selectedTrip && (
          <div className="trips-hero-actions">
            <button type="button" className="trips-secondary" onClick={() => { setJoining((value) => !value); setCreating(false); }}>{joining ? "Cancel" : "Add Shared Trip"}</button>
            <button type="button" className="trips-primary" onClick={() => { setCreating((value) => !value); setJoining(false); }}>{creating ? "Cancel" : "+ Create New Trip"}</button>
          </div>
        )}
      </header>
      {error && <p className="trips-error" role="alert">{error}</p>}
      {loading ? <p className="trips-loading">Loading your trips...</p> : selectedTripId && !selectedTrip ? <div className="trips-empty">Trip not found. <button type="button" onClick={() => onNavigate("/trips")}>Back to My Trips</button></div> : selectedTrip ? (
        <>
          <div className="trips-detail-card">
            <div className="trips-photo-wrap">
              <img src={selectedTrip.image_url || FALLBACK} alt={`View of ${selectedTrip.destination}`} onError={(event) => { if (!event.currentTarget.src.endsWith(FALLBACK)) event.currentTarget.src = FALLBACK; }} />
              {photoCredit(selectedTrip)}
            </div>
            <div className="trips-detail-info">
              <h2>{selectedTrip.destination}</h2>
              <p className="trips-detail-dates">{formatDate(selectedTrip.start_date)} – {formatDate(selectedTrip.end_date)}</p>
              <p className="trips-detail-meta">
                {selectedTrip.travelers} {selectedTrip.travelers === 1 ? "traveler" : "travelers"} · {selectedTrip.budget == null ? "No budget set" : `$${selectedTrip.budget.toLocaleString()} budget`}
              </p>
              {!selectedTrip.is_owner && <p className="trips-shared-note">Shared with you by {selectedTrip.owner_name}</p>}
            </div>
            <div className="trips-detail-actions">
              <button type="button" className="trips-share" onClick={() => openEditTrip(selectedTrip)}>Edit Trip</button>
              {selectedTrip.is_owner
                ? <>
                    <button type="button" className="trips-share" onClick={() => shareTrip(selectedTrip)}>Share Trip</button>
                    <button type="button" className="trips-delete trips-detail-delete" onClick={() => deleteTrip(selectedTrip)}>Delete Trip</button>
                  </>
                : <button type="button" className="trips-delete trips-detail-delete" onClick={() => leaveTrip(selectedTrip)}>Leave Trip</button>}
            </div>
          </div>
          {selectedTrip.is_owner && (shareCode || selectedTrip.members?.length > 0) && (
            <div className="trips-share-panel">
              {shareCode && (
                <div className="trips-share-code-row" role="status">
                  <div>
                    <strong>Share code</strong>
                    <p>Send this code to someone with an AeroLink account. They can enter it under <em>Add Shared Trip</em> on My Trips to see and edit this trip with you.</p>
                  </div>
                  <code className="trips-share-code">{shareCode}</code>
                  <button type="button" className="trips-secondary" onClick={copyShareCode}>{copied ? "Copied ✓" : "Copy"}</button>
                </div>
              )}
              {selectedTrip.members?.length > 0 && (
                <div className="trips-members">
                  <strong>Shared with</strong>
                  <ul>
                    {selectedTrip.members.map((member) => (
                      <li key={member.id}>
                        <span className="trips-member-avatar" aria-hidden="true">{member.name?.charAt(0)?.toUpperCase() || "?"}</span>
                        <span className="trips-member-name">{member.name}</span>
                        <button type="button" className="trips-member-remove" onClick={() => removeMember(selectedTrip, member)}>Remove</button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="trips-share-footer">
                <button type="button" className="trips-stop-sharing" onClick={() => stopSharing(selectedTrip)}>Stop Sharing</button>
              </div>
            </div>
          )}
          <WeatherSummary tripId={selectedTrip.id} trip={selectedTrip} onNavigate={onNavigate} />
          <h2 className="trips-section-heading">Your Trip Tools</h2>
          <div className="trips-tools">
            {tools.map((tool) => (
              <button type="button" className="trips-tool" key={tool.path} onClick={() => onNavigate(`/trips/${selectedTrip.id}/${tool.path}`)}>
                <span className="trips-tool-icon"><TripIcon name={tool.icon} /></span>
                <span className="trips-tool-content"><strong>{tool.name}</strong><small>{tool.description}</small></span>
                <span className="trips-arrow">→</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          {joining && <form className="trips-create trips-join" onSubmit={joinTrip}>
            <h2>Add a Shared Trip</h2>
            <p>Enter the code the trip owner sent you. The trip will appear in My Trips and stay in sync with theirs.</p>
            <div className="trips-join-row">
              <label>Trip code<input required autoFocus maxLength={9} placeholder="e.g. K7Q2-M9XD" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} /></label>
              <button className="trips-primary" type="submit" disabled={joinSaving}>{joinSaving ? "Adding..." : "Add Trip →"}</button>
            </div>
          </form>}
          {creating && <form className="trips-create" onSubmit={createTrip}>
            <h2>Plan a New Trip</h2>
            <div className="trips-form-grid">
              <DestinationAutocomplete value={form.destination} onChange={(text, location) => { update("destination", text); setDestinationLocation(location); }} />
              <label>Start Date<input required type="date" value={form.start_date} onChange={(e) => update("start_date", e.target.value)} /></label>
              <label>End Date<input required type="date" min={form.start_date || undefined} value={form.end_date} onChange={(e) => update("end_date", e.target.value)} /></label>
              <label>Budget (USD)<input type="number" min="0" step="0.01" placeholder="Optional" value={form.budget} onChange={(e) => update("budget", e.target.value)} /></label>
              <label>Travelers<input required type="number" min="1" max="100" value={form.travelers} onChange={(e) => update("travelers", e.target.value)} /></label>
            </div>
            <fieldset className="trips-preference-choice"><legend>Travel Preferences</legend><label><input type="radio" name="pref-mode" checked={form.use_saved_preferences} onChange={() => update("use_saved_preferences", true)} /> Use my saved preferences</label><label><input type="radio" name="pref-mode" checked={!form.use_saved_preferences} onChange={() => update("use_saved_preferences", false)} /> Customize for this trip</label></fieldset>
            {!form.use_saved_preferences && (
              <TripPreferenceFields preferences={customPreferences} onChange={setCustomPreferences} />
            )}
            <button className="trips-primary" type="submit" disabled={saving}>{saving ? "Creating..." : "Create Trip →"}</button>
          </form>}
          {trips.length ? <div className="trips-grid">{trips.map((trip) => <div className="trips-card" key={trip.id} role="button" tabIndex={0} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onNavigate(`/trips/${trip.id}`); } }} onClick={() => onNavigate(`/trips/${trip.id}`)}><div className="trips-photo-wrap"><img src={trip.image_url || FALLBACK} alt={`View of ${trip.destination}`} onError={(e) => { if (!e.currentTarget.src.endsWith(FALLBACK)) e.currentTarget.src = FALLBACK; }} />{photoCredit(trip)}</div><div className="trips-card-body">{!trip.is_owner && <em className="trips-shared-tag">Shared by {trip.owner_name}</em>}<h2>{trip.destination}</h2><p>{formatDate(trip.start_date)} – {formatDate(trip.end_date)}</p><p>{trip.travelers} {trip.travelers === 1 ? "traveler" : "travelers"} · {trip.budget == null ? "Budget not set" : `$${trip.budget.toLocaleString()} budget`}</p><span>Open Trip →</span></div></div>)}</div> : !creating && !joining && <div className="trips-empty"><span>✈</span><h2>Your next adventure starts here</h2><p>Create your first trip to organize plans, recommendations, and travel updates.</p><button type="button" className="trips-primary" onClick={() => setCreating(true)}>+ Create Your First Trip</button></div>}
        </>
      )}
      {editForm && selectedTrip && (
        <div className="trips-editor-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !editSaving) setEditForm(null); }}>
          <section className="trips-editor-dialog trips-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="trips-edit-title">
            <div className="trips-editor-header">
              <div><span className="trips-editor-eyebrow">EDIT TRIP</span><h2 id="trips-edit-title">{selectedTrip.destination}</h2></div>
              <button type="button" className="trips-editor-close" onClick={() => setEditForm(null)} disabled={editSaving} aria-label="Close dialog">×</button>
            </div>
            <form onSubmit={(event) => saveTripEdit(event, selectedTrip)}>
              <div className="trips-form-grid trips-edit-grid">
                <label>Start date<input required type="date" value={editForm.start_date} onChange={(e) => setEditForm({ ...editForm, start_date: e.target.value })} /></label>
                <label>End date<input required type="date" min={editForm.start_date} value={editForm.end_date} onChange={(e) => setEditForm({ ...editForm, end_date: e.target.value })} /></label>
                <label>Travelers<input required type="number" min="1" max="100" step="1" value={editForm.travelers} onChange={(e) => setEditForm({ ...editForm, travelers: e.target.value })} /></label>
                <label><span>Budget (USD) <small>optional</small></span><input type="number" min="0" step="any" placeholder="No budget" value={editForm.budget} onChange={(e) => setEditForm({ ...editForm, budget: e.target.value })} /></label>
              </div>
              <p className="trips-edit-note">{selectedTrip.is_owner ? "Changes show up for everyone you've shared this trip with." : `Changes show up for ${selectedTrip.owner_name || "the owner"} and everyone else on this trip.`}</p>
              {editError && <p className="trips-edit-error" role="alert">{editError}</p>}
              <div className="trips-editor-footer trips-confirm-footer">
                <button type="button" className="trips-secondary" onClick={() => setEditForm(null)} disabled={editSaving}>Cancel</button>
                <button type="submit" className="trips-primary" disabled={editSaving}>{editSaving ? "Saving..." : "Save Changes"}</button>
              </div>
            </form>
          </section>
        </div>
      )}
      {confirming && (
        <div className="trips-editor-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !confirmBusy) setConfirming(null); }}>
          <section className="trips-editor-dialog trips-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="trips-confirm-title" aria-describedby="trips-confirm-message">
            <div className="trips-editor-header">
              <div><span className="trips-editor-eyebrow">{confirming.eyebrow}</span><h2 id="trips-confirm-title">{confirming.title}</h2></div>
              <button type="button" className="trips-editor-close" onClick={() => setConfirming(null)} disabled={confirmBusy} aria-label="Close dialog">×</button>
            </div>
            <p id="trips-confirm-message" className="trips-confirm-message">{confirming.message}</p>
            <div className="trips-editor-footer trips-confirm-footer">
              <button type="button" className="trips-secondary" autoFocus onClick={() => setConfirming(null)} disabled={confirmBusy}>Cancel</button>
              <button type="button" className="trips-danger" onClick={runConfirm} disabled={confirmBusy}>{confirmBusy ? "Working..." : confirming.confirmLabel}</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
