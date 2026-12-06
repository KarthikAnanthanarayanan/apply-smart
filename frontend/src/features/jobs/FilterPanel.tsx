import type { Ref } from "react";
import type { EmploymentType, WorkMode } from "../../api/jobs";
import { FilterIcon } from "../../components/Icons";
import { filterCount, GROUP_LABEL, MODES, optionLabel, STATES, toggled, TYPES, type FilterGroup, type Filters } from "./filters";

export type PanelState = "closed" | "opening" | "open" | "closing";

// The work modes and employment types some job has; null while unknown, which offers them all.
export type JobKinds = { workModes: WorkMode[]; employmentTypes: EmploymentType[] } | null;

// The quiet button inside the search box: brand blue with a count while any filter is on.
export function FilterButton({
  filters,
  state,
  onToggle,
  ref,
}: {
  filters: Filters;
  state: PanelState;
  onToggle: () => void;
  ref: Ref<HTMLButtonElement>;
}) {
  const n = filterCount(filters);
  return (
    <button
      ref={ref}
      type="button"
      className="ibtn fbtn"
      data-on={n > 0}
      aria-expanded={state === "opening" || state === "open"}
      aria-controls="filters"
      aria-label={`Filters${n ? `, ${n} on` : ""}`}
      onClick={onToggle}
    >
      <FilterIcon />
      {n > 0 && (
        <span className="fbtn-n" aria-hidden="true">
          {n}
        </span>
      )}
    </button>
  );
}

// Location always offers every state; work mode and job type only what some job has.
export function FilterPanel({
  filters,
  onFilters,
  kinds,
  status,
  state,
  onClear,
}: {
  filters: Filters;
  onFilters: (filters: Filters) => void;
  kinds: JobKinds;
  status: string; // said by a polite live region
  state: PanelState;
  onClear: () => void;
}) {
  const options: Record<FilterGroup, readonly string[]> = {
    where: STATES,
    mode: kinds ? MODES.filter((mode) => kinds.workModes.includes(mode)) : MODES,
    type: kinds ? TYPES.filter((type) => kinds.employmentTypes.includes(type)) : TYPES,
  };
  const className = `filters${state === "opening" ? " opening" : state === "closing" ? " closing" : ""}`;
  return (
    <div id="filters" className={className} role="group" aria-label="Filter jobs" hidden={state === "closed"}>
      {(Object.keys(options) as FilterGroup[])
        .filter((group) => options[group].length > 0)
        .map((group) => (
          <div key={group} className="fgroup">
            <span className="flabel" id={`fl-${group}`}>
              {GROUP_LABEL[group]}
            </span>
            <div className="fchips" role="group" aria-labelledby={`fl-${group}`}>
              {options[group].map((value) => (
                <button
                  key={value}
                  type="button"
                  className="fchip"
                  aria-pressed={(filters[group] as string[]).includes(value)}
                  onClick={() => onFilters(toggled(filters, group, value))}
                >
                  {optionLabel(group, value)}
                </button>
              ))}
            </div>
          </div>
        ))}
      {filterCount(filters) > 0 && (
        <div className="ffoot">
          <button type="button" className="textbtn" onClick={onClear}>
            Clear filters
          </button>
        </div>
      )}
      <span className="sr" role="status">
        {status}
      </span>
    </div>
  );
}
