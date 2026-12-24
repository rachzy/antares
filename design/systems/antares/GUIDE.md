# Antares UI guide for designers

How Antares looks and behaves today, and how to draw it on the Paseo Design canvas. It is a map, not the authority: when it disagrees with `apps/www/src` or `libs/ui`, the code wins and this file gets fixed.

## Drawing with the kit

Files in `design/systems/antares/`:

- `antares.css`: generated from `apps/www/src/styles.css`, with the app's fonts and every Tailwind class used in the app, `libs/ui` and `design/`. Git-ignored, so a fresh checkout does not have it. Never edit it. Run `node design/systems/antares/build.mjs` (needs `npm install`) at the start of a session, after writing pages (new classes only exist after a build) and whenever the app's styles changed.
- `build.mjs icon <name>...`: prints the app's icons (`lucideStar`, `faSolidCopy`) as inline `<ng-icon>` markup.
- `sky.svg`: static stand-in for the Aladin sky viewer, which needs the network and cannot run on the canvas. Use `<img src="../systems/antares/sky.svg" alt="" class="absolute inset-0 size-full object-cover" />` inside a positioned box.

Page skeleton (`design/<slug>/<artboard>.html`):

```html
<!doctype html>
<html lang="en" class="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Select · Current</title>
    <link rel="stylesheet" href="../systems/antares/antares.css" />
    <link rel="stylesheet" href="tweaks.css" />
  </head>
  <body>
    <div class="bg-background text-foreground flex h-dvh flex-col md:flex-row">
      <!-- sidebar -->
      <main class="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><!-- page --></main>
    </div>
  </body>
</html>
```

Porting an Angular template:

- Copy the markup and its class strings verbatim. Resolve `@if`, `@for` and bindings for the state being drawn.
- Angular host classes matter: each component's `host: { class }` goes on a wrapper element, or the layout breaks.
- `hlm*` directives add classes at runtime. Copy them from `libs/ui/<component>/src/lib/*.ts` (`hlmBtn`: `buttonVariants` base + variant + size) along with the `data-slot`, `data-variant` and state attributes that the classes select on. Classes passed by the page override conflicting ones (tailwind-merge), so drop the losers.
- Active tab triggers need `data-active`; the tab root needs `group/tabs` and `data-orientation="horizontal"`; the list needs `data-variant="default"`.
- Fixture data for realistic content: `apps/www/src/stories/fixtures.ts` (Kepler-1, KIC 11446443).
- Fixed-height screens (everything in the shell) need a `height` in `design.json`: 1440x900 desktop, 390x844 mobile.

Checking a page against the app: the Playwright MCP has no browser on Henrique's Mac, so use the installed Chrome. It works for artboards (`file://` path) and for the running app (`npm run dev:www`, port 4200) or Storybook (`npm run storybook`, port 6006). Stop servers you started.

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --hide-scrollbars \
  --user-data-dir="$(mktemp -d)" --window-size=1440,900 --virtual-time-budget=15000 \
  --screenshot=/tmp/current.png "file://$PWD/design/<slug>/current.html"
```

With `--dump-dom <url>` in place of `--screenshot`, it prints the app's rendered HTML, with all runtime classes resolved: the quickest exact start for a Current artboard. Drop scripts and swap the sky viewer for `sky.svg`.

## Visual language

- Dark only in practice: `<html class="dark">` is hardcoded. Light tokens exist in `styles.css` but no control switches to them.
- Warm black with one orange accent. Use token classes, never raw values:

| Token | Dark value | Use |
| --- | --- | --- |
| `background` | `#0b0a09` | page |
| `card`, `popover`, `sidebar` | `#16130f` | panels |
| `muted`, `secondary` | `#1d1812` | tracks, chips, segmented controls |
| `accent` | `#241c14` | hover, active nav item, service tags |
| `foreground` | `#f2ede6` | text |
| `muted-foreground` | `#948d84` | labels, hints, secondary text |
| `primary`, `ring`, `chart-1` | `#f54900` | primary action, current item, positive result, focus |
| `primary-foreground` | `#0b0a09` | text on orange |
| `border` / `input` | foreground at 10% / 14% | hairlines / field borders |
| `destructive`, `success`, `warning` | see `styles.css` | errors, copied check and success toasts, busy toasts |

- Orange is scarce: one primary action per area, the current step, POTENTIAL, the value a decision used. Confirmed planets are the one green chip (`green-400`).
- Type: Fraunces (`font-serif`, 600) for the wordmark, page titles and star names. Inter for everything else. IBM Plex Mono (`font-mono`, usually `tabular-nums`) for data: coordinates, IDs, tokens, periods, logs, code, endpoints.
- Sizes: page title `text-4xl`, welcome title `text-5xl sm:text-6xl`, panel title `text-2xl`, body `text-sm`, hints `text-xs`, tags `text-[11px]`. Eyebrows are `text-xs tracking-[0.12em] uppercase` in muted.
- Shape: `--radius` 0.625rem. Buttons and fields `rounded-lg`, panels `rounded-xl` or `rounded-[10px]`, floating cards `rounded-2xl`, pills `rounded-full`. Flat panels with hairline borders; `shadow-xl` only on floating cards.
- Over the sky, surfaces are translucent and blurred: `bg-card/85` or `/90` with `backdrop-blur-md` or `-sm`.
- Density: buttons 32px (`h-8`), sidebar rows 44px (`min-h-11`), pipeline pages `p-4` with `gap-3`/`gap-4`, document pages `max-w-5xl`, `p-6 md:p-10`.
- Icons: lucide outline, 14 to 22px. Copy button uses Font Awesome solid.
- Motion: 200 to 300ms ease; `an-expand`/`an-collapse` for sidebar groups, `an-pop` for an unlocked step. Always with a `motion-reduce` fallback.
- Copy: short, plain, sentence case, no exclamation marks. Say what happened and what to do next ("Zoom in until a single star sits inside the ring.").

## Shell and navigation

Sources: `pages/shell/shell.ts`, `ui/sidebar.html`, `ui/sidebar.ts`.

- From `md`: fixed 248px sidebar (`md:w-62`) on the left, scrolling `main` on the right. Below `md`: top bar with the wordmark and a menu button that opens the nav (max 70dvh); it closes on navigation.
- Three sections: Sky (`/`), Classification Model (`/model/...`), API (`/api`). The active one has the accent background and a 3px orange bar at the left; its chevron turns and its children expand.
- Sky holds the pipeline: Select, Download, Process, Score. States: `current` (orange outlined icon, accent row), `open` (orange icon and popped open lock), `done` (muted, check), `locked` (muted, lock, tooltip "Locked until the previous step finishes", not clickable).
- Sidebar foot: job token badge with a copy button once a job has a token, and a Reset icon button once a star is confirmed. Reset clears the run and goes to `/select`.

## Pages

All paths below are under `apps/www/src/app/components/`.

**Welcome `/`** (`pages/welcome`): inert full-bleed sky under a `bg-background/55` veil, with a centered floating card: wordmark, lede, mode switch (Aladin | Manual select), then either star search with Kepler suggestions, "Try" example pills and "Look closer", or the manual form. Aladin search opens `/select?q=...`. Manual lookup waits on the spinner here and opens `/select` only once the star is found; errors are toasts.

**Select `/select`** (`pages/select`, `containers/sky-viewer`, `containers/star-details`, `containers/manual-select`):
- Without a star: toolbar (mode switch and search) above the full-size sky with an orange center reticle. "Confirm star" floats at the bottom center, disabled with a zoom hint until the view is 0.05° or narrower; spinner while resolving.
- With a star: a card one third wide appears on the left with name and designation, coordinates, details (chips, facts, known planets, sources; loading, failed and empty texts), SIMBAD link, Mission (Auto, Kepler, TESS), Observations select, and "Extract lightcurve features" pinned at the bottom.
- Manual mode veils the sky and shows a centered "Enter a star" card: name or catalog ID, or RA and Dec (decimal or sexagesimal), inline validation errors. A hit returns to Aladin mode, centered on the star, with a success toast.
- Picking a new star while a job runs opens the "Replace the star?" dialog.

**Download `/download`** (`pages/download`, `ui/job-log`): a full-height black mono log with timestamps, a blinking cursor while running, red error lines and an orange `done:` line; "Establishing connection to Shaula..." before the first event; "loaded from cache" alone for a cached job. Footer: matched catalog at left, "Continue to processing" when done. On failure: message, Change selection, Retry. TESScut runs are labelled experimental, extraction only.

**Process `/process`** (`pages/process`, `ui/features-preview`): the same log from the detrending stage on, then the extracted features table (mono, sticky header, scrolls both ways). Footer: "Download extracted features" (outline, CSV) and "Score candidates" (primary, tooltip). No candidates disables both and says "No candidates found". TESScut results show a caveat and no scoring button.

**Score `/score`** (`pages/score`, `ui/score-ranking`, `ui/score-matrix`, `ui/score-details`, `ui/system-preview`): log on top, shrinking to 128px when results arrive. Below, two panes side by side from `lg`, stacked under it:
- Tabs Ranking (probability bar with a white threshold tick and a POTENTIAL or UNLIKELY tag), Model matrix (orange heat cells, the decision model in bold), Scoring details (chips, decision table, per-model bars, features with Show all), plus "Re-run scoring".
- System preview: 3D orbits on black, Play/Pause, Reset view, Transit view, True scale, Habitable zone, Include unlikely. It collapses to a 44px strip; maximized, it turns the tabs into a strip instead. Selecting a ranking row follows that planet, and the reverse.
- Other states: idle (centered "Score candidates"), running, failed (Retry), no candidates scored.

**Hyperparameters `/model/hyperparameters`** (`pages/model`): eyebrow, serif title, lede, run picker, four stat cards, two-column learner cards with key/value tables; the selected learner has an orange border and a Selected chip.

**Dataset `/model/dataset`** (`pages/model`): the same header and run picker plus a model switch, three stat cards, stacked label bar with legend, 2x2 confusion matrix (correct cells orange tinted, wrong ones dashed), precision and recall. Both model pages have "No model has been trained yet." and loading states.

**API `/api`** (`pages/api`): serif title, lede, base URL with links to Swagger UI and `openapi.yaml`, numbered step cards with code blocks, endpoint table with service tags.

## Behavior to preserve

- Steps unlock in order; done steps stay viewable; a locked URL redirects to the furthest unlocked step. A refresh restores the run.
- API errors are toasts at the bottom right (`rounded-2xl`, tinted by type); busy errors say when to retry. Failures also leave a Retry on the page.
- Buttons that wait on the network disable and show a spinning `lucideLoader2`.
- Accessibility already in place: visible focus rings, `aria-current`, `aria-pressed`, `role="log"`, labelled icon buttons, reduced motion. Never convey state by color alone.
- Prefer existing `libs/ui` components: alert-dialog, autocomplete, button, checkbox, input, input-group, popover, sonner, table, tabs, textarea, tooltip. Mark anything that would need a new spartan-ng component.
