import { useState } from "react";

export type DateRecordInput = {
  date: string;
  weather: string;
  hight: number;
  lowt: number;
  supervisor: string;
  inspector: string;
  labor: string;
  remark: string;
  comment: string;
  equipment: string;
};

type DateFormModalProps = {
  date: string;
  onSubmit: (values: DateRecordInput) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
};

export function DateFormModal({
  date,
  onSubmit,
  onCancel,
}: DateFormModalProps) {
  const [weather, setWeather] = useState("");
  const [hight, setHight] = useState("");
  const [lowt, setLowt] = useState("");
  const [supervisor, setSupervisor] = useState("");
  const [inspector, setInspector] = useState("");
  const [labor, setLabor] = useState("");
  const [remark, setRemark] = useState("");
  const [comment, setComment] = useState("");
  const [equipment, setEquipment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedWeather = weather.trim();
    const trimmedHight = hight.trim();
    const trimmedLowt = lowt.trim();
    const trimmedSupervisor = supervisor.trim();
    const trimmedInspector = inspector.trim();
    const trimmedLabor = labor.trim();
    const trimmedRemark = remark.trim();
    const trimmedComment = comment.trim();
    const trimmedEquipment = equipment.trim();

    if (
      !trimmedWeather ||
      !trimmedHight ||
      !trimmedLowt ||
      !trimmedSupervisor ||
      !trimmedInspector ||
      !trimmedLabor ||
      !trimmedRemark ||
      !trimmedComment ||
      !trimmedEquipment
    ) {
      setError("Please fill in all fields.");
      return;
    }

    const parsedHight = Number(trimmedHight);
    const parsedLowt = Number(trimmedLowt);
    if (!Number.isFinite(parsedHight) || !Number.isFinite(parsedLowt)) {
      setError("High Temp and Low Temp must be numbers.");
      return;
    }

    setSubmitting(true);
    const result = await onSubmit({
      date,
      weather: trimmedWeather,
      hight: parsedHight,
      lowt: parsedLowt,
      supervisor: trimmedSupervisor,
      inspector: trimmedInspector,
      labor: trimmedLabor,
      remark: trimmedRemark,
      comment: trimmedComment,
      equipment: trimmedEquipment,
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
        <h2 className="date-modal__title">New Date Entry ({date})</h2>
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
