import type {
  GaiaAnswer,
  GaiaCheck,
  PredictionRow,
  VettedCandidate,
} from '../api/api.types';

export type GaiaAnswers = ReadonlyMap<PredictionRow, VettedCandidate>;

const LABELS: Record<GaiaAnswer, string> = {
  warning: 'warning',
  nothing_found: 'nothing found',
  not_enough_data: 'not enough data',
};

const CHECKS = [
  ['Matching orbit', 'orbit'],
  ['Star swing', 'swing'],
  ['Neighbour', 'neighbour'],
] as const;

// Fang rows give dip times in BTJD, the check in full Julian dates.
const BTJD_OFFSET = 2457000;

// An index alone could point at another candidate once the star was analysed again, so every input has to agree.
export function gaiaByRow(
  rows: PredictionRow[],
  candidates: VettedCandidate[],
): GaiaAnswers {
  const out = new Map<PredictionRow, VettedCandidate>();
  for (const c of candidates) {
    const row = rows[c.index];
    if (row && isAbout(c, row)) out.set(row, c);
  }
  return out;
}

function isAbout(c: VettedCandidate, row: PredictionRow): boolean {
  const t0 = row['t0'];
  return (
    row['prediction'] === 'POTENTIAL' &&
    row['period_days'] === c.period_days &&
    typeof t0 === 'number' &&
    t0 + BTJD_OFFSET === c.t0_bjd &&
    (row['duration_hours'] ?? null) === (c.duration_hours ?? null) &&
    (row['depth_mean_per_transit'] ?? null) === (c.depth ?? null)
  );
}

export function gaiaHeadline(c: VettedCandidate): string {
  switch (c.answer) {
    case 'warning': {
      const reasons = CHECKS.map(([, key]) => c[key])
        .filter((check) => check.answer === 'warning')
        .map((check) => check.reason);
      return `Gaia warning: ${reasons.join('; ')}`;
    }
    case 'nothing_found':
      return 'Gaia check: nothing found. This is not evidence for a planet.';
    case 'not_enough_data':
      return 'Gaia check: not enough data to look for an impostor.';
  }
}

export function gaiaChecks(
  c: VettedCandidate,
): { name: string; answer: string; reason: string }[] {
  return CHECKS.map(([name, key]) => ({
    name,
    answer:
      LABELS[c[key].answer] + (key === 'swing' ? swingNumbers(c.swing) : ''),
    reason: c[key].reason,
  }));
}

// Lesath fits a round and a stretched orbit, and either can warn alone. Only the one that did explains the warning.
function swingNumbers({ answer, numbers }: GaiaCheck): string {
  const fit = numbers?.['warning_fit'];
  if (fit !== 'round' && fit !== 'elongated') return '';
  const stretched = fit === 'elongated';
  const swing = numbers?.[stretched ? 'elongated_swing_km_s' : 'swing_km_s'];
  const limit = numbers?.['planet_limit_km_s'];
  if (
    answer !== 'warning' ||
    typeof swing !== 'number' ||
    typeof limit !== 'number'
  )
    return '';
  const short = (v: number) => String(+v.toPrecision(3));
  const orbit = stretched ? ' on a stretched orbit' : '';
  return ` (${short(swing)} km/s${orbit}, a planet allows ${short(limit)})`;
}
