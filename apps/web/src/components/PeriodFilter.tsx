import { PRESETS, type Period, type PresetId } from "../period";

interface Props {
  period: Period;
  preset: PresetId;
  onPreset: (id: Exclude<PresetId, "custom">) => void;
  onCustom: (p: Period) => void;
}

export function PeriodFilter({ period, preset, onPreset, onCustom }: Props) {
  return (
    <div className="filters" role="group" aria-label="Период">
      <div className="segmented">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" className="chip" aria-pressed={preset === p.id} onClick={() => onPreset(p.id)}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="date-range">
        <input
          type="date"
          aria-label="С"
          value={period.from}
          max={period.to}
          onChange={(e) => e.target.value && onCustom({ from: e.target.value, to: period.to })}
        />
        <span className="muted">—</span>
        <input
          type="date"
          aria-label="По"
          value={period.to}
          min={period.from}
          onChange={(e) => e.target.value && onCustom({ from: period.from, to: e.target.value })}
        />
      </div>
    </div>
  );
}
