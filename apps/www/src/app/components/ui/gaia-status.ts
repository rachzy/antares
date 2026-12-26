import { Component, inject } from '@angular/core';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { GaiaStore } from '../../stores/gaia.store';

@Component({
  imports: [HlmButtonImports],
  selector: 'an-gaia-status',
  host: { class: 'text-muted-foreground block text-xs' },
  template: `
    <div role="status" class="flex flex-wrap items-center gap-2">
      @switch (gaia.phase()) {
        @case ('checking') {
          <p>
            Checking Gaia for signs of an impostor. A new star takes a minute or
            two.
          </p>
        }
        @case ('unavailable') {
          <p>
            The Gaia check is unavailable right now. The scores are not
            affected.
          </p>
          <button
            hlmBtn
            variant="secondary"
            size="sm"
            type="button"
            (click)="gaia.retry()"
          >
            Try again
          </button>
        }
        @case ('expired') {
          <p>
            This analysis is no longer saved, so Gaia was not checked. Extract
            the star again to check it.
          </p>
        }
      }
    </div>
    @if (gaia.phase() === 'done' && gaia.result()?.candidates?.length) {
      <p>
        A Gaia warning never changes the score. Many impostors show no sign in
        Gaia.
      </p>
      <p class="mt-1.5 text-[11px]">
        This work has made use of data from the European Space Agency (ESA)
        mission
        <a class="underline" href="https://www.cosmos.esa.int/gaia">Gaia</a>,
        processed by the Gaia Data Processing and Analysis Consortium (<a
          class="underline"
          href="https://www.cosmos.esa.int/web/gaia/dpac/consortium"
          >DPAC</a
        >). Funding for the DPAC has been provided by national institutions, in
        particular the institutions participating in the Gaia Multilateral
        Agreement.
      </p>
    }
  `,
})
export class GaiaStatus {
  protected readonly gaia = inject(GaiaStore);
}
