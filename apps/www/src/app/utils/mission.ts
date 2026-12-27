import type { Mission } from '../api/api.types';

const NAMES: [RegExp, Mission][] = [
  [/^(tic|toi)[\s-]*\d/i, 'TESS'],
  [/^(epic|ktwo|k2-)\s*\d/i, 'K2'],
  [/^(kic|kplr)\s*\d/i, 'Kepler'],
];

// The mission whose catalogue a name comes from. Other names say nothing, and the API then assumes Kepler.
export function missionOfName(name: string): Mission | undefined {
  return NAMES.find(([pattern]) => pattern.test(name.trim()))?.[1];
}
