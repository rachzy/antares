import { Component, computed, input } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideTriangleAlert } from '@ng-icons/lucide';
import type { VettedCandidate } from '../../api/api.types';
import { gaiaChecks, gaiaHeadline } from '../../utils/gaia';

@Component({
  imports: [NgIcon],
  providers: [provideIcons({ lucideTriangleAlert })],
  selector: 'an-gaia-answer',
  host: { class: 'block text-xs whitespace-normal' },
  template: `
    @let warning = candidate().answer === 'warning';
    <p
      class="flex items-start gap-1.5"
      [class]="warning ? 'text-warning' : 'text-muted-foreground'"
    >
      @if (warning) {
        <ng-icon
          name="lucideTriangleAlert"
          class="mt-0.5 shrink-0"
          aria-hidden="true"
        />
      }
      <span>{{ headline() }}</span>
    </p>
    <p
      class="text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-0.5"
      [class.pl-[18px]]="warning"
    >
      @for (check of checks(); track check.name) {
        <span [title]="check.reason">{{ check.name }}: {{ check.answer }}</span>
      }
    </p>
  `,
})
export class GaiaAnswer {
  readonly candidate = input.required<VettedCandidate>();
  protected readonly headline = computed(() => gaiaHeadline(this.candidate()));
  protected readonly checks = computed(() => gaiaChecks(this.candidate()));
}
