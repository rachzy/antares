import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { ApiRequestError, ApiService } from '../api/api.service';
import type { VetRequest, VetResult, VetView } from '../api/api.types';
import { GaiaStore } from './gaia.store';
import { RunStore } from './run.store';

const request: VetRequest = {
  ra_deg: 10,
  dec_deg: 20,
  mission: 'TESS',
  run_id: 'run-1',
};
const result = { cached: false, candidates: [] } as unknown as VetResult;
const queued = { status: 'queued', token: 'tok', position: 1 };
const view = (state: VetView['state'], extra: Partial<VetView> = {}) =>
  of({ kind: 'vet', state, milestones: [], last_seq: 1, ...extra } as VetView);
const failure = (status: number, code: ApiRequestError['code']) =>
  throwError(() => new ApiRequestError(status, code, 'x'));

describe('GaiaStore', () => {
  const vetRequest = signal<VetRequest | null>(null);
  const vet = vi.fn();
  const vetStatus = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vetRequest.set(null);
    vet.mockReset();
    vetStatus.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: { vet, vetStatus } },
        { provide: RunStore, useValue: { vetRequest } },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  const setup = (body: VetRequest | null = request) => {
    vetRequest.set(body);
    const store = TestBed.inject(GaiaStore);
    TestBed.tick();
    return store;
  };

  it('asks nothing while there is nothing to check', () => {
    const store = setup(null);
    expect(vet).not.toHaveBeenCalled();
    expect(store.phase()).toBe('idle');
  });

  it('shows saved answers at once', () => {
    vet.mockReturnValue(of({ status: 'done', result }));
    const store = setup();
    expect(vet).toHaveBeenCalledExactlyOnceWith(request);
    expect(store.phase()).toBe('done');
    expect(store.result()).toBe(result);
  });

  it('polls a queued check until it is done, then stops', async () => {
    vet.mockReturnValue(of(queued));
    vetStatus.mockReturnValue(view('running'));
    const store = setup();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.phase()).toBe('checking');
    vetStatus.mockReturnValue(view('done', { result }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(vetStatus).toHaveBeenCalledWith('tok');
    expect(store.phase()).toBe('done');
    expect(store.result()).toBe(result);
    const calls = vetStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vetStatus).toHaveBeenCalledTimes(calls);
  });

  it.each(['failed', 'dropped'] as const)(
    'is unavailable, never an answer, when the job is %s',
    async (state) => {
      vet.mockReturnValue(of(queued));
      vetStatus.mockReturnValue(view(state, { error: 'x' }));
      const store = setup();
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.phase()).toBe('unavailable');
      expect(store.result()).toBeNull();
    },
  );

  it('survives a dropped connection but gives up after repeated failures', async () => {
    vet.mockReturnValue(of(queued));
    vetStatus.mockReturnValueOnce(failure(0, 'unavailable'));
    vetStatus.mockReturnValueOnce(view('running'));
    const store = setup();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.phase()).toBe('checking');
    vetStatus.mockReturnValue(failure(0, 'unavailable'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.phase()).toBe('unavailable');
  });

  it('can be retried when Lesath is down', () => {
    vet.mockReturnValueOnce(failure(503, 'unavailable'));
    const store = setup();
    expect(store.phase()).toBe('unavailable');
    vet.mockReturnValue(of({ status: 'done', result }));
    store.retry();
    expect(vet).toHaveBeenCalledTimes(2);
    expect(store.phase()).toBe('done');
  });

  it('says so when the analysis is no longer saved', () => {
    vet.mockReturnValue(failure(404, 'not_found'));
    expect(setup().phase()).toBe('expired');
  });

  it('forgets the last star and stops its polling when another is chosen', async () => {
    vet.mockReturnValue(of(queued));
    vetStatus.mockReturnValue(view('running'));
    const store = setup();
    await vi.advanceTimersByTimeAsync(5000);
    vetRequest.set(null);
    TestBed.tick();
    const calls = vetStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(vetStatus).toHaveBeenCalledTimes(calls);
    expect(store.phase()).toBe('idle');
  });
});
