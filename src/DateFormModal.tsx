import { useState } from "react";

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
  shift: Shift | null;
  remark: string | null;
  equipment: string | null;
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
 * left blank. A record carries "Day", "Night", or nothing at all.
 */
export type Shift = "Day" | "Night";
export const SHIFTS: ReadonlyArray<Shift> = ["Day", "Night"];

type FlagKey = (typeof WEATHER_FLAGS)[number][0];

type DateFormModalProps = {
  date: string;
  /** The modal's own heading, not the record's title field. */
  heading?: string;
  initialValues?: Partial<DateRecordInput>;
  onSubmit: (values: DateRecordInput) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
};

export function DateFormModal({
  date,
  heading,
  initialValues,
  onSubmit,
  onCancel,
}: DateFormModalProps) {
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
  const [shift, setShift] = useState<Shift | null>(
    initialValues?.shift ?? null
  );
  const [remark, setRemark] = useState(initialValues?.remark ?? "");
  const [equipment, setEquipment] = useState(initialValues?.equipment ?? "");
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
    });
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
            {/* Radios cannot be unticked, and the field is optional, so the
                blank state needs a choice of its own. */}
            <label className="date-modal__check">
              <input
                type="radio"
                name="shift"
                checked={shift === null}
                onChange={() => setShift(null)}
              />
              Not set
            </label>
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
