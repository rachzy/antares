import { TestBed } from '@angular/core/testing';
import { UploadClient, type UploadEvent } from './upload-client';
import { uploadedCurve } from '../../stories/fixtures';

class Request {
  status = 200;
  upload = {};
  responseText = '';
  open = vi.fn();
  setRequestHeader = vi.fn();
  abort = vi.fn();
  send = vi.fn();
  onprogress = vi.fn();
  onload = vi.fn();
}
describe('UploadClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  function setup() {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const xhr = new Request();
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        constructor() {
          return xhr;
        }
      },
    );
    const client = TestBed.inject(UploadClient);
    const remove = vi
      .spyOn(client, 'remove')
      .mockImplementation(() => undefined);
    const received: UploadEvent[] = [];
    const error = vi.fn();
    const subscription = client
      .send(new File(['x'], 'test.fits'))
      .subscribe({ next: (e) => received.push(e), error });
    xhr.responseText = '{"step":0,"upload_token":"private"}\n{"step":';
    xhr.onprogress();
    return { xhr, received, error, subscription, remove };
  }
  it('preserves split lines and displays batched checks in order', () => {
    const { xhr, received, error, remove } = setup();
    xhr.responseText +=
      '1}\n{"step":2}\n{"step":3}\n{"step":4}\n' +
      JSON.stringify({ step: 5, ready: uploadedCurve }) +
      '\n';
    xhr.onload();
    expect(received).toEqual([{ kind: 'validating', step: 2 }]);
    vi.runAllTimers();
    expect(
      received.map((e) => (e.kind === 'validating' ? e.step : e.kind)),
    ).toEqual([2, 3, 4, 5, 'ready']);
    expect(error).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it('revokes a token on cancel and ignores pending checks', () => {
    const { xhr, subscription, received, remove } = setup();
    xhr.responseText += '1}\n{"step":2}\n';
    xhr.onprogress();
    subscription.unsubscribe();
    vi.runAllTimers();
    expect(received).toHaveLength(1);
    expect(remove).toHaveBeenCalledWith('private');
  });
  it('discards incomplete validation', () => {
    const { xhr, error, remove } = setup();
    xhr.onload();
    expect(error).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith('private');
  });
});
