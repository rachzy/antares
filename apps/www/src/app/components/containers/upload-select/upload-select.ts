import {
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  DestroyRef,
} from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideFile,
  lucideCheck,
  lucideCircle,
  lucideLoader2,
  lucideCircleX,
  lucideUpload,
  lucideX,
} from '@ng-icons/lucide';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmProgressImports } from '@spartan-ng/helm/progress';
import { Subscription } from 'rxjs';
import { HealthStore } from '../../../stores/health.store';
import { UploadClient, type UploadedCurve } from '../../../api/upload-client';

const icons = provideIcons({
  lucideFile,
  lucideCheck,
  lucideCircle,
  lucideLoader2,
  lucideCircleX,
  lucideUpload,
  lucideX,
});
export const mb = (bytes: number) => (bytes / 1000000).toFixed(1);
function fileLimit(bytes: number) {
  return bytes % 1_000_000 === 0
    ? bytes / 1_000_000 + ' MB'
    : bytes.toLocaleString('en-US') + ' bytes';
}
export interface UploadState {
  phase: 'empty' | 'drag' | 'uploading' | 'validating' | 'failed' | 'rejected';
  name?: string;
  size?: number;
  loaded?: number;
  step?: number;
  error?: string;
}
export const uploadErrors: Record<string, string> = {
  fits: 'This file could not be opened as FITS. Choose an uncompressed .fits file.',
  pixels:
    'It looks like a target pixel file, which holds images instead of a light curve. Upload the light curve ending in _llc.fits or _lc.fits for the same star.',
  table:
    'No supported light curve table was found. Choose an original light curve from MAST.',
  columns:
    'The time or flux column could not be read. Choose a light curve with time in days and numeric flux.',
  coverage:
    'The transit search needs at least 50 usable points and enough time to find repeated dips. Choose a longer Kepler, K2 or TESS light curve.',
  identity:
    'It doesn’t say which star it shows or which mission observed it. Upload the original file from MAST, or find the star in Aladin.',
};

@Component({
  selector: 'an-upload-panel',
  imports: [NgIcon, HlmButtonImports, HlmProgressImports],
  providers: [icons],
  templateUrl: './upload-panel.html',
  host: { class: 'flex w-full min-w-0 flex-col gap-4 text-left' },
})
export class UploadPanel {
  readonly home = input(false);
  readonly state = input.required<UploadState>();
  readonly limit = input(50_000_000);
  protected readonly limitLabel = computed(() => fileLimit(this.limit()));
  readonly choose = output<File[]>();
  readonly cancelled = output<void>();
  readonly retry = output<void>();
  readonly dragging = output<boolean>();
  protected readonly mb = mb;
  protected readonly checks = [
    'File opens as FITS',
    'Light curve table found',
    'Time and flux columns readable',
    'Enough data to search for transits',
    'Star and mission identified',
  ];
  protected readonly percent = computed(() => {
    const s = this.state();
    return s.step
      ? (s.step - 1) * 20
      : Math.min(100, Math.round((100 * (s.loaded ?? 0)) / (s.size || 1)));
  });
  protected drop(event: DragEvent) {
    event.preventDefault();
    this.choose.emit(Array.from(event.dataTransfer?.files ?? []));
  }
  protected pick(input: HTMLInputElement) {
    if (input.files?.length) this.choose.emit(Array.from(input.files));
    input.value = '';
  }
}

@Component({
  selector: 'an-upload-select',
  imports: [UploadPanel],
  template: `<an-upload-panel
    [home]="home()"
    [limit]="limit()"
    [state]="state()"
    (dragging)="drag($event)"
    (choose)="choose($event)"
    (retry)="retry()"
    (cancelled)="cancel()"
  />`,
  host: { class: 'block w-full min-w-0' },
})
export class UploadSelect {
  private readonly client = inject(UploadClient);
  private readonly health = inject(HealthStore);
  protected readonly limit = computed(
    () => this.health.health()?.upload_bytes ?? 50_000_000,
  );
  private request?: Subscription;
  private file?: File;
  readonly home = input(false);
  readonly ready = output<UploadedCurve>();
  readonly state = signal<UploadState>({ phase: 'empty' });
  constructor() {
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }
  protected drag(active: boolean) {
    this.state.update((s) => ({ ...s, phase: active ? 'drag' : 'empty' }));
  }
  cancel() {
    this.request?.unsubscribe();
    this.file = undefined;
    this.state.set({ phase: 'empty' });
  }
  protected retry() {
    if (this.file) this.choose([this.file]);
  }
  choose(files: File[]) {
    this.cancel();
    const file = files[0];
    const invalid = (error: string) =>
      this.state.set({ phase: 'empty', error });
    if (files.length !== 1) return invalid('Choose one file at a time.');
    if (!/\.fits$/i.test(file.name))
      return invalid(
        file.name + ' is not a FITS file. Choose a file ending in .fits.',
      );
    if (file.size > this.limit())
      return invalid(
        'This file is too large. Choose a file up to ' +
          fileLimit(this.limit()) +
          '.',
      );
    if (!file.size) return invalid('This file is empty. Choose another file.');
    this.file = file;
    const base = { name: file.name, size: file.size };
    this.state.set({ ...base, phase: 'uploading', loaded: 0 });
    this.request = this.client.send(file).subscribe({
      next: (event) => {
        switch (event.kind) {
          case 'uploading':
            this.state.set({
              ...base,
              phase: event.kind,
              loaded: event.loaded,
            });
            break;
          case 'validating':
            this.state.set({ ...base, phase: event.kind, step: event.step });
            break;
          case 'rejected':
            this.state.set({
              ...base,
              phase: event.kind,
              step: event.step,
              error: uploadErrors[event.code] ?? uploadErrors['fits'],
            });
            break;
          case 'ready':
            this.cancel();
            this.ready.emit(event.curve);
            break;
        }
      },
      error: (status: number) => {
        if (status === 413)
          return invalid(
            'This file exceeds the server upload limit. Choose a smaller file.',
          );
        const previous = this.state();
        this.state.set({
          ...base,
          phase: 'failed',
          loaded: previous.step ? file.size : previous.loaded,
          error:
            status >= 500 || previous.step
              ? 'Validation is unavailable. Try again in a moment.'
              : 'The connection dropped. Trying again starts the upload from the beginning.',
        });
      },
    });
  }
}

@Component({
  selector: 'an-upload-summary',
  imports: [NgIcon, HlmButtonImports],
  providers: [icons],
  template: ` @let file = curve();
    <h3 class="text-sm font-medium">Your light curve</h3>
    <div
      class="border-border bg-secondary flex items-center gap-3 rounded-lg border p-3"
    >
      <ng-icon
        name="lucideFile"
        class="text-muted-foreground shrink-0"
        size="18"
      />
      <div class="min-w-0 flex-1">
        <p class="truncate font-mono text-xs" [title]="file.name">
          {{ file.name }}
        </p>
        <p class="text-muted-foreground mt-0.5 text-xs tabular-nums">
          {{ mb(file.size) }} MB · all checks passed
        </p>
      </div>
      <button
        hlmBtn
        variant="ghost"
        size="icon"
        type="button"
        [disabled]="busy()"
        aria-label="Remove file"
        (click)="remove.emit()"
      >
        <ng-icon name="lucideX" />
      </button>
    </div>
    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      <dt class="text-muted-foreground">Mission</dt>
      <dd class="text-right">
        {{ file.mission }}{{ file.observation ? ', ' + file.observation : '' }}
      </dd>
      <dt class="text-muted-foreground">Time span</dt>
      <dd class="text-right font-mono">{{ file.span_days.toFixed(1) }} d</dd>
      <dt class="text-muted-foreground">Data points</dt>
      <dd class="text-right font-mono">
        {{ file.points.toLocaleString('en-US') }}
      </dd>
    </dl>`,
  host: { class: 'flex min-w-0 flex-col gap-2' },
})
export class UploadSummaryView {
  readonly curve = input.required<UploadedCurve>();
  readonly busy = input(false);
  readonly remove = output<void>();
  protected readonly mb = mb;
}
