import { Component, model } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideGlobe, lucideKeyboard, lucideUpload } from '@ng-icons/lucide';

export type SelectMode = 'aladin' | 'manual' | 'upload';

@Component({
  selector: 'an-mode-switch',
  imports: [NgIcon],
  providers: [provideIcons({ lucideGlobe, lucideKeyboard, lucideUpload })],
  template: `
    <div
      role="group"
      aria-label="How to choose a star"
      class="bg-secondary border-border inline-flex gap-0.5 rounded-lg border p-[3px]"
    >
      <button
        type="button"
        data-mode="aladin"
        [attr.aria-pressed]="mode() === 'aladin'"
        [class]="buttonClass('aladin')"
        (click)="mode.set('aladin')"
      >
        <ng-icon class="max-sm:hidden!" name="lucideGlobe" size="16" />
        Aladin
      </button>
      <button
        type="button"
        data-mode="manual"
        [attr.aria-pressed]="mode() === 'manual'"
        [class]="buttonClass('manual')"
        (click)="mode.set('manual')"
      >
        <ng-icon class="max-sm:hidden!" name="lucideKeyboard" size="16" />
        Manual select
      </button>
      <button
        type="button"
        data-mode="upload"
        [attr.aria-pressed]="mode() === 'upload'"
        [class]="buttonClass('upload')"
        (click)="mode.set('upload')"
      >
        <ng-icon class="max-sm:hidden!" name="lucideUpload" size="16" />
        Upload
      </button>
    </div>
  `,
  host: { class: 'inline-block' },
})
export class ModeSwitch {
  readonly mode = model<SelectMode>('aladin');

  protected buttonClass(value: SelectMode): string {
    const base =
      'flex h-[34px] items-center gap-2 rounded-md whitespace-nowrap px-2.5 sm:px-3.5 text-sm font-medium transition-colors motion-reduce:transition-none';
    return this.mode() === value
      ? `${base} bg-primary text-primary-foreground`
      : `${base} text-muted-foreground hover:text-foreground`;
  }
}
