import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { rxMethod } from '@ngrx/signals/rxjs-interop';
import { catchError, EMPTY, pipe, switchMap, tap } from 'rxjs';
import { ApiRequestError, ApiService } from '../api/api.service';
import type { Mission, StarDetails, Target } from '../api/api.types';
import { missionOf, missionOfName } from '../utils/mission';

interface StarInfoState {
  target: Target | null;
  details: StarDetails | null;
  loading: boolean;
  failed: boolean;
  error: ApiRequestError | null;
}

interface Position {
  ra_deg: number;
  dec_deg: number;
  mission?: Mission;
}

type Lookup = Position | { query: string };

const empty: StarInfoState = {
  target: null,
  details: null,
  loading: false,
  failed: false,
  error: null,
};

export const StarInfoStore = signalStore(
  { providedIn: 'root' },
  withState<StarInfoState>(empty),
  withMethods((store, api = inject(ApiService)) => {
    const fetch = rxMethod<Lookup>(
      pipe(
        tap(() => patchState(store, { ...empty, loading: true })),
        switchMap((lookup) =>
          ('query' in lookup
            ? api.starInfoByQuery(lookup.query, missionOfName(lookup.query))
            : api.starInfo(lookup.ra_deg, lookup.dec_deg, lookup.mission)
          ).pipe(
            tap((info) =>
              patchState(store, {
                target: info.target,
                details: info.star,
                loading: false,
              }),
            ),
            catchError((error: ApiRequestError) => {
              patchState(store, { loading: false, failed: true, error });
              return EMPTY;
            }),
          ),
        ),
      ),
    );
    return {
      // SIMBAD picks the star nearest the position, so any star has details, mission target or not.
      // The mission decides between the entries of a star that is in more than one catalogue.
      locate: (ra_deg: number, dec_deg: number, mission?: Mission) =>
        fetch({ ra_deg, dec_deg, mission }),
      // The API resolves the name through Shaula, so no sky viewer is involved.
      lookup: (query: string) => fetch({ query }),
      load: (target: Target) => {
        const held = store.target();
        if (
          held?.ra_deg === target.ra_deg &&
          held.dec_deg === target.dec_deg &&
          store.details()
        ) {
          return;
        }
        const { ra_deg, dec_deg } = target;
        fetch({ ra_deg, dec_deg, mission: missionOf(target) });
      },
      reset: () => patchState(store, empty),
    };
  }),
);
