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
  t0_bjd: 2458492.78,
  answer: 'nothing_found',
  orbit: check('nothing_found', 'no orbit listed'),
  swing: check('nothing_found', 'no swing'),
  neighbour: check('nothing_found', 'no neighbour is bright enough'),
  ...over,
});

describe('gaiaByRow', () => {
  const rows: PredictionRow[] = [{ period_days: 9 }, { period_days: 4.96 }];

  it('finds the row each answer belongs to', () => {
    const answer = candidate();
    expect([...gaiaByRow(rows, [answer])]).toEqual([[rows[1], answer]]);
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
    const numbers = { swing_km_s: 33.7405, planet_limit_km_s: 1.54938 };
    const [, swing] = gaiaChecks(
      candidate({ swing: check('warning', 'r', numbers) }),
    );
    expect(swing.answer).toBe('warning (33.7 km/s, a planet allows 1.55)');
    const [, unknown] = gaiaChecks(
      candidate({ swing: check('warning', 'r', { swing_km_s: null }) }),
    );
    expect(unknown.answer).toBe('warning');
  });
});
