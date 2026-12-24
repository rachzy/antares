import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { API_BASE_URL } from './api.config';
import { API_ROUTES } from './api.routes';
import type { Mission, Target } from './api.types';

export interface UploadSummary {
  target: Target;
  mission: Mission;
  observation: string;
  span_days: number;
  points: number;
  expires_at: string;
}

export interface UploadedCurve extends UploadSummary {
  token: string;
  name: string;
  size: number;
}

export type UploadEvent =
  | { kind: 'uploading'; loaded: number }
  | { kind: 'validating'; step: number }
  | { kind: 'rejected'; step: number; code: string }
  | { kind: 'ready'; curve: UploadedCurve };

interface Check {
  step: number;
  error?: string;
  upload_token?: string;
  ready?: UploadSummary;
}

@Injectable({ providedIn: 'root' })
export class UploadClient {
  private readonly base = inject(API_BASE_URL);
  pending: UploadedCurve | null = null;

  remove(token: string) {
    void fetch(this.base + API_ROUTES.removeUpload, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_token: token }),
      keepalive: true,
    }).catch(() => undefined);
  }

  // Angular's Fetch backend does not expose upload byte counts.
  send(file: File) {
    return new Observable<UploadEvent>((subscriber) => {
      const xhr = new XMLHttpRequest();
      let offset = 0,
        token = '',
        completed = false,
        expected = 0;
      xhr.open('POST', this.base + API_ROUTES.upload);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.timeout = 400000;
      xhr.upload.onprogress = (e) =>
        subscriber.next({ kind: 'uploading', loaded: e.loaded });
      xhr.upload.onload = () =>
        subscriber.next({ kind: 'validating', step: 1 });
      const fail = () => subscriber.error(xhr.status);
      let terminal = false;
      let nextDisplay = 0;
      const interval = window.matchMedia?.('(prefers-reduced-motion: reduce)')
        .matches
        ? 0
        : 200;
      const timers: ReturnType<typeof setTimeout>[] = [];
      const display = (event: Check) => {
        if (event.error) {
          subscriber.next({
            kind: 'rejected',
            code: event.error,
            step: event.step,
          });
          subscriber.complete();
        } else if (event.step === 5 && event.ready) {
          completed = true;
          subscriber.next({
            kind: 'ready',
            curve: {
              ...event.ready,
              token,
              name: file.name,
              size: file.size,
            },
          });
          subscriber.complete();
        } else if (event.step < 5) {
          subscriber.next({ kind: 'validating', step: event.step + 1 });
        }
      };
      const read = () => {
        if (xhr.status !== 200) return;
        const lines = xhr.responseText.slice(offset).split('\n');
        lines.pop();
        for (const line of lines) {
          if (subscriber.closed || terminal) return;
          offset += line.length + 1;
          let event: Check;
          try {
            event = JSON.parse(line);
          } catch {
            return fail();
          }
          if (event.step !== expected++) return fail();
          if (event.upload_token) token = event.upload_token;
          if (!token) return fail();
          if (event.step === 0) continue;
          terminal = !!event.error || (event.step === 5 && !!event.ready);
          // Several real checks can arrive in a single network read.
          const now = performance.now();
          const wait = Math.max(0, nextDisplay - now);
          nextDisplay = now + wait + interval;
          if (wait) timers.push(setTimeout(() => display(event), wait));
          else display(event);
        }
      };
      xhr.onprogress = read;
      xhr.onload = () => {
        read();
        if (!subscriber.closed && !terminal) fail();
      };
      xhr.onerror = fail;
      xhr.ontimeout = fail;
      xhr.send(file);
      return () => {
        timers.forEach(clearTimeout);
        xhr.abort();
        if (token && !completed) this.remove(token);
      };
    });
  }
}
