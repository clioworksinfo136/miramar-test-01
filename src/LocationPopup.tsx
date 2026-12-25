import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getUrl, remove, uploadData } from "aws-amplify/storage";
import type { Schema } from "../amplify/data/resource";

type Location = Schema["Location01"]["type"];

export type LocationOptionalUpdates = {
  time: string | null;
  diameter: number | null;
  width: number | null;
  station: string | null;
  username: string | null;
  description: string | null;
};

export type PhotoDraft = {
  id: string;
  path: string;
  comment: string;
  initialComment: string;
  url?: string;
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
  onLoadPhotos: (
    locationId: string
  ) => Promise<Array<{ id: string; path: string; comment: string }>>;
  onCreatePhoto: (
    locationId: string,
    path: string
  ) => Promise<{ id: string; path: string; comment: string } | null>;
  onUpdatePhotoComment: (photoId: string, comment: string) => Promise<void>;
  onDeletePhoto: (photoId: string) => Promise<void>;
  onClose: () => void;
};

export function LocationPopup({
  location,
  onSave,
  onDelete,
  onLoadPhotos,
  onCreatePhoto,
  onUpdatePhotoComment,
  onDeletePhoto,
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
  const [photoItems, setPhotoItems] = useState<PhotoDraft[]>([]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [loadingPhotos, setLoadingPhotos] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(null);
  const busy = saving || deleting || uploading;

  useEffect(() => {
    let active = true;
    onLoadPhotos(location.id)
      .then(async (rows) => {
        if (!active) return;
        const withUrls = await Promise.all(
          rows.map(async (row) => {
            let url: string | undefined;
            try {
              const res = await getUrl({
                path: row.path,
                options: { expiresIn: 3600 },
              });
              url = res.url.toString();
            } catch {
              url = undefined;
            }
            return {
              id: row.id,
              path: row.path,
              comment: row.comment,
              initialComment: row.comment,
              url,
            };
          })
        );
        if (active) {
          setPhotoItems(withUrls);
          setLoadingPhotos(false);
        }
      })
      .catch(() => {
        if (active) setLoadingPhotos(false);
      });
    return () => {
      active = false;
    };
  }, [location.id, onLoadPhotos]);

  async function handleFilesSelected(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;

    setStatus(null);
    setUploading(true);
    try {
      const added: PhotoDraft[] = [];
      for (const file of files) {
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        const key = `locations/${location.id}/${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}-${safeName}`;
        const uploaded = await uploadData({ path: key, data: file }).result;
        const created = await onCreatePhoto(location.id, uploaded.path);
        if (!created) continue;
        let url: string | undefined;
        try {
          const res = await getUrl({
            path: created.path,
            options: { expiresIn: 3600 },
          });
          url = res.url.toString();
        } catch {
          url = undefined;
        }
        added.push({
          id: created.id,
          path: created.path,
          comment: "",
          initialComment: "",
          url,
        });
      }
      if (added.length) {
        setPhotoItems((current) => [...current, ...added]);
      }
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Upload failed",
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleRemovePhoto(item: PhotoDraft) {
    setStatus(null);
    try {
      await remove({ path: item.path }).catch(() => undefined);
      await onDeletePhoto(item.id);
      setPhotoItems((current) => {
        const next = current.filter((p) => p.id !== item.id);
        setViewerIndex((idx) => {
          if (idx === null) return null;
          if (next.length === 0) return null;
          return Math.min(idx, next.length - 1);
        });
        return next;
      });
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Remove failed",
      });
    }
  }

  useEffect(() => {
    if (viewerIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setViewerIndex(null);
      } else if (event.key === "ArrowLeft" && photoItems.length > 1) {
        setViewerIndex((idx) =>
          idx === null ? null : (idx - 1 + photoItems.length) % photoItems.length
        );
      } else if (event.key === "ArrowRight" && photoItems.length > 1) {
        setViewerIndex((idx) =>
          idx === null ? null : (idx + 1) % photoItems.length
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewerIndex, photoItems.length]);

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

    setSaving(true);
    const result = await onSave(location.id, {
      time: normalizedTime,
      diameter: parsedDiameter,
      width: parsedWidth,
      station: station.trim() || null,
      username: username.trim() || null,
      description: description.trim() || null,
    });

    if (!result.ok) {
      setSaving(false);
      setStatus({ kind: "err", text: result.error ?? "Save failed" });
      return;
    }

    const dirtyPhotos = photoItems.filter(
      (item) => item.comment !== item.initialComment
    );
    try {
      await Promise.all(
        dirtyPhotos.map((item) =>
          onUpdatePhotoComment(item.id, item.comment.trim())
        )
      );
      setSaving(false);
      onClose();
    } catch (err) {
      setSaving(false);
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : "Comment save failed",
      });
    }
  }

  async function handleDelete() {
    setStatus(null);
    setDeleting(true);
    await Promise.all(
      photoItems.map((item) =>
        remove({ path: item.path }).catch(() => undefined)
      )
    );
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

        <div className="location-popup__photos">
          <div className="location-popup__photos-head">
            <span className="location-popup__label">Photos</span>
            <label
              className={`location-popup__upload-btn${
                uploading ? " is-uploading" : ""
              }`}
              title={uploading ? "Uploading…" : "Add photo"}
              aria-label={uploading ? "Uploading photo" : "Add photo"}
            >
              {/* A camera reads faster than "+ Add" in a row this narrow.
                  It pulses while an upload runs, because the label text it
                  replaces was the only sign that one was going. */}
              <svg
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                <circle cx="12" cy="13" r="4" />
              </svg>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={busy}
                onChange={handleFilesSelected}
                hidden
              />
            </label>
          </div>
          {loadingPhotos ? (
            <p className="location-popup__photos-empty">Loading photos…</p>
          ) : photoItems.length === 0 ? (
            <p className="location-popup__photos-empty">No photos yet.</p>
          ) : (
            <div className="location-popup__photo-list">
              {photoItems.map((item, index) => (
                <div key={item.id} className="location-popup__photo-card">
                  <div className="location-popup__photo-top">
                    {item.url ? (
                      <button
                        type="button"
                        className="location-popup__thumb-btn"
                        title="View photo"
                        onClick={() => setViewerIndex(index)}
                      >
                        <img
                          src={item.url}
                          alt="Point attachment"
                          className="location-popup__thumb"
                        />
                      </button>
                    ) : (
                      <span className="location-popup__thumb-fallback">
                        Photo
                      </span>
                    )}
                    <button
                      type="button"
                      className="location-popup__photo-del"
                      title="Remove photo"
                      disabled={busy}
                      onClick={() => handleRemovePhoto(item)}
                    >
                      ×
                    </button>
                  </div>
                  <textarea
                    className="location-popup__textarea"
                    placeholder="Add comment for this photo…"
                    value={item.comment}
                    onChange={(e) =>
                      setPhotoItems((current) =>
                        current.map((p) =>
                          p.id === item.id
                            ? { ...p, comment: e.target.value }
                            : p
                        )
                      )
                    }
                  />
                </div>
              ))}
            </div>
          )}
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

      {viewerIndex !== null &&
        photoItems[viewerIndex] &&
        createPortal(
          <div
            className="photo-lightbox"
            onClick={() => setViewerIndex(null)}
            role="dialog"
            aria-modal="true"
            aria-label="Photo viewer"
          >
            <div
              className="photo-lightbox__dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="photo-lightbox__bar">
                <span className="photo-lightbox__count">
                  {viewerIndex + 1} / {photoItems.length}
                </span>
                <div className="photo-lightbox__bar-actions">
                  <button
                    type="button"
                    className="photo-lightbox__del"
                    disabled={busy}
                    onClick={() => handleRemovePhoto(photoItems[viewerIndex])}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="photo-lightbox__close"
                    onClick={() => setViewerIndex(null)}
                    aria-label="Close photo viewer"
                  >
                    ×
                  </button>
                </div>
              </div>

              <div className="photo-lightbox__stage">
                {photoItems.length > 1 && (
                  <button
                    type="button"
                    className="photo-lightbox__nav photo-lightbox__nav--prev"
                    aria-label="Previous photo"
                    onClick={() =>
                      setViewerIndex(
                        (viewerIndex - 1 + photoItems.length) %
                          photoItems.length
                      )
                    }
                  >
                    ‹
                  </button>
                )}
                {photoItems[viewerIndex].url ? (
                  <img
                    src={photoItems[viewerIndex].url}
                    alt="Full-size point attachment"
                    className="photo-lightbox__img"
                  />
                ) : (
                  <span className="photo-lightbox__missing">
                    Image unavailable
                  </span>
                )}
                {photoItems.length > 1 && (
                  <button
                    type="button"
                    className="photo-lightbox__nav photo-lightbox__nav--next"
                    aria-label="Next photo"
                    onClick={() =>
                      setViewerIndex((viewerIndex + 1) % photoItems.length)
                    }
                  >
                    ›
                  </button>
                )}
              </div>

              {photoItems[viewerIndex].comment.trim() && (
                <p className="photo-lightbox__comment">
                  {photoItems[viewerIndex].comment}
                </p>
              )}
            </div>
          </div>,
          document.body
        )}
    </form>
  );
}
