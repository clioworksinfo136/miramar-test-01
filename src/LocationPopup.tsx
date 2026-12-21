import { useState } from "react";
import type { Schema } from "../amplify/data/resource";

type Location = Schema["Location01"]["type"];

export type LocationOptionalUpdates = {
  time: string | null;
  diameter: number | null;
  width: number | null;
  station: string | null;
  username: string | null;
  description: string | null;
  photos: string[] | null;
};

type LocationPopupProps = {
  location: Location;
  onSave: (
    id: string,
    updates: LocationOptionalUpdates
  ) => Promise<{ ok: boolean; error?: string }>;
  onDelete: (
    id: string,
    track: number
  ) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
};

export function LocationPopup({
  location,
  onSave,
  onDelete,
  onClose,
}: LocationPopupProps) {
  const [time, setTime] = useState(location.time ?? "");
  const [diameter, setDiameter] = useState(
    location.diameter != null ? String(location.diameter) : ""
  );
  const [width, setWidth] = useState(
    location.width != null ? String(location.width) : ""
  );
  const [station, setStation] = useState(location.station ?? "");
  const [username, setUsername] = useState(location.username ?? "");
  const [description, setDescription] = useState(location.description ?? "");
  const [photos, setPhotos] = useState(
    (location.photos ?? []).filter((p): p is string => Boolean(p)).join(", ")
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(null);
  const busy = saving || deleting;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);

    const trimmedTime = time.trim();
    let normalizedTime: string | null = null;
    if (trimmedTime) {
      normalizedTime =
        trimmedTime.length === 5 ? `${trimmedTime}:00` : trimmedTime;
      if (!/^\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(normalizedTime)) {
        setStatus({ kind: "err", text: "Time: HH:MM or HH:MM:SS" });
        return;
      }
    }

    const trimmedDiameter = diameter.trim();
    let parsedDiameter: number | null = null;
    if (trimmedDiameter) {
      parsedDiameter = Number(trimmedDiameter);
      if (!Number.isFinite(parsedDiameter)) {
        setStatus({ kind: "err", text: "Diameter must be a number" });
        return;
      }
    }

    const trimmedWidth = width.trim();
    let parsedWidth: number | null = null;
    if (trimmedWidth) {
      parsedWidth = Number(trimmedWidth);
      if (!Number.isFinite(parsedWidth)) {
        setStatus({ kind: "err", text: "Width must be a number" });
        return;
      }
    }

    const parsedPhotos = photos
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);

    setSaving(true);
    const result = await onSave(location.id, {
      time: normalizedTime,
      diameter: parsedDiameter,
      width: parsedWidth,
      station: station.trim() || null,
      username: username.trim() || null,
      description: description.trim() || null,
      photos: parsedPhotos.length ? parsedPhotos : null,
    });
    setSaving(false);

    if (result.ok) {
      onClose();
    } else {
      setStatus({ kind: "err", text: result.error ?? "Save failed" });
    }
  }

  async function handleDelete() {
    setStatus(null);
    setDeleting(true);
    const result = await onDelete(location.id, location.track);
    setDeleting(false);

    if (result.ok) {
      onClose();
    } else {
      setStatus({ kind: "err", text: result.error ?? "Delete failed" });
    }
  }

  return (
    <form className="location-popup" onSubmit={handleSubmit}>
      <div className="location-popup__scroll">
        <div className="location-popup__row">
          <span className="location-popup__label">Date</span>
          <span className="location-popup__value">{location.date}</span>
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-time">
            Time
          </label>
          <input
            id="lp-time"
            type="text"
            className="location-popup__input"
            value={time}
            placeholder="HH:MM:SS"
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Track</span>
          <span className="location-popup__value">{location.track}</span>
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Category</span>
          <span className="location-popup__value">{location.category}</span>
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Type</span>
          <span className="location-popup__value">{location.type}</span>
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Length</span>
          <span className="location-popup__value">{location.length} ft</span>
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-diameter">
            Diameter
          </label>
          <input
            id="lp-diameter"
            type="text"
            className="location-popup__input"
            value={diameter}
            onChange={(e) => setDiameter(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-width">
            Width
          </label>
          <input
            id="lp-width"
            type="text"
            className="location-popup__input"
            value={width}
            onChange={(e) => setWidth(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-station">
            Station
          </label>
          <input
            id="lp-station"
            type="text"
            className="location-popup__input"
            value={station}
            onChange={(e) => setStation(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-username">
            Username
          </label>
          <input
            id="lp-username"
            type="text"
            className="location-popup__input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-description">
            Description
          </label>
          <textarea
            id="lp-description"
            className="location-popup__textarea"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <label className="location-popup__label" htmlFor="lp-photos">
            Photos
          </label>
          <textarea
            id="lp-photos"
            className="location-popup__textarea"
            value={photos}
            placeholder="Comma-separated"
            onChange={(e) => setPhotos(e.target.value)}
          />
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Latitude</span>
          <span className="location-popup__value">
            {location.lat.toFixed(6)}
          </span>
        </div>
        <div className="location-popup__row">
          <span className="location-popup__label">Longitude</span>
          <span className="location-popup__value">
            {location.lng.toFixed(6)}
          </span>
        </div>
      </div>

      <div className="location-popup__footer">
        <span
          className={
            status
              ? `location-popup__status location-popup__status--${status.kind}`
              : "location-popup__status"
          }
        >
          {status?.text ?? ""}
        </span>
        <div className="location-popup__actions">
          <button
            type="button"
            className="location-popup__delete"
            disabled={busy}
            onClick={handleDelete}
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
          <button
            type="submit"
            className="location-popup__save"
            disabled={busy}
          >
            {saving ? "Saving…" : "OK"}
          </button>
        </div>
      </div>
    </form>
  );
}
