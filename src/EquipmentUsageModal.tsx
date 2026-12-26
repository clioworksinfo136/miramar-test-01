import { useMemo, useState } from "react";
import type { Schema } from "../amplify/data/resource";

type EquipmentRow = Schema["Equipment"]["type"];

/**
 * One line of the form. Hours is held as text, not a number, so that a
 * half-typed "6." stays on screen instead of being rewritten under the
 * cursor. It is parsed once, on save.
 */
export type UsageEntry = {
  equipmentId: string;
  used: boolean;
  hours: string;
  comment: string;
};

export type UsageSeed = {
  equipmentId: string;
  used: boolean;
  hours: number | null;
  comment: string | null;
};

type Props = {
  date: string;
  equipment: ReadonlyArray<EquipmentRow>;
  /** Usage already recorded for this date, if any. */
  initial: ReadonlyArray<UsageSeed>;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (entries: UsageEntry[]) => void;
};

function machineLabel(item: EquipmentRow) {
  const id = (item.EquipmentID ?? "").trim();
  const name = (item.Equipment ?? "").trim();
  if (id && name) return `${id} — ${name}`;
  return id || name || "(unnamed)";
}

export default function EquipmentUsageModal({
  date,
  equipment,
  initial,
  saving,
  error,
  onCancel,
  onSave,
}: Props) {
  const [entries, setEntries] = useState<UsageEntry[]>(() => {
    const seeded = new Map(initial.map((item) => [item.equipmentId, item]));
    return equipment.map((item) => {
      const prior = seeded.get(item.id);
      return {
        equipmentId: item.id,
        used: prior?.used ?? false,
        hours:
          prior?.hours === null || prior?.hours === undefined
            ? ""
            : String(prior.hours),
        comment: prior?.comment ?? "",
      };
    });
  });

  function patch(equipmentId: string, change: Partial<UsageEntry>) {
    setEntries((current) =>
      current.map((entry) =>
        entry.equipmentId === equipmentId ? { ...entry, ...change } : entry
      )
    );
  }

  // Only machines marked used contribute to the totals: hours left on a
  // machine that was then unticked are ignored, not silently counted.
  const totals = useMemo(() => {
    const usedEntries = entries.filter((entry) => entry.used);
    const hours = usedEntries.reduce((sum, entry) => {
      const value = Number.parseFloat(entry.hours);
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0);
    return { count: usedEntries.length, hours };
  }, [entries]);

  const badHours = entries.filter((entry) => {
    if (!entry.used || entry.hours.trim() === "") return false;
    const value = Number.parseFloat(entry.hours);
    return !Number.isFinite(value) || value < 0 || value > 24;
  });

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (badHours.length > 0) return;
    onSave(entries);
  }

  return (
    <div
      className="date-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Equipment usage for ${date}`}
    >
      <form className="date-modal usage-modal" onSubmit={handleSubmit}>
        <h2 className="date-modal__title">Equipment usage — {date}</h2>
        <p className="usage-modal__hint">
          Tick every machine that worked, then give its hours. A machine on
          site but idle is ticked with 0 hours.
        </p>

        {equipment.length === 0 ? (
          <p className="date-tab__empty">
            No equipment on record yet. Add machines in the Equipment tab
            first.
          </p>
        ) : (
          <div className="usage-modal__scroll">
            <table className="usage-modal__table">
              <thead>
                <tr>
                  <th>Equipment</th>
                  <th>Capacity</th>
                  <th className="usage-modal__col-used">Used</th>
                  <th className="usage-modal__col-hours">Hours</th>
                  <th>Comment</th>
                </tr>
              </thead>
              <tbody>
                {equipment.map((item) => {
                  const entry = entries.find((e) => e.equipmentId === item.id);
                  if (!entry) return null;
                  const invalid = badHours.some(
                    (bad) => bad.equipmentId === item.id
                  );
                  return (
                    <tr
                      key={item.id}
                      className={entry.used ? "is-used" : undefined}
                    >
                      <td>{machineLabel(item)}</td>
                      <td>{item.Capacity ?? "\u2014"}</td>
                      <td className="usage-modal__col-used">
                        <input
                          type="checkbox"
                          checked={entry.used}
                          aria-label={`${machineLabel(item)} used`}
                          onChange={(e) =>
                            patch(item.id, { used: e.target.checked })
                          }
                        />
                      </td>
                      <td className="usage-modal__col-hours">
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max="24"
                          value={entry.hours}
                          disabled={!entry.used}
                          aria-label={`${machineLabel(item)} hours`}
                          aria-invalid={invalid || undefined}
                          className={
                            invalid ? "usage-modal__input--bad" : undefined
                          }
                          onChange={(e) =>
                            patch(item.id, { hours: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={entry.comment}
                          disabled={!entry.used}
                          placeholder={entry.used ? "What it did" : ""}
                          aria-label={`${machineLabel(item)} comment`}
                          onChange={(e) =>
                            patch(item.id, { comment: e.target.value })
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <p className="usage-modal__total">
          {totals.count === 0
            ? "Nothing marked used."
            : `${totals.count} of ${equipment.length} used \u00b7 ${totals.hours} h total`}
        </p>

        {badHours.length > 0 && (
          <p className="date-modal__error">Hours must be between 0 and 24.</p>
        )}
        {error && <p className="date-modal__error">{error}</p>}

        <div className="date-modal__actions">
          <button type="button" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || equipment.length === 0 || badHours.length > 0}
          >
            {saving ? "Saving\u2026" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
