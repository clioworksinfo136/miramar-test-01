import { useMemo, useState } from "react";
import type { Schema } from "../amplify/data/resource";

type EquipmentRow = Schema["Equipment"]["type"];

/**
 * One line of the form. The numbers are held as text, not as numbers, so a
 * half-typed value stays on screen instead of being rewritten under the
 * cursor. They are parsed once, on save.
 */
export type UsageEntry = {
  equipmentId: string;
  used: boolean;
  standbyHours: string;
  downHours: string;
  crewNumber: string;
  classification: string;
  comment: string;
};

export type UsageSeed = {
  equipmentId: string;
  used: boolean;
  standbyHours: number | null;
  downHours: number | null;
  crewNumber: number | null;
  classification: string | null;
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

function asText(value: number | null | undefined) {
  return value === null || value === undefined ? "" : String(value);
}

/** Whole numbers only: the backing fields are integers, so 6.5 would be
 *  rejected by the API rather than rounded. Blank is allowed throughout. */
function badWhole(raw: string, max: number) {
  if (raw.trim() === "") return false;
  const value = Number(raw);
  return !Number.isInteger(value) || value < 0 || value > max;
}

function sumOf(entries: ReadonlyArray<UsageEntry>, key: keyof UsageEntry) {
  return entries.reduce((total, entry) => {
    const value = Number.parseInt(String(entry[key]), 10);
    return total + (Number.isFinite(value) ? value : 0);
  }, 0);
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
        standbyHours: asText(prior?.standbyHours),
        downHours: asText(prior?.downHours),
        crewNumber: asText(prior?.crewNumber),
        classification: prior?.classification ?? "",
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

  const totals = useMemo(
    () => ({
      used: entries.filter((entry) => entry.used).length,
      standby: sumOf(entries, "standbyHours"),
      down: sumOf(entries, "downHours"),
      crew: sumOf(entries, "crewNumber"),
    }),
    [entries]
  );

  // Which cells are out of range, so the offending input can be marked
  // rather than the whole form just refusing to save.
  const invalid = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries) {
      if (badWhole(entry.standbyHours, 24))
        set.add(`${entry.equipmentId}:standbyHours`);
      if (badWhole(entry.downHours, 24))
        set.add(`${entry.equipmentId}:downHours`);
      if (badWhole(entry.crewNumber, 999))
        set.add(`${entry.equipmentId}:crewNumber`);
    }
    return set;
  }, [entries]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (invalid.size > 0) return;
    onSave(entries);
  }

  function numberCell(
    item: EquipmentRow,
    entry: UsageEntry,
    key: "standbyHours" | "downHours" | "crewNumber",
    label: string,
    max: number
  ) {
    const bad = invalid.has(`${item.id}:${key}`);
    return (
      <input
        type="number"
        step="1"
        min="0"
        max={max}
        value={entry[key]}
        aria-label={`${machineLabel(item)} ${label}`}
        aria-invalid={bad || undefined}
        className={bad ? "usage-modal__input--bad" : undefined}
        onChange={(e) => patch(item.id, { [key]: e.target.value })}
      />
    );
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
          Tick every machine that worked, then record its standby and down
          hours and the crew on it. Hours are whole numbers.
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
                  <th className="usage-modal__col-used">Used</th>
                  <th className="usage-modal__col-num">Standby h</th>
                  <th className="usage-modal__col-num">Down h</th>
                  <th className="usage-modal__col-num">Crew</th>
                  <th>Classification</th>
                  <th>Comment</th>
                </tr>
              </thead>
              <tbody>
                {equipment.map((item) => {
                  const entry = entries.find((e) => e.equipmentId === item.id);
                  if (!entry) return null;
                  return (
                    <tr
                      key={item.id}
                      className={entry.used ? "is-used" : undefined}
                    >
                      <td>{machineLabel(item)}</td>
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
                      <td className="usage-modal__col-num">
                        {numberCell(
                          item,
                          entry,
                          "standbyHours",
                          "standby hours",
                          24
                        )}
                      </td>
                      <td className="usage-modal__col-num">
                        {numberCell(item, entry, "downHours", "down hours", 24)}
                      </td>
                      <td className="usage-modal__col-num">
                        {numberCell(item, entry, "crewNumber", "crew", 999)}
                      </td>
                      <td>
                        <input
                          type="text"
                          value={entry.classification}
                          placeholder="Operator, labourer…"
                          aria-label={`${machineLabel(item)} crew classification`}
                          onChange={(e) =>
                            patch(item.id, { classification: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={entry.comment}
                          placeholder="What it did"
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
          {totals.used} of {equipment.length} used
          {totals.standby > 0 && ` \u00b7 ${totals.standby} h standby`}
          {totals.down > 0 && ` \u00b7 ${totals.down} h down`}
          {totals.crew > 0 && ` \u00b7 ${totals.crew} crew`}
        </p>

        {invalid.size > 0 && (
          <p className="date-modal__error">
            Hours must be whole numbers from 0 to 24, and crew a whole number.
          </p>
        )}
        {error && <p className="date-modal__error">{error}</p>}

        <div className="date-modal__actions">
          <button type="button" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || equipment.length === 0 || invalid.size > 0}
          >
            {saving ? "Saving\u2026" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
