import { uploadedCurve } from '../../stories/fixtures';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import type {
  JobResult,
  SubscriptionEvent,
  SubscriptionView,
  Target,
} from '../api/api.types';
import { ApiRequestError, ApiService } from '../api/api.service';
import type { SubscriptionPhase } from './subscription.store';
import { SubscriptionStore } from './subscription.store';
import { PipelineStore } from './pipeline.store';
import { RunStore } from './run.store';

const KEY = 'antares.run';

const star: Target = {
  catalog: 'KIC',
  catalog_id: '11446443',
  display_name: 'Kepler-1',
  designation: 'KIC 11446443',
  ra_deg: 286.8,
  dec_deg: 49.3,
};
const body = { ra_deg: 286.8, dec_deg: 49.3, mission: 'Kepler' };

const ev = (
  seq: number,
  stage: string,
  type: SubscriptionEvent['type'] = 'state',
): SubscriptionEvent => ({ seq, type, stage, at: '2026-01-01T00:00:00Z' });

const features = { cached: false, features: [{}, {}, {}] } as JobResult;
const scores = { cached: false, features: [{}] } as JobResult;

const view = (
  state: SubscriptionView['state'],
  extra: Partial<SubscriptionView> = {},
): SubscriptionView => ({
  kind: 'extract',
  state,
  milestones: [
    { seq: 1, stage: 'downloading', message: '', at: '' },
    { seq: 2, stage: 'detrending', message: '', at: '' },
  ],
  last_seq: 2,
  ...extra,
});

describe('RunStore', () => {
  const token = signal<string | null>(null);
  const state = signal<SubscriptionPhase>('idle');
  const events = signal<SubscriptionEvent[]>([]);
  const subResult = signal<JobResult | null>(null);
  const subError = signal<ApiRequestError | null>(null);
  const pResult = signal<JobResult | null>(null);
  const pError = signal<ApiRequestError | null>(null);
  const pLoading = signal(false);
  const track = vi.fn();
  const stop = vi.fn();
  const extract = vi.fn();
  const analyze = vi.fn();
  const reset = vi.fn();
  const snapshot = vi.fn();
  const predict = vi.fn();

  const clearSub = () => {
    token.set(null);
    state.set('idle');
    events.set([]);
    subResult.set(null);
    subError.set(null);
  };
  const start = () => {
    clearSub();
    pResult.set(null);
    pError.set(null);
    pLoading.set(true);
  };

  function setup() {
    clearSub();
    pResult.set(null);
    pError.set(null);
    pLoading.set(false);
    for (const fn of [track, stop, extract, analyze, reset, snapshot]) {
      fn.mockReset();
    }
    stop.mockImplementation(clearSub);
    track.mockImplementation((t: string) => {
      clearSub();
      token.set(t);
      state.set('queued');
    });
    extract.mockImplementation(start);
    analyze.mockImplementation(start);
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: { snapshot, predict } },
        {
          provide: PipelineStore,
          useValue: {
            result: pResult,
            error: pError,
            loading: pLoading,
            extract,
            analyze,
            reset,
          },
        },
        {
          provide: SubscriptionStore,
          useValue: {
            token,
            state,
            events,
            result: subResult,
            error: subError,
            track,
            stop,
          },
        },
      ],
    });
    const store = TestBed.inject(RunStore);
    TestBed.tick();
    return store;
  }

  const runJob = (t: string, result: JobResult) => {
    token.set(t);
    state.set('running');
    events.set([ev(1, 'downloading'), ev(2, 'detrending')]);
    TestBed.tick();
    state.set('done');
    subResult.set(result);
    pResult.set(result);
    pLoading.set(false);
    TestBed.tick();
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('extracts by token, scores the same rows and restores the uploaded source', () => {
    const store = setup();
    store.confirm(star, uploadedCurve);
    store.startExtract();
    expect(extract).toHaveBeenCalledWith({ upload_token: uploadedCurve.token });
    runJob('job', features);
    predict.mockReturnValue(
      of({ predictions: [{ score: 0.9 }], cached: false }),
    );
    store.startScore();
    expect(analyze).not.toHaveBeenCalled();
    expect(predict).toHaveBeenCalledWith({ features: features.features });
    snapshot.mockReturnValue(of(view('done', { result: features })));
    store.restore();
    expect(store.upload()).toEqual(uploadedCurve);
    expect(store.score().result?.predictions).toEqual([{ score: 0.9 }]);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  describe('vetRequest', () => {
    const tess: Target = { ...star, catalog: 'TIC', catalog_id: '1' };
    const scored = (...labels: string[]) =>
      ({
        ...scores,
        model_run_id: 'run-1',
        features_hash: 'hash-1',
        predictions: labels.map((prediction) => ({ prediction })),
      }) as JobResult;
    const analysed = (
      target: Target,
      result: JobResult,
      { all = false, upload = null as typeof uploadedCurve | null } = {},
    ) => {
      const store = setup();
      store.confirm(target, upload);
      store.startExtract(all);
      runJob('e', features);
      if (upload) predict.mockReturnValue(of({ ...result, cached: false }));
      store.startScore();
      expect(store.vetRequest()).toBeNull();
      if (!upload) runJob('s', result);
      expect(store.score().status).toBe('done');
      return store;
    };

    it('names the scored analysis of a TESS star with a likely planet', () => {
      const store = analysed(tess, scored('UNLIKELY', 'POTENTIAL'), {
        all: true,
      });
      expect(store.vetRequest()).toEqual({
        ra_deg: 286.8,
        dec_deg: 49.3,
        mission: 'TESS',
        download_all: true,
        run_id: 'run-1',
        features_hash: 'hash-1',
      });
      expect(analyze).toHaveBeenLastCalledWith({
        ra_deg: 286.8,
        dec_deg: 49.3,
        mission: 'TESS',
        download_all: true,
      });
    });

    it.each([
      ['no likely planet', tess, scored('UNLIKELY'), null],
      ['a Kepler star', star, scored('POTENTIAL'), null],
      ['an uploaded curve', tess, scored('POTENTIAL'), uploadedCurve],
    ])('is empty for %s', (_, target, result, upload) => {
      expect(analysed(target, result, { upload }).vetRequest()).toBeNull();
    });
  });

  it('starts at select with no star', () => {
    const store = setup();
    expect(store.star()).toBeNull();
    expect(store.unlocked()).toBe('select');
  });

  it('confirm stores the star and clears both slices', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.confirm({ ...star, catalog_id: '2' });
    TestBed.tick();
    expect(store.star()?.catalog_id).toBe('2');
    expect(store.extract().status).toBe('idle');
    expect(store.extract().events).toEqual([]);
    expect(store.score().status).toBe('idle');
    expect(store.unlocked()).toBe('select');
    expect(reset).toHaveBeenCalled();
  });

  it('keeps Download locked until an extraction starts', () => {
    const store = setup();
    store.confirm(star);
    expect(store.unlocked()).toBe('select');
    store.startExtract();
    expect(store.unlocked()).toBe('download');
  });

  it('startExtract sends the star position with the mapped mission', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    expect(extract).toHaveBeenCalledWith(body);
    expect(store.extract().status).toBe('running');
  });

  it('startExtract adopts the star Shaula resolved', () => {
    const store = setup();
    store.confirm({ ...star, catalog: '', catalog_id: '' });
    store.startExtract(false, { ...star, catalog: 'TIC' });
    expect(store.star()?.catalog).toBe('TIC');
    expect(extract).toHaveBeenLastCalledWith({ ...body, mission: 'TESS' });
  });

  it('startExtract sends download_all and keeps it for the score run', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract(true);
    expect(extract).toHaveBeenLastCalledWith({ ...body, download_all: true });
    runJob('e', features);
    store.startScore();
    expect(analyze).toHaveBeenLastCalledWith({ ...body, download_all: true });
    store.startExtract();
    expect(extract).toHaveBeenLastCalledWith(body);
  });

  it('maps EPIC to K2, TIC to TESS and drops unknown catalogs', () => {
    const store = setup();
    store.confirm({ ...star, catalog: 'EPIC' });
    store.startExtract();
    store.confirm({ ...star, catalog: 'TIC' });
    store.startExtract();
    store.confirm({ ...star, catalog: 'Gaia' });
    store.startExtract();
    expect(extract.mock.calls.map((c) => c[0].mission)).toEqual([
      'K2',
      'TESS',
      undefined,
    ]);
    expect('mission' in extract.mock.calls[2][0]).toBe(false);
  });

  it('marks the download done once detrending is reached', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    token.set('e');
    state.set('running');
    events.set([ev(1, 'downloading', 'progress')]);
    TestBed.tick();
    expect(store.downloadDone()).toBe(false);
    events.set([ev(1, 'downloading', 'progress'), ev(2, 'detrending')]);
    TestBed.tick();
    expect(store.downloadDone()).toBe(true);
    expect(store.processDone()).toBe(false);
    expect(store.extract().token).toBe('e');
  });

  it('a done state copies events and result into extract', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    expect(store.extract().status).toBe('done');
    expect(store.extract().result).toBe(features);
    expect(store.extract().events.map((e) => e.seq)).toEqual([1, 2]);
    expect(store.extract().cached).toBe(false);
    expect(store.processDone()).toBe(true);
    expect(store.candidates()).toBe(3);
    expect(store.unlocked()).toBe('process');
  });

  it('a 200 done with no token marks extract cached and done', () => {
    const store = setup();
    store.confirm(star);
    extract.mockImplementation(() => {
      start();
      pResult.set(features);
      pLoading.set(false);
    });
    store.startExtract();
    TestBed.tick();
    expect(store.extract().status).toBe('done');
    expect(store.extract().cached).toBe(true);
    expect(store.extract().token).toBeNull();
    expect(store.downloadDone()).toBe(true);
    expect(store.unlocked()).toBe('process');
  });

  it('startScore sends the same body and unlocks score', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.startScore();
    TestBed.tick();
    expect(analyze).toHaveBeenCalledWith(body);
    expect(store.scoreStarted()).toBe(true);
    expect(store.unlocked()).toBe('score');
    runJob('s', scores);
    expect(store.scoreDone()).toBe(true);
    expect(store.score().result).toBe(scores);
  });

  it('a second job never overwrites the first slice', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.startScore();
    token.set('s');
    state.set('running');
    events.set([ev(1, 'predicting')]);
    TestBed.tick();
    expect(store.extract().token).toBe('e');
    expect(store.extract().result).toBe(features);
    expect(store.extract().events.map((e) => e.stage)).toEqual([
      'downloading',
      'detrending',
    ]);
    expect(store.score().events.map((e) => e.stage)).toEqual(['predicting']);
  });

  it('a failure sets the slice error and retry re-runs only that job', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.startScore();
    const error = new ApiRequestError(503, 'busy', 'busy');
    pError.set(error);
    pLoading.set(false);
    TestBed.tick();
    expect(store.score().status).toBe('failed');
    expect(store.score().error).toBe(error);
    expect(store.extract().status).toBe('done');
    store.retry();
    TestBed.tick();
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(store.score().status).toBe('running');
    expect(store.score().error).toBeNull();
  });

  it('a failed subscription fails the slice', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    token.set('e');
    state.set('failed');
    subError.set(new ApiRequestError(0, 'internal', 'boom'));
    TestBed.tick();
    expect(store.extract().status).toBe('failed');
    expect(store.extract().error?.message).toBe('boom');
  });

  it('persists the star and both tokens', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.startScore();
    token.set('s');
    TestBed.tick();
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toEqual({
      star,
      extractToken: 'e',
      scoreToken: 's',
      extractCached: false,
      downloadAll: false,
    });
  });

  it('restore fills both slices from snapshots', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ star, extractToken: 'e', scoreToken: 's' }),
    );
    const store = setup();
    snapshot.mockImplementation((t: string) =>
      of(
        t === 'e'
          ? view('done', { result: features })
          : view('running', {
              kind: 'analyze',
              milestones: [
                { seq: 1, stage: 'predicting', message: '', at: '' },
              ],
            }),
      ),
    );
    store.restore();
    TestBed.tick();
    expect(store.star()).toEqual(star);
    expect(store.extract().status).toBe('done');
    expect(store.extract().result).toBe(features);
    expect(store.extract().events.map((e) => [e.type, e.stage])).toEqual([
      ['state', 'downloading'],
      ['state', 'detrending'],
    ]);
    expect(store.score().status).toBe('running');
    expect(store.score().token).toBe('s');
    expect(track).toHaveBeenCalledWith('s');
    expect(track).toHaveBeenCalledTimes(1);
    expect(store.unlocked()).toBe('score');
    expect(store.score().events.map((e) => e.stage)).toEqual(['predicting']);
  });

  it('restore re-tracks an unfinished extract', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ star, extractToken: 'e', scoreToken: null }),
    );
    const store = setup();
    snapshot.mockReturnValue(of(view('running')));
    store.restore();
    TestBed.tick();
    expect(track).toHaveBeenCalledWith('e');
    expect(store.extract().status).toBe('running');
    expect(store.downloadDone()).toBe(true);
    state.set('done');
    subResult.set(features);
    TestBed.tick();
    expect(store.extract().status).toBe('done');
    expect(store.extract().events.map((e) => e.stage)).toEqual([
      'downloading',
      'detrending',
    ]);
  });

  it('a 404 snapshot clears storage and leaves the star null', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ star, extractToken: 'e', scoreToken: null }),
    );
    const store = setup();
    snapshot.mockReturnValue(
      throwError(() => new ApiRequestError(404, 'not_found', 'gone')),
    );
    store.restore();
    TestBed.tick();
    expect(store.star()).toBeNull();
    expect(store.extract().status).toBe('idle');
    expect(store.unlocked()).toBe('select');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('is ready only once restore has finished', () => {
    const store = setup();
    expect(store.ready()).toBe(false);
    store.restore();
    expect(store.ready()).toBe(true);
  });

  it('is ready after a confirm', () => {
    const store = setup();
    store.confirm(star);
    expect(store.ready()).toBe(true);
  });

  it('is ready after a restore that finds the run gone', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        star,
        extractToken: 'e',
        scoreToken: null,
        extractCached: false,
      }),
    );
    const store = setup();
    snapshot.mockReturnValue(
      throwError(() => new ApiRequestError(404, 'not_found', 'gone')),
    );
    store.restore();
    expect(store.ready()).toBe(true);
  });

  it('restore with nothing stored does nothing', () => {
    const store = setup();
    store.restore();
    expect(snapshot).not.toHaveBeenCalled();
    expect(store.star()).toBeNull();
  });

  it('reset clears the run and storage', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.reset();
    expect(store.star()).toBeNull();
    expect(store.extract().status).toBe('idle');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('still works when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const store = setup();
    store.restore();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    expect(store.extract().status).toBe('done');
    store.reset();
    expect(store.star()).toBeNull();
  });

  const save = (saved: object) =>
    localStorage.setItem(
      KEY,
      JSON.stringify({ star, extractToken: null, scoreToken: null, ...saved }),
    );

  it('a confirm while restore is pending ignores the late snapshots', () => {
    save({ extractToken: 'e' });
    const store = setup();
    const pending = new Subject<SubscriptionView>();
    snapshot.mockReturnValue(pending);
    store.restore();
    const other = { ...star, catalog_id: '2' };
    store.confirm(other);
    pending.next(view('running'));
    pending.complete();
    TestBed.tick();
    expect(store.star()).toEqual(other);
    expect(store.extract().status).toBe('idle');
    expect(track).not.toHaveBeenCalled();
  });

  it('a late 404 after a confirm does not wipe the new star', () => {
    save({ extractToken: 'e' });
    const store = setup();
    const pending = new Subject<SubscriptionView>();
    snapshot.mockReturnValue(pending);
    store.restore();
    store.confirm(star);
    pending.error(new ApiRequestError(404, 'not_found', 'gone'));
    TestBed.tick();
    expect(store.star()).toEqual(star);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '').star).toEqual(star);
  });

  it('persists a cached extract and re-runs it on restore', () => {
    const store = setup();
    store.confirm(star);
    extract.mockImplementation(() => {
      start();
      pResult.set(features);
      pLoading.set(false);
    });
    store.startExtract();
    TestBed.tick();
    expect(JSON.parse(localStorage.getItem(KEY) ?? '').extractCached).toBe(
      true,
    );
    TestBed.resetTestingModule();
    const restored = setup();
    extract.mockImplementation(() => {
      start();
      pResult.set(features);
      pLoading.set(false);
    });
    restored.restore();
    TestBed.tick();
    expect(snapshot).not.toHaveBeenCalled();
    expect(extract).toHaveBeenCalledWith(body);
    expect(restored.extract().status).toBe('done');
    expect(restored.extract().cached).toBe(true);
    expect(restored.unlocked()).toBe('process');
  });

  it('a cached restore stays unready until the re-run extract settles', () => {
    save({ extractCached: true });
    const store = setup();
    const unlockedWhenReady: string[] = [];
    extract.mockImplementation(start);
    store.restore();
    expect(store.ready()).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '').extractCached).toBe(
      true,
    );
    TestBed.tick();
    expect(store.ready()).toBe(false);
    pResult.set(features);
    pLoading.set(false);
    TestBed.tick();
    if (store.ready()) unlockedWhenReady.push(store.unlocked());
    expect(unlockedWhenReady).toEqual(['process']);
    expect(store.extract().status).toBe('done');
    expect(store.extract().result).toBe(features);
  });

  it('a cached restore becomes ready when the re-run extract fails', () => {
    save({ extractCached: true });
    const store = setup();
    extract.mockImplementation(start);
    store.restore();
    pError.set(new ApiRequestError(503, 'unavailable', 'down'));
    TestBed.tick();
    expect(store.ready()).toBe(true);
    expect(store.extract().status).toBe('failed');
  });

  it('a cached restore that turns into a real job is ready once tracked', () => {
    save({ extractCached: true });
    const store = setup();
    extract.mockImplementation(start);
    store.restore();
    token.set('e');
    state.set('running');
    TestBed.tick();
    expect(store.ready()).toBe(true);
    expect(store.extract().cached).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toMatchObject({
      extractToken: 'e',
      extractCached: false,
    });
  });

  it('startExtract resets a running score and drops its token', () => {
    const store = setup();
    store.confirm(star);
    store.startExtract();
    runJob('e', features);
    store.startScore();
    token.set('s');
    state.set('running');
    TestBed.tick();
    store.startExtract();
    TestBed.tick();
    expect(store.score().status).toBe('idle');
    expect(store.score().token).toBeNull();
    expect(store.unlocked()).toBe('download');
    expect(JSON.parse(localStorage.getItem(KEY) ?? '').scoreToken).toBeNull();
  });

  it('startScore does nothing until the extract is done', () => {
    const store = setup();
    store.confirm(star);
    store.startScore();
    store.startExtract();
    store.startScore();
    TestBed.tick();
    expect(analyze).not.toHaveBeenCalled();
    expect(store.score().status).toBe('idle');
  });

  it('retry re-runs the extract first when both slices failed', () => {
    save({ extractToken: 'e', scoreToken: 's' });
    const store = setup();
    snapshot.mockReturnValue(of(view('failed', { error: 'boom' })));
    store.restore();
    TestBed.tick();
    expect(store.extract().status).toBe('failed');
    expect(store.score().status).toBe('failed');
    store.retry();
    expect(extract).toHaveBeenCalledWith(body);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('a non-404 snapshot error fails the slice and is retryable', () => {
    save({ extractToken: 'e' });
    const store = setup();
    const error = new ApiRequestError(503, 'unavailable', 'down');
    snapshot.mockReturnValue(throwError(() => error));
    store.restore();
    TestBed.tick();
    expect(store.star()).toEqual(star);
    expect(store.extract().status).toBe('failed');
    expect(store.extract().error).toBe(error);
    store.retry();
    expect(extract).toHaveBeenCalledWith(body);
    expect(store.extract().status).toBe('running');
  });

  it('corrupt JSON in storage is cleared', () => {
    localStorage.setItem(KEY, '{not json');
    const store = setup();
    store.restore();
    expect(store.star()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('a 404 on the score token alone clears the run', () => {
    save({ extractToken: 'e', scoreToken: 's' });
    const store = setup();
    snapshot.mockImplementation((t: string) =>
      t === 'e'
        ? of(view('done', { result: features }))
        : throwError(() => new ApiRequestError(404, 'not_found', 'gone')),
    );
    store.restore();
    TestBed.tick();
    expect(store.star()).toBeNull();
    expect(store.extract().status).toBe('idle');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('a cached restore re-tracks an unfinished score after the extract', () => {
    save({ extractCached: true, scoreToken: 's' });
    const store = setup();
    snapshot.mockReturnValue(of(view('running', { kind: 'analyze' })));
    extract.mockImplementation(() => {
      start();
      pResult.set(features);
      pLoading.set(false);
    });
    store.restore();
    TestBed.tick();
    expect(store.extract().status).toBe('done');
    expect(track).toHaveBeenCalledWith('s');
    expect(store.score().status).toBe('running');
    expect(store.score().token).toBe('s');
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toMatchObject({
      scoreToken: 's',
      extractCached: true,
    });
  });
});
