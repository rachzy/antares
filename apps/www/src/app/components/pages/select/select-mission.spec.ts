import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Component } from '@angular/core';
import { Select } from './select';

const sky = vi.hoisted(() => ({
  center: [0, 0] as [number, number],
  zoom: () => undefined as void,
}));

vi.mock('aladin-lite', () => ({
  default: {
    init: Promise.resolve(),
    aladin: () => ({
      getFov: () => [0.02, 0.01],
      getRaDec: () => sky.center,
      gotoObject: (_name: string, cb: { success: () => void }) => {
        sky.center = [10, 20];
        cb.success();
      },
      setFoV: vi.fn(),
      on: (_event: string, zoomed: () => void) => (sky.zoom = zoomed),
    }),
  },
}));

@Component({ template: '' })
class Blank {}

describe('Select, from a typed name to the extraction', () => {
  beforeEach(() => {
    localStorage.clear();
    sky.center = [0, 0];
    sky.zoom = () => undefined;
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'select', component: Select },
          { path: '**', component: Blank },
        ]),
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['TIC 291555748', 'TIC', 'TESS', 'TESS'],
    ['tic291555748', 'TIC', 'TESS', 'TESS'],
    ['TOI-700.01', 'TIC', 'TESS', 'TESS'],
    ['EPIC 201111557', 'EPIC', 'K2', 'K2'],
    ['EPIC-201111557.01', 'EPIC', 'K2', 'K2'],
    ['K2-18 b', 'EPIC', 'K2', 'K2'],
    ['K2 18 b', 'EPIC', 'K2', 'K2'],
    ['KIC 8120608', 'KIC', 'Kepler', 'Kepler'],
    ['Kepler-186', 'KIC', null, 'Kepler'],
    ['HAT-P-7', 'KIC', null, 'Kepler'],
  ])('%s', async (name, catalog, asked, mission) => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/select?star=${encodeURIComponent(name)}`);
    const http = TestBed.inject(HttpTestingController);
    const target = {
      catalog,
      catalog_id: '1',
      display_name: name,
      designation: `${catalog} 1`,
      ra_deg: 10,
      dec_deg: 20,
    };

    const info = http.expectOne((r) => r.url.endsWith('/targets/info'));
    expect(info.request.params.get('query')).toBe(name);
    expect(info.request.params.get('mission')).toBe(asked);
    info.flush({
      target,
      star: { aliases: [], planets: [], sources: ['SIMBAD'] },
    });
    await harness.fixture.whenStable();

    const extract = Array.from(
      harness.routeNativeElement?.querySelectorAll('button') ?? [],
    ).find((b) => b.textContent?.includes('Extract lightcurve features'));
    extract?.click();
    const resolve = http.expectOne((r) => r.url.endsWith('/targets/resolve'));
    expect(resolve.request.body).toEqual({ ra_deg: 10, dec_deg: 20, mission });
    resolve.flush(target);
    await harness.fixture.whenStable();

    const job = http.expectOne((r) => r.url.endsWith('/pipeline/extract'));
    expect(job.request.body).toEqual({ ra_deg: 10, dec_deg: 20, mission });
  });

  // The viewer loads on its own time, so the page is ready once it shows the star and takes a click.
  const confirmStar = async (
    harness: RouterTestingHarness,
    at: [number, number] = [10, 20],
  ) => {
    const button = await vi.waitFor(async () => {
      sky.zoom();
      await harness.fixture.whenStable();
      expect(sky.center).toEqual([10, 20]);
      const found = Array.from(
        harness.routeNativeElement?.querySelectorAll('button') ?? [],
      ).find((b) => b.textContent?.includes('Confirm star'));
      expect(found?.disabled).toBe(false);
      return found;
    });
    sky.center = at;
    button?.click();
    return TestBed.inject(HttpTestingController).expectOne((r) =>
      r.url.endsWith('/targets/info'),
    );
  };
  const both = {
    catalog: 'TIC',
    catalog_id: '424865156',
    display_name: 'HAT-P-7',
    designation: 'TIC 424865156',
    ra_deg: 10,
    dec_deg: 20,
  };

  it.each([
    ['TIC 424865156', 'TESS'],
    ['K2 18 b', 'K2'],
    ['HAT-P-7', null],
  ])('keeps the mission of %s through a sky search', async (name, mission) => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/select?q=${encodeURIComponent(name)}`);
    await harness.fixture.whenStable();
    const info = await confirmStar(harness);
    expect(info.request.params.get('ra_deg')).toBe('10');
    expect(info.request.params.get('mission')).toBe(mission);
  });

  it('extracts a TIC star found on the sky from TESS, also when it has a KIC number', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/select?q=TIC%20424865156');
    await harness.fixture.whenStable();
    const http = TestBed.inject(HttpTestingController);
    const info = await confirmStar(harness);
    const kic = { ...both, catalog: 'KIC', designation: 'KIC 10666592' };
    info.flush({
      target: info.request.params.get('mission') === 'TESS' ? both : kic,
      star: { aliases: [], planets: [], sources: ['SIMBAD'] },
    });
    await harness.fixture.whenStable();
    Array.from(harness.routeNativeElement?.querySelectorAll('button') ?? [])
      .find((b) => b.textContent?.includes('Extract lightcurve features'))
      ?.click();
    const resolve = http.expectOne((r) => r.url.endsWith('/targets/resolve'));
    expect(resolve.request.body.mission).toBe('TESS');
  });

  it('forgets the name once the view has moved to another star', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/select?q=TIC%20424865156');
    await harness.fixture.whenStable();
    const info = await confirmStar(harness, [10, 20.01]);
    expect(info.request.params.get('mission')).toBeNull();
  });

  it('keeps the mission when a star found by its typed name is confirmed again', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/select?star=TIC%20424865156');
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/targets/info'))
      .flush({
        target: both,
        star: { aliases: [], planets: [], sources: ['SIMBAD'] },
      });
    await harness.fixture.whenStable();
    const info = await confirmStar(harness);
    expect(info.request.params.get('mission')).toBe('TESS');
  });
});
