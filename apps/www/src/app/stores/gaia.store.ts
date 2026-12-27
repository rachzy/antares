import { inject } from '@angular/core';
import {
  patchState,
  signalStore,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import { rxMethod } from '@ngrx/signals/rxjs-interop';
import {
  catchError,
  EMPTY,
  exhaustMap,
  filter,
  map,
  of,
  pipe,
  retry,
  switchMap,
  take,
  tap,
  throwError,
  timer,
  type Observable,
} from 'rxjs';
import { ApiRequestError, ApiService } from '../api/api.service';
import type { VetRequest, VetResult } from '../api/api.types';
import { RunStore } from './run.store';

export type GaiaPhase =
  'idle' | 'checking' | 'done' | 'unavailable' | 'expired';

interface GaiaState {
  phase: GaiaPhase;
  result: VetResult | null;
}

// Polling also keeps a queued check alive: the API drops one nobody asks about for 30 seconds.
const POLL_MS = 3000;
const MAX_RETRIES = 5;

const idle: GaiaState = { phase: 'idle', result: null };

// Checks the likely planets of the scored run against Gaia. It never touches the scores.
export const GaiaStore = signalStore(
  { providedIn: 'root' },
  withState<GaiaState>(idle),
  withMethods((store, api = inject(ApiService), run = inject(RunStore)) => {
    const poll = (token: string): Observable<VetResult> =>
      timer(0, POLL_MS).pipe(
        exhaustMap(() => api.vetStatus(token)),
        retry({
          count: MAX_RETRIES,
          delay: (error: ApiRequestError) =>
            error.status === 404 ? throwError(() => error) : timer(POLL_MS),
          resetOnSuccess: true,
        }),
        filter((view) => view.state !== 'queued' && view.state !== 'running'),
        take(1),
        map((view) => {
          if (view.state === 'done' && view.result) return view.result;
          throw new ApiRequestError(0, 'unavailable', view.error ?? '');
        }),
      );

    const check = rxMethod<VetRequest | null>(
      pipe(
        tap((body) =>
          patchState(store, body ? { ...idle, phase: 'checking' } : idle),
        ),
        switchMap((body) =>
          body
            ? api.vet(body).pipe(
                switchMap((job) =>
                  job.status === 'done' ? of(job.result) : poll(job.token),
                ),
                tap((result) => patchState(store, { phase: 'done', result })),
                catchError((error: ApiRequestError) => {
                  patchState(store, {
                    phase:
                      error.code === 'not_found' ? 'expired' : 'unavailable',
                  });
                  return EMPTY;
                }),
              )
            : EMPTY,
        ),
      ),
    );

    return { _check: check, retry: () => void check(run.vetRequest()) };
  }),
  withHooks((store, run = inject(RunStore)) => ({
    onInit: () => void store._check(run.vetRequest),
  })),
);
