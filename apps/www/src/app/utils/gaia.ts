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

// The period guards against rows that were scored again after the check.
export function gaiaByRow(
  rows: PredictionRow[],
  candidates: VettedCandidate[],
): GaiaAnswers {
  const out = new Map<PredictionRow, VettedCandidate>();
  for (const c of candidates) {
    const row = rows[c.index];
    if (row?.['period_days'] === c.period_days) out.set(row, c);
  }
  return out;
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

function swingNumbers({ answer, numbers }: GaiaCheck): string {
  const swing = numbers?.['swing_km_s'];
  const limit = numbers?.['planet_limit_km_s'];
  if (
    answer !== 'warning' ||
    typeof swing !== 'number' ||
    typeof limit !== 'number'
  )
    return '';
  const short = (v: number) => String(+v.toPrecision(3));
  return ` (${short(swing)} km/s, a planet allows ${short(limit)})`;
}
