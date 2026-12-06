# Model browser and download queue: design

Date: 2026-12-06. Builds on `2026-12-06-model-families-design.md` (model families).

## Intent and why

There are now nine local models in three families plus Web Speech, each on two backends. The Record page lists only downloaded models as flat chips and the Models modal lists every model in one long column, so it is hard to see which models belong to which family and what is and is not downloaded. The tester also has to wait for one download to finish before starting the next.

## Goals

- One shared **model browser** component: a family rail on the left (icon, name, and in select mode a selected count) and the models of the chosen family on the right, each with its WebGPU and WASM variants.
- Two uses of it: **select mode** embedded on the Record page (multi-select of variants), and **manage mode** inside the Models modal (download and delete, no selection).
- Select mode shows every model. Models that are not downloaded, or whose backend is unavailable, are visibly dimmed and **cannot be selected**; the row says why ("Not downloaded").
- **Download queue:** pressing Download while another download runs adds the variant to a queue that drains one at a time. Queued variants show "Queued" and can be removed from the queue.
- Styled with the site's own tokens (surface, hairline, radius, type), light and dark. On narrow screens the rail becomes a row of tabs.
- Modular: the browser knows nothing about downloading or selecting; each mode supplies a per-variant control.

## Non-goals

- Search and filter (nine models do not need it yet).
- Cancelling the download that is already running (only queued ones can be removed).
- Changing the Live page's own radio picker.
- Brand logos. Family icons are four small original line glyphs.

## Anti-goals

- Selecting a model that is not downloaded.
- Two copies of the family and variant rendering, one per mode.
- Downloads or deletes running while the queue, a recording or Live blocks them today.

## Approaches considered

1. **Shared component with a per-mode variant control (chosen).** One `createModelBrowser(store, mode)`; `mode` supplies the control renderer and an optional per-family badge. Both views stay in step by construction.
2. Two components sharing CSS only. Less coupling, but the rail, the rows and the dimmed styling are the point of the request, and they would drift.

## Design

**Files** (`src/ui/model-browser/`): `model-browser.ts` (rail, list, selected family, tabs on narrow screens), `family-icons.ts` (four inline SVG glyphs: Whisper waveform bars, Distil-Whisper a narrower waveform, Moonshine a crescent, Web Speech a microphone), `select-mode.ts` (toggle per variant, aria-pressed), `manage-mode.ts` (state text, progress, Download / Queued / Delete buttons). `model-select.ts` and `panels/models-panel.ts` become thin wrappers that create the browser in each mode. Family order and labels come from `localFamilyGroups()`; Web Speech is an extra family shown in select mode only.

**Select mode rules.** A variant is selectable when downloaded and its backend is available. Otherwise it renders disabled with a visible reason and a "Download" hint that opens the Models modal. `offeredVariants` stays as the single source for pruning saved selections to selectable ones. The rail shows each family's selected count. The last viewed family is remembered while the page is open.

**Download queue** lives in the model manager. `ModelState` gains `queued: boolean`. `download(variant)` validates (backend available, not recording, queue not running, Live not active), then enqueues; if nothing is downloading it starts at once. The queue drains one at a time, holding the existing lock until empty, so the queue runner start stays deferred and deletes stay blocked while anything is downloading or queued. A failed download announces the error and the queue continues. `unqueue(variant)` removes a queued variant. The per-download confirmation dialog goes away (the row shows the size beside the button); deletes keep theirs. Progress, persistence request and announcements stay as they are, with "queued" announcements added.

**Accessibility.** Rail is a vertical tablist (tabs on narrow screens) with `aria-selected`; the list is its tabpanel. Variant toggles keep `aria-pressed` and an accessible name with model, backend and status. Dimmed means `disabled` plus text, not colour alone. Status changes are announced through the existing live region.

## Constraints

- Plain TypeScript DOM helpers (`h`, `setChildren`), no framework. Existing tokens in `src/styles.css`; no new colours beyond tokens. Honour reduced motion.
- Variant keys, settings and stored data unchanged.

## Left to the builder

- Exact glyph drawings, spacing, the narrow breakpoint (follow the one the page already uses) and the dimmed styling.
- Whether the queue lives as a list of keys beside `ModelState.queued` or is derived from it, as long as order is preserved.
- Test updates: `model-manager.test.ts` gains queue cases (enqueue while active, sequential drain, remove queued, continue after a failure, runner start deferred until the queue empties, deletes blocked meanwhile); `selectableVariants`/`offeredVariants` tests stay; a pure test for the browser's per-family grouping and counts.
- Verification: typecheck, full tests, and a look at both modes in the browser at desktop and phone widths, light and dark.
