import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { uploadedCurve } from '../../../../stories/fixtures';
import { HealthStore } from '../../../stores/health.store';
import { UploadClient, type UploadEvent } from '../../../api/upload-client';
import { UploadSelect, UploadSession } from './upload-select';

describe('UploadSelect', () => {
  const file = new File(['curve'], 'curve.fits');
  function setup(upload_bytes = 50_000_000) {
    const events = new Subject<UploadEvent>();
    const send = vi.fn(() => events);
    const remove = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        UploadSession,
        { provide: UploadClient, useValue: { send, remove } },
        {
          provide: HealthStore,
          useValue: { health: () => ({ upload_bytes }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(UploadSelect);
    const component = fixture.componentInstance;
    const ready = vi.fn();
    component.ready.subscribe(ready);
    fixture.detectChanges();
    return { fixture, component, ready, events, send, remove };
  }
  it('rejects wrong type, empty, multiple and oversized files locally', () => {
    const { component, send } = setup();
    for (const input of [
      [new File(['x'], 'curve.csv')],
      [new File([], 'curve.fits')],
      [file, file],
      [{ name: 'large.fits', size: 50000001 } as File],
    ]) {
      component.choose(input);
      expect(component.state().error).toBeTruthy();
    }
    expect(send).not.toHaveBeenCalled();
  });
  it('uses the configured server limit for both hint and preflight', () => {
    const { component, fixture, send } = setup(4);
    component.choose([file]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('4 bytes');
    expect(send).not.toHaveBeenCalled();
  });
  it('cancels validation without accepting a late result', () => {
    const { component, events, ready, fixture } = setup();
    component.choose([file]);
    events.next({ kind: 'validating', step: 3 });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Check 3 of 5');
    component.cancel();
    events.next({ kind: 'ready', curve: uploadedCurve });
    expect(ready).not.toHaveBeenCalled();
    expect(events.observed).toBe(false);
  });
  it('reports the failed check and no star', () => {
    const { component, events, ready } = setup();
    component.choose([file]);
    events.next({ kind: 'rejected', step: 5, code: 'identity' });
    expect(component.state()).toMatchObject({ phase: 'rejected', step: 5 });
    expect(ready).not.toHaveBeenCalled();
  });
  it('waits for the tab to reopen and keeps the spinner through handoff', () => {
    const { component, fixture, events, ready, remove } = setup();
    component.choose([file]);
    events.next({ kind: 'validating', step: 5 });
    fixture.destroy();
    events.next({ kind: 'ready', curve: uploadedCurve });
    events.complete();
    expect(ready).not.toHaveBeenCalled();
    const reopened = TestBed.createComponent(UploadSelect);
    reopened.componentInstance.ready.subscribe(ready);
    reopened.detectChanges();
    expect(ready).toHaveBeenCalledExactlyOnceWith(uploadedCurve);
    expect(reopened.nativeElement.textContent).toContain('Opening star');
    expect(reopened.nativeElement.textContent).not.toContain('Choose file');
    expect(reopened.nativeElement.querySelector('.animate-spin')).toBeTruthy();
    reopened.destroy();
    expect(remove).not.toHaveBeenCalled();
    expect(component.state().phase).toBe('empty');
  });

  it('asks for the file again if the background result expired', () => {
    const { component, fixture, events, ready } = setup();
    component.choose([file]);
    events.next({
      kind: 'ready',
      curve: { ...uploadedCurve, expires_at: '2000-01-01T00:00:00Z' },
    });
    fixture.detectChanges();
    expect(ready).not.toHaveBeenCalled();
    expect(component.state().error).toContain('expired');
  });

  it('revokes a completed background file if the page is left without using it', () => {
    const { component, fixture, events, remove } = setup();
    component.choose([file]);
    fixture.destroy();
    events.next({ kind: 'ready', curve: uploadedCurve });
    TestBed.resetTestingModule();
    expect(remove).toHaveBeenCalledExactlyOnceWith(uploadedCurve.token);
  });

  it.each([1, 2, 3, 4, 5])('only offers help on failed check %i', (step) => {
    const { fixture, component, events } = setup();
    component.choose([file]);
    events.next({ kind: 'rejected', step, code: 'fits' });
    fixture.detectChanges();
    const rows = fixture.nativeElement.querySelectorAll(
      'li',
    ) as NodeListOf<HTMLElement>;
    expect(rows.length).toBe(5);
    rows.forEach((row, i) =>
      expect(!!row.querySelector('button[aria-label^="Help for"]')).toBe(
        i + 1 === step,
      ),
    );
  });

  it('restarts an interrupted upload from the same file', () => {
    const { component, fixture, send, events } = setup();
    component.choose([file]);
    events.error(0);
    fixture.detectChanges();
    const retry = Array.from(
      fixture.nativeElement.querySelectorAll(
        'button',
      ) as NodeListOf<HTMLButtonElement>,
    ).find((b) => b.textContent?.includes('Try again'));
    retry?.click();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(file);
  });
});
