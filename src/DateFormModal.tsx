import { useEffect, useMemo, useRef, useState } from "react";
import { getUrl } from "aws-amplify/storage";

export type DateRecordInput = {
  date: string;
  contractor: string | null;
  representative: string | null;
  title: string | null;
  project_number: string | null;
  contract_number: string | null;
  temperature: number | null;
  clear: boolean;
  cloudy: boolean;
  partly_cloudy: boolean;
  windy: boolean;
  rain: boolean;
  no_rain: boolean;
  shift: Shift;
  remark: string | null;
  equipment: string | null;
  contractorName: string | null;
  contractorTitle: string | null;
  generalobservations: string | null;
};

/**
 * What the form did to the day's photos. Uploading needs the record's id,
 * which a new day does not have until it is created, so the page does the
 * uploading after saving the record.
 */
export type DatePhotoChanges = {
  /** Paths already saved that the user kept. */
  kept: string[];
  /** Files picked in this form, not uploaded yet. */
  added: File[];
};

/** The weather boxes, in the order they read on the daily report. */
export const WEATHER_FLAGS = [
  ["clear", "Clear"],
  ["partly_cloudy", "Partly Cloudy"],
  ["cloudy", "Cloudy"],
  ["windy", "Windy"],
  ["rain", "Rain"],
  ["no_rain", "No Rain"],
] as const;

/**
 * The shift is one value, not two boxes that could both be ticked or both
 * left blank. The form always sets one, and Day is the default, so a blank
 * shift only comes from a record saved before the field existed.
 */
export type Shift = "Day" | "Night";
export const SHIFTS: ReadonlyArray<Shift> = ["Day", "Night"];

/** Who signs the day off, for the Contractor Title field. */
export const CONTRACTOR_TITLES = [
  "Superintendent",
  "Foreman",
  "Supervisor",
] as const;

type FlagKey = (typeof WEATHER_FLAGS)[number][0];

type DateFormModalProps = {
  date: string;
  /** The modal's own heading, not the record's title field. */
  heading?: string;
  initialValues?: Partial<DateRecordInput>;
  /** Storage paths of photos already saved for the day. */
  initialPhotos?: ReadonlyArray<string>;
  onSubmit: (
    values: DateRecordInput,
    photos: DatePhotoChanges
  ) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
};

export function DateFormModal({
  date,
  heading,
  initialValues,
  initialPhotos,
  onSubmit,
  onCancel,
}: DateFormModalProps) {
  const [keptPhotos, setKeptPhotos] = useState<string[]>(() => [
    ...(initialPhotos ?? []),
  ]);
  const [addedPhotos, setAddedPhotos] = useState<File[]>([]);
  const [savedUrls, setSavedUrls] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);

  // Saved photos are private to the bucket, so each needs a signed URL.
  // Keyed on the paths, not the array, so a re-render does not refetch.
  const savedKey = (initialPhotos ?? []).join("\n");
  useEffect(() => {
    let cancelled = false;
    for (const path of savedKey ? savedKey.split("\n") : []) {
      getUrl({ path })
        .then(({ url }) => {
          if (!cancelled) {
            setSavedUrls((current) => ({ ...current, [path]: url.toString() }));
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [savedKey]);

  // Previews of picked files, released when the picks change or the form
  // closes so the browser does not hold on to them.
  const addedUrls = useMemo(
    () => addedPhotos.map((file) => URL.createObjectURL(file)),
    [addedPhotos]
  );
  useEffect(
    () => () => addedUrls.forEach((url) => URL.revokeObjectURL(url)),
    [addedUrls]
  );

  function handlePickPhotos(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []).filter((file) =>
      file.type.startsWith("image/")
    );
    if (picked.length > 0) {
      setAddedPhotos((current) => [...current, ...picked]);
    }
    // Cleared so picking the same file again still fires a change.
    event.target.value = "";
  }

  const photoCount = keptPhotos.length + addedPhotos.length;

  const [contractor, setContractor] = useState(initialValues?.contractor ?? "");
  const [representative, setRepresentative] = useState(
    initialValues?.representative ?? ""
  );
  const [title, setTitle] = useState(initialValues?.title ?? "");
  const [projectNumber, setProjectNumber] = useState(
    initialValues?.project_number ?? ""
  );
  const [contractNumber, setContractNumber] = useState(
    initialValues?.contract_number ?? ""
  );
  const [temperature, setTemperature] = useState(
    initialValues?.temperature != null ? String(initialValues.temperature) : ""
  );
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>(() => {
    const seed = {} as Record<FlagKey, boolean>;
    for (const [key] of WEATHER_FLAGS) {
      seed[key] = initialValues?.[key] ?? false;
    }
    return seed;
  });
  const [shift, setShift] = useState<Shift>(initialValues?.shift ?? "Day");
  const [remark, setRemark] = useState(initialValues?.remark ?? "");
  const [equipment, setEquipment] = useState(initialValues?.equipment ?? "");
  const [contractorName, setContractorName] = useState(
    initialValues?.contractorName ?? ""
  );
  const [contractorTitle, setContractorTitle] = useState(
    initialValues?.contractorTitle ?? ""
  );
  const [generalObservations, setGeneralObservations] = useState(
    initialValues?.generalobservations ?? ""
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setFlag = (key: FlagKey, value: boolean) =>
    setFlags((current) => ({ ...current, [key]: value }));

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedTemperature = temperature.trim();
    let parsedTemperature: number | null = null;
    if (trimmedTemperature) {
      parsedTemperature = Number(trimmedTemperature);
      if (!Number.isInteger(parsedTemperature)) {
        setError("Temperature must be a whole number.");
        return;
      }
    }

    setSubmitting(true);
    const result = await onSubmit({
      date,
      contractor: contractor.trim() || null,
      representative: representative.trim() || null,
      title: title.trim() || null,
      project_number: projectNumber.trim() || null,
      contract_number: contractNumber.trim() || null,
      temperature: parsedTemperature,
      clear: flags.clear,
      cloudy: flags.cloudy,
      partly_cloudy: flags.partly_cloudy,
      windy: flags.windy,
      rain: flags.rain,
      no_rain: flags.no_rain,
      shift,
      remark: remark.trim() || null,
      equipment: equipment.trim() || null,
      contractorName: contractorName.trim() || null,
      contractorTitle: contractorTitle.trim() || null,
      generalobservations: generalObservations.trim() || null,
    }, { kept: keptPhotos, added: addedPhotos });
    setSubmitting(false);

    if (!result.ok) {
      setError(result.error ?? "Failed to save Date record.");
    }
  }

  return (
    <div
      className="date-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Daily Date Details"
    >
      <form className="date-modal" onSubmit={handleSubmit}>
        <h2 className="date-modal__title">
          {heading ?? `New Date Entry (${date})`}
        </h2>
        <div className="date-modal__grid">
          <label className="date-modal__field">
            Date
            <input type="date" value={date} readOnly />
          </label>
          <label className="date-modal__field">
            Temperature
            <input
              type="number"
              step="1"
              value={temperature}
              onChange={(e) => setTemperature(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Contractor
            <input
              type="text"
              value={contractor}
              onChange={(e) => setContractor(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Representative
            <input
              type="text"
              value={representative}
              onChange={(e) => setRepresentative(e.target.value)}
            />
          </label>
          <label className="date-modal__field date-modal__field--full">
            Title
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Project Number
            <input
              type="text"
              value={projectNumber}
              onChange={(e) => setProjectNumber(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Contract Number
            <input
              type="text"
              value={contractNumber}
              onChange={(e) => setContractNumber(e.target.value)}
            />
          </label>
          <fieldset className="date-modal__field date-modal__field--full date-modal__flags">
            <legend>Weather</legend>
            {WEATHER_FLAGS.map(([key, label]) => (
              <label key={key} className="date-modal__check">
                <input
                  type="checkbox"
                  checked={flags[key]}
                  onChange={(e) => setFlag(key, e.target.checked)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <fieldset className="date-modal__field date-modal__field--full date-modal__flags">
            <legend>Shift</legend>
            {SHIFTS.map((value) => (
              <label key={value} className="date-modal__check">
                <input
                  type="radio"
                  name="shift"
                  checked={shift === value}
                  onChange={() => setShift(value)}
                />
                {value}
              </label>
            ))}
          </fieldset>
          <label className="date-modal__field date-modal__field--full">
            Equipment
            <input
              type="text"
              value={equipment}
              onChange={(e) => setEquipment(e.target.value)}
            />
          </label>
          <label className="date-modal__field date-modal__field--full">
            Remark
            <textarea
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Contractor Name
            <input
              type="text"
              value={contractorName}
              onChange={(e) => setContractorName(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Contractor Title
            <select
              value={contractorTitle}
              onChange={(e) => setContractorTitle(e.target.value)}
            >
              <option value="">Select…</option>
              {CONTRACTOR_TITLES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {/*
                A day recorded before this list existed may hold something
                not on it. Offer it too, so opening the form does not
                quietly replace what was entered.
              */}
              {contractorTitle !== "" &&
                !CONTRACTOR_TITLES.includes(
                  contractorTitle as (typeof CONTRACTOR_TITLES)[number]
                ) && (
                  <option value={contractorTitle}>
                    {contractorTitle} (not on the list)
                  </option>
                )}
            </select>
          </label>
          <label className="date-modal__field date-modal__field--full">
            General Observations
            <textarea
              value={generalObservations}
              onChange={(e) => setGeneralObservations(e.target.value)}
            />
          </label>
          <div className="date-modal__field date-modal__field--full">
            <span>Photos</span>
            <div className="date-photos">
              <button
                type="button"
                className="date-photos__camera"
                aria-label="Add photos"
                title="Add photos"
                onClick={() => fileInput.current?.click()}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="22"
                  height="22"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.8l1.4-2h6.6l1.4 2h1.8A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />
                  <circle cx="12" cy="12.5" r="3.6" />
                </svg>
              </button>
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={handlePickPhotos}
              />
              {keptPhotos.map((path) => (
                <figure key={path} className="date-photos__thumb">
                  {savedUrls[path] ? (
                    <a href={savedUrls[path]} target="_blank" rel="noreferrer">
                      <img src={savedUrls[path]} alt="Saved photo" />
                    </a>
                  ) : (
                    <span className="date-photos__loading">…</span>
                  )}
                  <button
                    type="button"
                    className="date-photos__remove"
                    aria-label="Remove photo"
                    title="Remove photo"
                    onClick={() =>
                      setKeptPhotos((current) =>
                        current.filter((item) => item !== path)
                      )
                    }
                  >
                    ×
                  </button>
                </figure>
              ))}
              {addedPhotos.map((file, index) => (
                <figure
                  key={`${file.name}-${index}`}
                  className="date-photos__thumb date-photos__thumb--new"
                >
                  <img src={addedUrls[index]} alt={file.name} />
                  <button
                    type="button"
                    className="date-photos__remove"
                    aria-label={`Remove ${file.name}`}
                    title="Remove photo"
                    onClick={() =>
                      setAddedPhotos((current) =>
                        current.filter((_, i) => i !== index)
                      )
                    }
                  >
                    ×
                  </button>
                </figure>
              ))}
            </div>
            <span className="date-photos__count">
              {photoCount === 0
                ? "No photos yet"
                : `${photoCount} photo${photoCount === 1 ? "" : "s"}${
                    addedPhotos.length > 0
                      ? ` (${addedPhotos.length} new, uploaded on save)`
                      : ""
                  }`}
            </span>
          </div>
        </div>
        {error && <p className="date-modal__error">{error}</p>}
        <div className="date-modal__actions">
          <button
            type="button"
            className="is-secondary"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button type="submit" disabled={submitting}>
            {submitting ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
