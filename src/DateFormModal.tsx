import { useState } from "react";

export type DateRecordInput = {
  date: string;
  weather: string | null;
  hight: number | null;
  lowt: number | null;
  supervisor: string | null;
  inspector: string | null;
  labor: string | null;
  remark: string | null;
  comment: string | null;
  equipment: string | null;
};

type DateFormModalProps = {
  date: string;
  title?: string;
  initialValues?: Partial<DateRecordInput>;
  onSubmit: (values: DateRecordInput) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
};

export function DateFormModal({
  date,
  title,
  initialValues,
  onSubmit,
  onCancel,
}: DateFormModalProps) {
  const [weather, setWeather] = useState(initialValues?.weather ?? "");
  const [hight, setHight] = useState(
    initialValues?.hight != null ? String(initialValues.hight) : ""
  );
  const [lowt, setLowt] = useState(
    initialValues?.lowt != null ? String(initialValues.lowt) : ""
  );
  const [supervisor, setSupervisor] = useState(initialValues?.supervisor ?? "");
  const [inspector, setInspector] = useState(initialValues?.inspector ?? "");
  const [labor, setLabor] = useState(initialValues?.labor ?? "");
  const [remark, setRemark] = useState(initialValues?.remark ?? "");
  const [comment, setComment] = useState(initialValues?.comment ?? "");
  const [equipment, setEquipment] = useState(initialValues?.equipment ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedHight = hight.trim();
    const trimmedLowt = lowt.trim();

    let parsedHight: number | null = null;
    if (trimmedHight) {
      parsedHight = Number(trimmedHight);
      if (!Number.isFinite(parsedHight)) {
        setError("High Temp must be a number.");
        return;
      }
    }

    let parsedLowt: number | null = null;
    if (trimmedLowt) {
      parsedLowt = Number(trimmedLowt);
      if (!Number.isFinite(parsedLowt)) {
        setError("Low Temp must be a number.");
        return;
      }
    }

    setSubmitting(true);
    const result = await onSubmit({
      date,
      weather: weather.trim() || null,
      hight: parsedHight,
      lowt: parsedLowt,
      supervisor: supervisor.trim() || null,
      inspector: inspector.trim() || null,
      labor: labor.trim() || null,
      remark: remark.trim() || null,
      comment: comment.trim() || null,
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
          {title ?? `New Date Entry (${date})`}
        </h2>
        <div className="date-modal__grid">
          <label className="date-modal__field">
            Date
            <input type="date" value={date} readOnly />
          </label>
          <label className="date-modal__field">
            Weather
            <input
              type="text"
              value={weather}
              onChange={(e) => setWeather(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            High Temp (hight)
            <input
              type="number"
              step="any"
              value={hight}
              onChange={(e) => setHight(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Low Temp (lowt)
            <input
              type="number"
              step="any"
              value={lowt}
              onChange={(e) => setLowt(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Supervisor
            <input
              type="text"
              value={supervisor}
              onChange={(e) => setSupervisor(e.target.value)}
            />
          </label>
          <label className="date-modal__field">
            Inspector
            <input
              type="text"
              value={inspector}
              onChange={(e) => setInspector(e.target.value)}
            />
          </label>
          <label className="date-modal__field date-modal__field--full">
            Labor
            <input
              type="text"
              value={labor}
              onChange={(e) => setLabor(e.target.value)}
            />
          </label>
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
          <label className="date-modal__field date-modal__field--full">
            Comment
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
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
