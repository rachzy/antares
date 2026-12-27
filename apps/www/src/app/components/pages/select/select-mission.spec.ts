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

vi.mock('aladin-lite', () => ({
  default: {
    init: Promise.resolve(),
    aladin: () => ({
      getFov: () => [60, 30],
      getRaDec: () => [0, 0],
      gotoObject: vi.fn(),
      setFoV: vi.fn(),
      on: vi.fn(),
    }),
  },
}));

@Component({ template: '' })
class Blank {}

describe('Select, from a typed name to the extraction', () => {
  beforeEach(() => {
    localStorage.clear();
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
    ['K2-18 b', 'EPIC', 'K2', 'K2'],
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
});
