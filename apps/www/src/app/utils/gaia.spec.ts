import type { PredictionRow, VettedCandidate } from '../api/api.types';
import { gaiaByRow, gaiaChecks, gaiaHeadline } from './gaia';

const check = (
  answer: VettedCandidate['answer'],
  reason = '',
  numbers: Record<string, unknown> | null = null,
) => ({ answer, reason, numbers });

const candidate = (over: Partial<VettedCandidate> = {}): VettedCandidate => ({
  index: 1,
  period_days: 4.96,
  t0_bjd: 1492.78 + 2457000,
  duration_hours: 2.5,
  depth: 0.007,
  answer: 'nothing_found',
  orbit: check('nothing_found', 'no orbit listed'),
  swing: check('nothing_found', 'no swing'),
  neighbour: check('nothing_found', 'no neighbour is bright enough'),
  ...over,
});

describe('gaiaByRow', () => {
  const row = {
    period_days: 4.96,
    t0: 1492.78,
    duration_hours: 2.5,
    depth_mean_per_transit: 0.007,
    prediction: 'POTENTIAL',
  };
  const rows: PredictionRow[] = [{ ...row, period_days: 9 }, row];

  it('finds the row each answer belongs to', () => {
    const answer = candidate();
    expect([...gaiaByRow(rows, [answer])]).toEqual([[rows[1], answer]]);
  });

  it('accepts a duration and depth unknown on both sides', () => {
    const unknown = { ...row, duration_hours: null };
    delete (unknown as PredictionRow)['depth_mean_per_transit'];
    const answer = candidate({ duration_hours: undefined, depth: undefined });
    expect(gaiaByRow([rows[0], unknown], [answer]).size).toBe(1);
  });

  it.each([
    ['dip time', { t0: 1493.5 }],
    ['duration', { duration_hours: 2.6 }],
    ['depth', { depth_mean_per_transit: 0.008 }],
    ['unknown depth', { depth_mean_per_transit: null }],
    ['label', { prediction: 'UNLIKELY' }],
  ])('drops an answer when the row has another %s', (_, over) => {
    const other = [rows[0], { ...row, ...over }];
    expect(gaiaByRow(other, [candidate()]).size).toBe(0);
  });

  it('drops an answer about another period or a row that is not there', () => {
    expect(gaiaByRow(rows, [candidate({ index: 0 })]).size).toBe(0);
    expect(gaiaByRow(rows, [candidate({ index: 7 })]).size).toBe(0);
  });
});

describe('gaiaHeadline', () => {
  it('gives the reason of every check that warns, and only those', () => {
    const text = gaiaHeadline(
      candidate({
        answer: 'warning',
        orbit: check('warning', 'Gaia lists an orbit'),
        swing: check('warning', 'the star swings'),
        neighbour: check('not_enough_data', 'timing unknown'),
      }),
    );
    expect(text).toBe('Gaia warning: Gaia lists an orbit; the star swings');
  });

  it('never presents a quiet answer as evidence for a planet', () => {
    expect(gaiaHeadline(candidate())).toBe(
      'Gaia check: nothing found. This is not evidence for a planet.',
    );
    expect(gaiaHeadline(candidate({ answer: 'not_enough_data' }))).toBe(
      'Gaia check: not enough data to look for an impostor.',
    );
  });
});

describe('gaiaChecks', () => {
  it('names the three checks with their answers and reasons', () => {
    expect(
      gaiaChecks(candidate({ orbit: check('not_enough_data', 'faint') })),
    ).toEqual([
      { name: 'Matching orbit', answer: 'not enough data', reason: 'faint' },
      { name: 'Star swing', answer: 'nothing found', reason: 'no swing' },
      {
        name: 'Neighbour',
        answer: 'nothing found',
        reason: 'no neighbour is bright enough',
      },
    ]);
  });

  it('adds the measured swing and the planet limit to a swing warning', () => {
    const numbers = {
      warning_fit: 'round',
      swing_km_s: 33.7405,
      planet_limit_km_s: 1.54938,
    };
    const [, swing] = gaiaChecks(
      candidate({ swing: check('warning', 'r', numbers) }),
    );
    expect(swing.answer).toBe('warning (33.7 km/s, a planet allows 1.55)');
    const [, unknown] = gaiaChecks(
      candidate({
        swing: check('warning', 'r', { ...numbers, swing_km_s: null }),
      }),
    );
    expect(unknown.answer).toBe('warning');
  });

  it('shows the swing of the stretched orbit when only that one warns', () => {
    const numbers = {
      warning_fit: 'elongated',
      swing_km_s: 0.9,
      elongated_swing_km_s: 24.7198,
      planet_limit_km_s: 1.54938,
    };
    const [, swing] = gaiaChecks(
      candidate({ swing: check('warning', 'r', numbers) }),
    );
    expect(swing.answer).toBe(
      'warning (24.7 km/s on a stretched orbit, a planet allows 1.55)',
    );
  });

  it('shows no swing when the answer does not say which orbit warned', () => {
    const numbers = { swing_km_s: 0.9, planet_limit_km_s: 1.54938 };
    const [, swing] = gaiaChecks(
      candidate({ swing: check('warning', 'r', numbers) }),
    );
    expect(swing.answer).toBe('warning');
  });
});
