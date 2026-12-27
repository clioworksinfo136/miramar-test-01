import { useMemo, useState } from "react";
import type { Schema } from "../amplify/data/resource";

type EquipmentRow = Schema["Equipment"]["type"];

/**
 * One line of the form. The numbers are held as text, not as numbers, so a
 * half-typed value stays on screen instead of being rewritten under the
 * cursor. They are parsed once, on save.
 */
export type UsageEntry = {
  /** Local key for the line, so React keeps focus while the machine changes. */
  key: number;
  /** Blank until the user picks a machine from the dropdown. */
  equipmentId: string;
  used: boolean;
  standbyHours: string;
  downHours: string;
  comment: string;
};

export type UsageSeed = {
  equipmentId: string;
  used: boolean;
  standbyHours: number | null;
  downHours: number | null;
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

let nextKey = 1;

function blankEntry(): UsageEntry {
  return {
    key: nextKey++,
    equipmentId: "",
    used: false,
    standbyHours: "",
    downHours: "",
    comment: "",
  };
}

/** A saved row from the old "every machine, every day" behaviour that says
 *  nothing is not shown again: the form lists only what was recorded. */
function hasContent(seed: UsageSeed) {
  return (
    seed.used ||
    seed.standbyHours !== null ||
    seed.downHours !== null ||
    (seed.comment ?? "").trim() !== ""
  );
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
  const byId = useMemo(
    () => new Map(equipment.map((item) => [item.id, item])),
    [equipment]
  );

  // A day starts as one empty line; a day already recorded starts with the
  // machines it recorded, in Equipment-table order.
  const [entries, setEntries] = useState<UsageEntry[]>(() => {
    const order = new Map(equipment.map((item, index) => [item.id, index]));
    const seeded = initial
      .filter((seed) => order.has(seed.equipmentId) && hasContent(seed))
      .sort(
        (a, b) =>
          (order.get(a.equipmentId) ?? 0) - (order.get(b.equipmentId) ?? 0)
      )
      .map((seed) => ({
        key: nextKey++,
        equipmentId: seed.equipmentId,
        used: seed.used,
        standbyHours: asText(seed.standbyHours),
        downHours: asText(seed.downHours),
        comment: seed.comment ?? "",
      }));
    return seeded.length > 0 ? seeded : [blankEntry()];
  });

  function patch(key: number, change: Partial<UsageEntry>) {
    setEntries((current) =>
      current.map((entry) =>
        entry.key === key ? { ...entry, ...change } : entry
      )
    );
  }

  function addLine() {
    setEntries((current) => [...current, blankEntry()]);
  }

  function removeLine(key: number) {
    setEntries((current) => {
      const rest = current.filter((entry) => entry.key !== key);
      return rest.length > 0 ? rest : [blankEntry()];
    });
  }

  const chosen = entries.filter((entry) => entry.equipmentId !== "");
  const last = entries[entries.length - 1];
  const canAdd =
    last !== undefined &&
    last.equipmentId !== "" &&
    chosen.length < equipment.length;

  const totals = useMemo(
    () => ({
      worked: entries.filter((entry) => entry.equipmentId && entry.used)
        .length,
      standby: sumOf(entries, "standbyHours"),
      down: sumOf(entries, "downHours"),
    }),
    [entries]
  );

  // Which cells are out of range, so the offending input can be marked
  // rather than the whole form just refusing to save.
  const invalid = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries) {
      if (badWhole(entry.standbyHours, 24))
        set.add(`${entry.key}:standbyHours`);
      if (badWhole(entry.downHours, 24))
        set.add(`${entry.key}:downHours`);
    }
    return set;
  }, [entries]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (invalid.size > 0) return;
    onSave(chosen);
  }

  function numberCell(
    entry: UsageEntry,
    label: string,
    key: "standbyHours" | "downHours",
    max: number
  ) {
    const bad = invalid.has(`${entry.key}:${key}`);
    return (
      <input
        type="number"
        step="1"
        min="0"
        max={max}
        value={entry[key]}
        disabled={!entry.equipmentId}
        aria-label={label}
        aria-invalid={bad || undefined}
        className={bad ? "usage-modal__input--bad" : undefined}
        onChange={(e) => patch(entry.key, { [key]: e.target.value })}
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
        <h2 className="date-modal__title">
          Contractor's equipment — {date}
        </h2>

        {equipment.length === 0 ? (
          <p className="date-tab__empty">
            No equipment on record yet. Add machines in the Equipment tab
            first.
          </p>
        ) : (
          <div className="usage-modal__scroll">
            {/* Laid out like the equipment half of the paper daily report. */}
            <table className="usage-modal__table usage-sheet">
              <thead>
                <tr>
                  <th colSpan={6}>CONTRACTOR&rsquo;s Equipment</th>
                  <th rowSpan={3} className="usage-sheet__remove" aria-label="Remove" />
                </tr>
                <tr>
                  <th rowSpan={2}>Description or Type</th>
                  <th rowSpan={2}>
                    Size or
                    <br />
                    Capacity
                  </th>
                  <th colSpan={3}>Hours</th>
                  <th rowSpan={2}>Remarks</th>
                </tr>
                <tr>
                  <th className="usage-sheet__col-worked">Worked</th>
                  <th className="usage-modal__col-num">Standby</th>
                  <th className="usage-modal__col-num">Down</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const item = byId.get(entry.equipmentId);
                  const name = item ? machineLabel(item) : "New line";
                  // A machine already on another line is greyed out here:
                  // a day holds one record per machine.
                  const taken = new Set(
                    entries
                      .filter((other) => other.key !== entry.key)
                      .map((other) => other.equipmentId)
                  );
                  return (
                    <tr
                      key={entry.key}
                      className={entry.used ? "is-used" : undefined}
                    >
                      <td className="usage-sheet__name">
                        <select
                          className="usage-sheet__select"
                          value={entry.equipmentId}
                          aria-label="Description or type"
                          onChange={(e) =>
                            patch(entry.key, { equipmentId: e.target.value })
                          }
                        >
                          <option value="">Select equipment…</option>
                          {equipment.map((option) => (
                            <option
                              key={option.id}
                              value={option.id}
                              disabled={taken.has(option.id)}
                            >
                              {machineLabel(option)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="usage-sheet__capacity">
                        {item?.Capacity ?? ""}
                      </td>
                      <td className="usage-sheet__col-worked">
                        <input
                          type="checkbox"
                          checked={entry.used}
                          disabled={!entry.equipmentId}
                          aria-label={`${name} worked`}
                          onChange={(e) =>
                            patch(entry.key, { used: e.target.checked })
                          }
                        />
                      </td>
                      <td className="usage-modal__col-num">
                        {numberCell(entry, `${name} standby hours`, "standbyHours", 24)}
                      </td>
                      <td className="usage-modal__col-num">
                        {numberCell(entry, `${name} down hours`, "downHours", 24)}
                      </td>
                      <td>
                        <input
                          type="text"
                          value={entry.comment}
                          disabled={!entry.equipmentId}
                          aria-label={`${name} remarks`}
                          onChange={(e) =>
                            patch(entry.key, { comment: e.target.value })
                          }
                        />
                      </td>
                      <td className="usage-sheet__remove">
                        <button
                          type="button"
                          className="usage-sheet__remove-btn"
                          aria-label={`Remove ${name}`}
                          title="Remove line"
                          onClick={() => removeLine(entry.key)}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button
              type="button"
              className="usage-sheet__add"
              onClick={addLine}
              disabled={!canAdd}
              title={
                canAdd
                  ? undefined
                  : chosen.length >= equipment.length
                  ? "Every machine is already listed"
                  : "Choose a machine on the last line first"
              }
            >
              + Add line
            </button>
          </div>
        )}

        <p className="usage-modal__total">
          {totals.worked} of {chosen.length} listed worked
          {totals.standby > 0 && ` \u00b7 ${totals.standby} h standby`}
          {totals.down > 0 && ` \u00b7 ${totals.down} h down`}
        </p>

        {invalid.size > 0 && (
          <p className="date-modal__error">
            Hours must be whole numbers from 0 to 24.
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
