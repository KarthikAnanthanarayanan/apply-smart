import { AUSTRALIAN_STATES } from "./australianStates";

interface Props {
  city: string;
  state: string;
  onCity: (city: string) => void;
  onState: (state: string) => void;
}

export function WhereField({ city, state, onCity, onState }: Props) {
  return (
    <div role="group" aria-label="Where you are" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span className="lp-h3" aria-hidden="true">
        Where
      </span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <label htmlFor="pr-city" className="lp-sr">
          City or suburb
        </label>
        <input
          id="pr-city"
          className="lp-input"
          autoComplete="address-level2"
          placeholder="City or suburb"
          value={city}
          onChange={(e) => onCity(e.target.value)}
          style={{ flex: "2 1 200px" }}
        />
        <label htmlFor="pr-state" className="lp-sr">
          State or territory
        </label>
        <select id="pr-state" className="lp-select" value={state} onChange={(e) => onState(e.target.value)} style={{ flex: "1 1 200px" }}>
          <option value="">State or territory</option>
          {AUSTRALIAN_STATES.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
