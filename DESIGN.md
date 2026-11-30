# Design

Highlights map coordinates in Wowhead comments and guides. Clicking one shows the point on the right zone map.

Targets Firefox. WoW Forever first; other game versions go through the same code path.

## Constraints

- One file, `wowhead-coord-mapper.user.js`, with no build step or dependencies.
- `@match https://www.wowhead.com/*` (minus the Diablo pages), `@grant none`. The only privileged access is reading page globals through `unsafeWindow`, so it runs in Violentmonkey, Tampermonkey and Greasemonkey 4.
- Needs a Firefox with CSS anchor positioning, which positions the popup.
- Written to be audited: small functions, brief comments.

## What the page provides

Checked against saved pages in `research/` and against live pages.

| Need | Source |
|---|---|
| Comments | `.comment-body`, `.comment-reply-body`, inside `#tab-comments`. Rendered from `lv_comments0` only once the Comments tab is opened, which often isn't the default tab. A staff response is a `.comment-body` nested inside the comment's. An edited comment is re-rendered into the same element. |
| Guides | `#guide-body`. |
| Zone links | `[zone=17]` markup becomes `<a data-entity="zone" href="…/zone=17/the-barrens">`. |
| Embedded maps | Guides embed Wowhead's own map: `.mapper`, with its zone in `.mapper-zone-link a[href*="zone="]`. |
| Zone names | `WH.getPageData('menu.def.zones')`: nested `[id, name, url, children]` rows for the current game version. Loaded by a separate, asynchronous script, so it may arrive after the userscript starts. Dungeon and raid groups (negative ids, `instances`) are skipped. |
| Page locations | `g_mapperData`: `{zoneId: [{coords: [[x, y], …], uiMapId, uiMapName}, …]}`, one array entry per floor. |
| Game version | `WH.dataEnvKey[WH.getDataEnv()]`, e.g. `classicplus` for Forever; `WH.isRetailTree(env)` for retail. |
| Floors | `Mapper.multiLevelZones[zoneId]`: map names such as `['4395-1', '4395-2']` for Dalaran. Empty on Forever. |
| Map image | `https://wow.zamimg.com/images/wow/{envKey}/maps/{locale}/zoom/{mapName}.jpg`. Retail omits `{envKey}/`. This is the rule Wowhead's own `Mapper` uses. |

None of these globals is a public API. Each read falls back to a default, so a change on Wowhead's side degrades one feature instead of stopping the script.

Coordinates are percentages of the map image. On Forever, `zoom` images are 772×515 and a pin at `left: x%; top: y%` lands correctly. Retail images vary in aspect ratio (Stormwind is 772×579), so check pin placement before supporting retail.

## Detection

`findCoords(text)` is pure and returns `{start, end, x, y, way}` per match.

- Accepts `46, 73`, `46,73`, `13.689, 19.222`, `(45.2, 67.8)` and `/way [#uiMapId | Zone Name] 45.2 67.8`.
- Also accepts decimal commas, as written in German or French: `45,2 67,8`, `45,2; 67,8`, `45,2 / 67,8`, `45,2, 67,8`. Both numbers need a decimal part, so `45,67` stays x 45, y 67.
- Each value has at most two integer digits.
- Rejects matches touching other digits, `.` or `:` (`1,234`, `11.0.5`, `3:45`), and runs of three or more numbers (`1, 2, 3`).
- Space-only separators count only after `/way` or between decimal-comma numbers.

## Highlighting

- Each comment or guide body is split into lines at `<br>` and block edges. Coordinates are found in each line's whole text, so a run of numbers split by markup (`<b>1, 2</b>, 3`) is still recognised as one. Only matches within a single text node are wrapped in `<span class="whcm-coord">`.
- Text inside `a`, `code`, `pre`, `script`, `style`, `textarea`, `noscript` and existing highlights is never wrapped.
- A staff response is scanned as part of its comment, not again on its own.
- A MutationObserver rescans at most every 200 ms for content rendered later: when the Comments tab opens, when paging, and when replies expand. A body is scanned again only if its text, or the number of highlights in it, has changed since its last scan, which is what an edit looks like.
- Each highlight records its zone as `data-zone`, and the rule that chose it as `data-via`.
- Highlights are focusable buttons (`tabindex="0"`, `role="button"`, `aria-expanded`), so they work from the keyboard.

## Zone resolution

`resolveZone(ctx)` takes plain data gathered by the DOM layer, so it is testable without a browser.

A *zone mention* is a zone link, or a zone name from the menu list appearing in plain text (case-insensitive, optional leading "the"). Names inside other links, such as "Orgrimmar Grunt", don't count. A line naming no zone in full is searched again, stopping at the first step that finds one:

1. Common shorthands from a short table (`ZONE_SHORTHANDS`): "Stormwind", "Org", "UC", "STV" and so on. Each applies only if its zone exists in the game version, and capitalised ones ("UC") only match in capitals. Ambiguous ones such as "IF" or "SW" (south-west) are left out.
2. Only on lines with a coordinate, typos: runs of up to four words within edit distance of a zone name, at one typo per six characters of the name ("Orgimmar", "Westfal"). Names whose first two letters both differ are skipped, which makes this several times faster without missing realistic typos. Ties are ignored.

The first rule that matches wins (its `data-via` name in brackets):

1. `/way` with a zone name (in full, by shorthand, or with typos), or a `#uiMapId` that appears in `g_mapperData` (`way`).
2. A mention on the same line. Prefer one right after the coordinate introduced by "in" (`line-in`); otherwise take the nearest (`line`).
   - `Travel to 46, 73 in [The Barrens]` → The Barrens.
   - `back to Loch Modan at 53.8, 65.8 in the Wetlands` → Wetlands, even though Loch Modan is closer.
3. The last mention on an earlier line of the same comment or guide (`earlier`).
4. `g_mapperData`: the zone with a pin within 3 units of the coordinate (`pin-near`), else the only zone if there is just one (`pin-zone`).
5. The page's own zone: the URL on `/zone=ID` pages, or a map embedded in the guide (`page`).
6. Unresolved: the popup shows a zone picker (page zones first, then all). The choice applies to every unresolved coordinate on the page, including ones rendered later (`picked`). The picker stays on picked coordinates, so the choice can be changed.

The script waits up to 10 s for the zone menu before its first scan, since names can't be matched without it.

## Popup

- Clicking a highlight (or Enter/Space when it has focus) attaches one shared popup to it. Clicking another highlight moves it there.
- It closes with its red X, with Escape, or with another click on the same highlight. It doesn't close on clicks elsewhere, so it stays put while you read. It also closes if its highlight is removed or hidden, as when paging or switching tabs (an `IntersectionObserver` notices).
- Opened from the keyboard, focus moves into it (the zone picker, else the X), and goes back to the highlight when it closes. It has `role="dialog"`, labelled by its title.
- It's a `popover="manual"` element, so it sits in the browser's top layer above the page. CSS anchor positioning places it centred below the highlight, or above if there's no room (`position-try-fallbacks: flip-block`), and shifted to stay inside the window. The browser keeps it attached while scrolling and hides it while the highlight is scrolled out of view (`position-visibility`), with no script running on scroll or resize.
- The X is a `<button class="wowhead-touch-tooltip-closer">`, so Wowhead's own stylesheet draws it as the red closer from its tooltips.
- Shows the zone name, the coordinates, and the map with a pin. Multi-floor zones get a floor selector.
- The map is an `<img>` of the `zoom` image, shown 610 px wide (`MAP_WIDTH`, capped at the window width) inside a `position: relative` box. Its CSS `aspect-ratio: auto 772 / 515` reserves the space before it loads, then follows the image. The pin is an inline SVG drawn after Wowhead's 11 px map pin (`/images/Mapper/pin-red.png`), centred at `left: x%; top: y%`. Percentages keep it correct at any display size. At 11 px the original is hard to spot on light maps such as The Barrens, and scaled up it turns blocky, so the SVG copies its rings and is drawn at 22 px (`PIN_SIZE`).
- If the image fails to load (say, a wrong floor), the popup says so instead of showing a broken image, and tries again next time.
- Styles are injected once, prefixed `whcm-`, to match the site's dark theme.

## Code layout

1. Metadata block and constants
2. Pure functions: `findCoords`, `zoneIndex`, `zoneMentions`, `zoneByName`, `closestZone`, `resolveZone`, `menuZones`, `mapperPins`, `mapImageUrl`
3. Page access: the only code that reads Wowhead's globals
4. Highlighting, then the popup
5. Startup

Under Node (no `window`) the script exports the pure functions instead of starting, so tests load the script file directly.

## Verification

1. **Unit:** `node --test` runs `test/`: coordinate detection on real comment snippets (including false-match traps), zone mentions in full, by shorthand and with typos, zone resolution, `g_mapperData` parsing and map URLs.
2. **Live pages:** `node tools/check.mjs` drives headless Firefox over WebDriver BiDi (`tools/bidi.mjs`, using Node's built-in WebSocket). For each page in its list it:
   - holds back the zone menu for 2 s, injects the userscript, and checks that the script waited;
   - opens the Comments tab, and compares each highlight's zone with the expected one (or reports that the expected text has left the page);
   - adds synthetic comments for cases the real ones don't cover, each of which must end up with exactly the expected highlights: decimal commas, a typo, a shorthand, a nested staff response, a zone name inside another link, a run of numbers split by markup, and one with no zone mentioned;
   - clicks a highlight and checks the map, the close button's styling, that the popup sits beside the highlight and follows it on scroll, and that it closes when the highlight is hidden, with its X, on a second click, and with Escape (with focus moving in and back);
   - works the zone picker twice on the unresolved comment, and confirms the choice carries over to a coordinate added later;
   - edits a synthetic comment in place, as Wowhead does, and checks it's highlighted again.

   Screenshots go to `out/`.
3. **Performance:** `node tools/bench.mjs` times the startup scan, a rescan and opening the popup on generated pages of 300 and 2,000 comments, with snapshots of the Forever and retail zone lists (`tools/bench-zones.json`), so it needs no network. Typo matching is most of the scan.
4. **Exploring:** `node tools/eval.mjs <url> <expression>` prints a value from a live page.
5. **Manual:** Firefox with the script installed through Violentmonkey.

GitHub Actions (`.github/workflows/ci.yml`) runs `make`, the unit tests and the benchmark, on every push to `main` and every pull request, and adds the timings to the run's summary page. The live page check stays out of CI: it depends on Wowhead's current comments and on passing its bot check from GitHub's servers.

For several seconds after load, a Wowhead page's timers run seconds late in headless Firefox. `bidi.mjs` waits for them to run on time before testing.
