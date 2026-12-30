import { useMemo, useState } from "react";

/**
 * One line of the work force form. The number is held as text so a
 * half-typed value stays on screen; it is parsed once, on save.
 */
export type WorkforceLine = {
  /** Local key, so React keeps focus while the line is edited. */
  key: number;
  /** The saved record's id; absent for a line not saved yet. */
  id?: string;
  number: string;
  classification: string;
};

export type WorkforceSeed = {
  id: string;
  number: number | null;
  classification: string | null;
};

type Props = {
  /** Shown in the header, e.g. "CONTRACTOR" or "SUBCONTRACTOR". */
  party: string;
  date: string;
  initial: ReadonlyArray<WorkforceSeed>;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (lines: WorkforceLine[]) => void;
};

/**
 * What a crew line can be. Title case to match what the form already
 * holds, so a day recorded before this list existed keeps its wording.
 */
export const CLASSIFICATIONS = [
  "Foreman",
  "Supervisor",
  "Pipe Layers",
  "Equipment Operators",
  "Welders",
  "Labors",
] as const;

let nextKey = 1;

function blankLine(): WorkforceLine {
  return { key: nextKey++, number: "", classification: "" };
}

function isBlank(line: WorkforceLine) {
  return line.number.trim() === "" && line.classification.trim() === "";
}

function badWhole(raw: string) {
  if (raw.trim() === "") return false;
  const value = Number(raw);
  return !Number.isInteger(value) || value < 0 || value > 9999;
}

export default function WorkforceModal({
  party,
  date,
  initial,
  saving,
  error,
  onCancel,
  onSave,
}: Props) {
  // A day starts as one empty line; a day already recorded starts with
  // what it recorded.
  const [lines, setLines] = useState<WorkforceLine[]>(() => {
    const seeded = initial.map((seed) => ({
      key: nextKey++,
      id: seed.id,
      number:
        seed.number === null || seed.number === undefined
          ? ""
          : String(seed.number),
      classification: seed.classification ?? "",
    }));
    return seeded.length > 0 ? seeded : [blankLine()];
  });

  function patch(key: number, change: Partial<WorkforceLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...change } : line))
    );
  }

  function removeLine(key: number) {
    setLines((current) => {
      const rest = current.filter((line) => line.key !== key);
      return rest.length > 0 ? rest : [blankLine()];
    });
  }

  const last = lines[lines.length - 1];
  const canAdd = last !== undefined && !isBlank(last);

  const invalid = useMemo(
    () => new Set(lines.filter((l) => badWhole(l.number)).map((l) => l.key)),
    [lines]
  );

  const total = lines.reduce((sum, line) => {
    const value = Number.parseInt(line.number, 10);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (invalid.size > 0) return;
    onSave(lines.filter((line) => !isBlank(line)));
  }

  const title = `${party.charAt(0)}${party.slice(1).toLowerCase()}'s work force`;

  return (
    <div
      className="date-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${title} for ${date}`}
    >
      <form className="date-modal usage-modal" onSubmit={handleSubmit}>
        <h2 className="date-modal__title">
          {title} — {date}
        </h2>

        <div className="usage-modal__scroll">
          <table className="usage-modal__table usage-sheet">
            <thead>
              <tr>
                <th colSpan={2}>{party}&rsquo;s Work Force</th>
                <th
                  rowSpan={2}
                  className="usage-sheet__remove"
                  aria-label="Remove"
                />
              </tr>
              <tr>
                <th className="workforce-sheet__col-no">No.</th>
                <th>Classification/Duties</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const bad = invalid.has(line.key);
                return (
                  <tr key={line.key}>
                    <td className="workforce-sheet__col-no">
                      <input
                        type="number"
                        step="1"
                        min="0"
                        value={line.number}
                        aria-label="Number of labor"
                        aria-invalid={bad || undefined}
                        className={bad ? "usage-modal__input--bad" : undefined}
                        onChange={(e) =>
                          patch(line.key, { number: e.target.value })
                        }
                      />
                    </td>
                    <td>
                      <select
                        className="usage-sheet__select"
                        value={line.classification}
                        aria-label="Classification or duties"
                        onChange={(e) =>
                          patch(line.key, { classification: e.target.value })
                        }
                      >
                        <option value="">Select…</option>
                        {CLASSIFICATIONS.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                        {/*
                          A day recorded before this list existed may hold
                          something not on it. Offer it too, so opening the
                          form does not quietly replace what was entered.
                        */}
                        {line.classification !== "" &&
                          !CLASSIFICATIONS.includes(
                            line.classification as (typeof CLASSIFICATIONS)[number]
                          ) && (
                            <option value={line.classification}>
                              {line.classification} (not on the list)
                            </option>
                          )}
                      </select>
                    </td>
                    <td className="usage-sheet__remove">
                      <button
                        type="button"
                        className="usage-sheet__remove-btn"
                        aria-label="Remove line"
                        title="Remove line"
                        onClick={() => removeLine(line.key)}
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
            onClick={() => setLines((current) => [...current, blankLine()])}
            disabled={!canAdd}
            title={canAdd ? undefined : "Fill in the last line first"}
          >
            + Add line
          </button>
        </div>

        <p className="usage-modal__total">{total} labor in total</p>

        {invalid.size > 0 && (
          <p className="date-modal__error">
            The number must be a whole number from 0 to 9999.
          </p>
        )}
        {error && <p className="date-modal__error">{error}</p>}

        <div className="date-modal__actions">
          <button type="button" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button type="submit" disabled={saving || invalid.size > 0}>
            {saving ? "Saving\u2026" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
