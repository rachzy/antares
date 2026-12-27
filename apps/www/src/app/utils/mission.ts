import type { Mission, Target } from '../api/api.types';

const NAMES: [RegExp, Mission][] = [
  [/^(tic|toi)[\s-]*\d/i, 'TESS'],
  [/^(epic|ktwo)[\s-]*\d|^k2[\s-]+\d/i, 'K2'],
  [/^(kic|kplr)[\s-]*\d/i, 'Kepler'],
];

const CATALOGS: Record<string, Mission> = {
  KIC: 'Kepler',
  EPIC: 'K2',
  TIC: 'TESS',
};

// The mission whose catalogue a name comes from. Other names say nothing, and the API then assumes Kepler.
export function missionOfName(name: string): Mission | undefined {
  return NAMES.find(([pattern]) => pattern.test(name.trim()))?.[1];
}

export function missionOf(star: Target): Mission | undefined {
  return CATALOGS[star.catalog];
}
