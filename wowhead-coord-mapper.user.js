// ==UserScript==
// @name         Wowhead Coordinate Mapper
// @namespace    wowhead-coord-mapper
// @author       Lina <61861965+l1na-forever@users.noreply.github.com>
// @version      0.1.0
// @description  Highlights map coordinates in Wowhead comments and guides; click one to see it on the zone map.
// @downloadURL  https://raw.githubusercontent.com/l1na-forever/wowhead-coord-mapper/main/wowhead-coord-mapper.user.js
// @updateURL    https://raw.githubusercontent.com/l1na-forever/wowhead-coord-mapper/main/wowhead-coord-mapper.user.js
// @match        https://www.wowhead.com/*
// @exclude      https://www.wowhead.com/diablo*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONTENT_SELECTOR = '.comment-body, .comment-reply-body, #guide-body';
  const SKIP_TAGS = new Set(['A', 'CODE', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
  const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'TABLE', 'TR', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
  const MAP_HOST = 'https://wow.zamimg.com';
  const MAP_WIDTH = 610; // shown width; Wowhead's zoom images are 772px wide
  const PIN_SIZE = 22;
  const SCAN_DELAY_MS = 200;
  const MENU_POLL_MS = 100;
  const MENU_WAIT_MS = 10000;
  const POPUP_GAP = 10;
  const NEARBY_PIN_DISTANCE = 3;
  const FUZZY_CHARS_PER_TYPO = 6; // a zone name of n characters tolerates floor(n / 6) typos
  const FUZZY_MAX_WORDS = 4;

  // Common shorthands, by the zone name they stand for. Each applies only if its zone exists in the game
  // version, and one written in capitals only matches in capitals. "IF", "SW" and "Darn" are left out, being
  // everyday words or directions too.
  const ZONE_SHORTHANDS = {
    Stormwind: 'Stormwind City',
    Org: 'Orgrimmar',
    UC: 'Undercity',
    TB: 'Thunder Bluff',
    Elwynn: 'Elwynn Forest',
    Redridge: 'Redridge Mountains',
    Stranglethorn: 'Stranglethorn Vale',
    STV: 'Stranglethorn Vale',
    Hillsbrad: 'Hillsbrad Foothills',
    Silverpine: 'Silverpine Forest',
    Tirisfal: 'Tirisfal Glades',
    Stonetalon: 'Stonetalon Mountains',
    Arathi: 'Arathi Highlands',
    Dustwallow: 'Dustwallow Marsh',
    Deadwind: 'Deadwind Pass',
    "Un'Goro": "Un'Goro Crater",
    Ungoro: "Un'Goro Crater",
    EPL: 'Eastern Plaguelands',
    WPL: 'Western Plaguelands',
  };

  // ---------------------------------------------------------------------------
  // Pure functions (exported for tests at the bottom)
  // ---------------------------------------------------------------------------

  const NUM = String.raw`\d{1,2}(?:\.\d+)?`;
  const COMMA_NUM = String.raw`\d{1,2},\d+`;
  const COORD_RE = new RegExp(
    [
      // /way [#uiMapId | Zone Name] x y, with either decimal mark
      String.raw`(?<way>/way)\s+(?:#(?<uiMapId>\d+)\s+|(?<wayZone>\p{L}[\p{L}'’ :-]*?)\s+)?(?<x>\d{1,2}(?:[.,]\d+)?)[\s,]+(?<y>\d{1,2}(?:[.,]\d+)?)(?!\d)`,
      // x,x y,y with decimal commas, separated by a space, ";", "/" or ", "
      String.raw`(?<![\d.,:])(?<x>${COMMA_NUM})(?:\s*[;/]\s*|,?\s+)(?<y>${COMMA_NUM})(?![\d:]|[.,]\d)`,
      // x, y, but not inside a longer run of numbers such as "1, 2, 3" or "1,234"
      String.raw`(?<![\d.:]|\d\s*,\s*)(?<x>${NUM})\s*,\s*(?<y>${NUM})(?![\d:]|\.\d|\s*,\s*\d)`,
    ].join('|'),
    'giu',
  );

  function findCoords(text) {
    return [...text.matchAll(COORD_RE)].map((m) => {
      const { way, uiMapId, wayZone, x, y } = m.groups;
      return {
        start: m.index,
        end: m.index + m[0].length,
        x: Number(x.replace(',', '.')),
        y: Number(y.replace(',', '.')),
        way: way ? { uiMapId: uiMapId ? Number(uiMapId) : null, zoneName: wayZone ?? null } : null,
      };
    });
  }

  // "The Barrens", "the barrens" and "Barrens" all normalise to "barrens".
  function normalizeZoneName(name) {
    return name.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim().replace(/^the /, '');
  }

  // Lookups over a zone list. Where zones share a name (Stormwind City is 1519 and 16509), the first one wins.
  function zoneIndex(zones) {
    const namesById = new Map();
    const idsByName = new Map();
    for (const { id, name } of zones) {
      if (!namesById.has(id)) namesById.set(id, name);
      const key = normalizeZoneName(name);
      if (key && !idsByName.has(key)) idsByName.set(key, id);
    }
    const shorthands = new Map(); // normalised shorthand -> {shorthand, zoneId}
    for (const [shorthand, name] of Object.entries(ZONE_SHORTHANDS)) {
      const zoneId = idsByName.get(normalizeZoneName(name));
      if (zoneId) shorthands.set(normalizeZoneName(shorthand), { shorthand, zoneId });
    }
    return {
      namesById,
      idsByName,
      pattern: zoneNamePattern([...idsByName.keys()]),
      shorthands,
      shorthandPattern: zoneNamePattern([...shorthands.keys()]),
    };
  }

  // Matches any of the given normalised names, with an optional leading "the".
  function zoneNamePattern(names) {
    if (!names.length) return null;
    const alternatives = names
      .toSorted((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', String.raw`\s+`).replaceAll("'", "['’]"));
    return new RegExp(String.raw`(?<![\p{L}\d])(?:the\s+)?(?:${alternatives.join('|')})(?![\p{L}\d])`, 'giu');
  }

  // Zone links, plus zone names in the rest of the line, ordered by position. `skipped` lists the line's links
  // and other skipped elements as {start, end, zoneId}, where zoneId is set for links to a zone. A line naming
  // no zone in full is searched for shorthands, then, with `fuzzy`, for names with typos.
  function zoneMentions(text, skipped, zones, { fuzzy = false } = {}) {
    // Skipped text is blanked out, keeping offsets, so that names inside other links don't count.
    const plain = skipped.reduce((t, s) => t.slice(0, s.start) + ' '.repeat(s.end - s.start) + t.slice(s.end), text);
    const links = skipped.filter((s) => s.zoneId);
    let named = namedZones(plain, zones.pattern, (name) => zones.idsByName.get(normalizeZoneName(name)));
    if (!links.length && !named.length) named = namedZones(plain, zones.shorthandPattern, (name) => shorthandZone(name, zones));
    if (fuzzy && !links.length && !named.length) named = fuzzyZoneNames(plain, zones);
    return [...links, ...named].sort((a, b) => a.start - b.start);
  }

  // Matches of `pattern` in text, with the zone id `zoneOf` gives each; those it gives none are dropped.
  function namedZones(text, pattern, zoneOf) {
    if (!pattern) return [];
    return [...text.matchAll(pattern)]
      .map((m) => ({ start: m.index, end: m.index + m[0].length, zoneId: zoneOf(m[0]) }))
      .filter((m) => m.zoneId);
  }

  function shorthandZone(text, zones) {
    const match = zones.shorthands.get(normalizeZoneName(text));
    if (!match) return null;
    const capitals = match.shorthand === match.shorthand.toUpperCase();
    return !capitals || text.endsWith(match.shorthand) ? match.zoneId : null;
  }

  // A zone named in full, by a shorthand, or with typos, in that order.
  function zoneByName(text, zones) {
    return zones.idsByName.get(normalizeZoneName(text)) ?? shorthandZone(text, zones) ?? closestZone(text, zones)?.zoneId ?? null;
  }

  const WORD_RE = /\p{L}[\p{L}'’]*/gu;

  // Runs of up to FUZZY_MAX_WORDS words that are close to a zone name. Of overlapping runs, the closest wins.
  function fuzzyZoneNames(text, zones) {
    const words = [...text.matchAll(WORD_RE)];
    const found = [];
    words.forEach((first, i) => {
      for (const last of words.slice(i, i + FUZZY_MAX_WORDS)) {
        const start = first.index;
        const end = last.index + last[0].length;
        const match = closestZone(text.slice(start, end), zones);
        if (match) found.push({ start, end, ...match });
      }
    });
    const kept = [];
    for (const m of found.sort((a, b) => a.distance - b.distance)) {
      if (!kept.some((k) => m.start < k.end && k.start < m.end)) kept.push(m);
    }
    return kept.map(({ start, end, zoneId }) => ({ start, end, zoneId }));
  }

  // The zone whose name is closest to `text` by edit distance, allowing a typo per FUZZY_CHARS_PER_TYPO
  // characters of the name. Null if none is close enough, or if two zones are equally close. Names whose first
  // two letters both differ are skipped without measuring, which makes this several times faster.
  function closestZone(text, zones) {
    const name = normalizeZoneName(text);
    const exact = zones.idsByName.get(name);
    if (exact) return { zoneId: exact, distance: 0 };

    let best = null;
    let tied = false;
    for (const [candidate, zoneId] of zones.idsByName) {
      const allowed = Math.floor(candidate.length / FUZZY_CHARS_PER_TYPO);
      if (Math.abs(candidate.length - name.length) > allowed) continue;
      if (candidate[0] !== name[0] && candidate[1] !== name[1]) continue;
      const distance = levenshtein(name, candidate, allowed);
      if (distance > allowed) continue;
      if (!best || distance < best.distance) [best, tied] = [{ zoneId, distance }, false];
      else if (distance === best.distance) tied = true;
    }
    return tied ? null : best;
  }

  // Edit distance between a and b, or Infinity once it's sure to exceed `max`.
  function levenshtein(a, b, max) {
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    let row = new Array(b.length + 1);
    for (let i = 1; i <= a.length; i++) {
      row[0] = i;
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        rowMin = Math.min(rowMin, row[j]);
      }
      if (rowMin > max) return Infinity;
      [previous, row] = [row, previous];
    }
    return previous[b.length];
  }

  // Text between a coordinate and the zone named right after it: "46, 73 in The Barrens".
  const IN_GAP = /^\s*,?\s*in\s+(?:the\s+)?$/i;

  // Picks the zone a coordinate refers to; the order follows DESIGN.md. Offsets in `coord` are relative to `line.text`.
  function resolveZone({ coord, line, previousMention, page }) {
    if (coord.way) {
      const zoneId = coord.way.uiMapId
        ? page.zoneIdsByUiMap.get(coord.way.uiMapId)
        : coord.way.zoneName && zoneByName(coord.way.zoneName, page.zones);
      if (zoneId) return { zoneId, via: 'way' };
    }

    const after = line.mentions.find((m) => m.start >= coord.end && IN_GAP.test(line.text.slice(coord.end, m.start)));
    if (after) return { zoneId: after.zoneId, via: 'line-in' };

    const nearest = minBy(line.mentions, (m) => (m.start >= coord.end ? m.start - coord.end : coord.start - m.end));
    if (nearest) return { zoneId: nearest.zoneId, via: 'line' };

    if (previousMention) return { zoneId: previousMention.zoneId, via: 'earlier' };

    const pins = page.pins.map((p) => ({ zoneId: p.zoneId, distance: Math.hypot(p.x - coord.x, p.y - coord.y) }));
    const nearPin = minBy(pins.filter((p) => p.distance <= NEARBY_PIN_DISTANCE), (p) => p.distance);
    if (nearPin) return { zoneId: nearPin.zoneId, via: 'pin-near' };

    const pinZones = new Set(page.pins.map((p) => p.zoneId));
    if (pinZones.size === 1) return { zoneId: [...pinZones][0], via: 'pin-zone' };

    if (page.zoneId) return { zoneId: page.zoneId, via: 'page' };
    if (page.pickedZoneId) return { zoneId: page.pickedZoneId, via: 'picked' };
    return null;
  }

  function minBy(items, score) {
    let best = null;
    let bestScore = Infinity;
    for (const item of items) {
      const s = score(item);
      if (s < bestScore) [best, bestScore] = [item, s];
    }
    return best;
  }

  function zoneIdFromHref(href) {
    const match = /\/zone=(\d+)/.exec(href ?? '');
    return match ? Number(match[1]) : null;
  }

  // Menu rows are [id, name, url, children?]. Dungeon and raid groups have negative ids or "instances";
  // they're skipped so that e.g. "Wailing Caverns" in a comment doesn't win over The Barrens.
  function menuZones(rows, zones = []) {
    for (const row of rows ?? []) {
      if (!Array.isArray(row) || Number(row[0]) < 0 || row[0] === 'instances') continue;
      const id = zoneIdFromHref(row[2]);
      if (id) zones.push({ id, name: String(row[1]) });
      if (Array.isArray(row[3])) menuZones(row[3], zones);
    }
    return zones;
  }

  // g_mapperData is {zoneId: floors}, where each floor is {coords: [[x, y], …], uiMapId}.
  function mapperPins(data) {
    const pins = [];
    const zoneIdsByUiMap = new Map();
    for (const [zoneId, floors] of Object.entries(data)) {
      for (const floor of Object.values(floors)) {
        if (floor.uiMapId) zoneIdsByUiMap.set(Number(floor.uiMapId), Number(zoneId));
        for (const [x, y] of floor.coords ?? []) pins.push({ zoneId: Number(zoneId), x, y });
      }
    }
    return { pins, zoneIdsByUiMap };
  }

  // Same layout Wowhead's own Mapper uses. `mapName` is a zone id, or a floor such as "4395-1".
  function mapImageUrl({ envKey, isRetail, locale }, mapName) {
    const root = isRetail ? '/images/wow/maps' : `/images/wow/${envKey}/maps`;
    const dir = ['ptr', 'ptr2', 'beta'].includes(envKey) ? envKey : locale;
    return `${MAP_HOST}${root}/${dir}/zoom/${mapName}.jpg`;
  }

  // ---------------------------------------------------------------------------
  // Page access: Wowhead's globals are only read here
  // ---------------------------------------------------------------------------

  // Wowhead's globals aren't an API, so each read falls back to a default if one is missing or changes shape.
  function read(get, fallback) {
    try {
      return get() ?? fallback;
    } catch {
      return fallback;
    }
  }

  // The zone menu arrives in a separate, asynchronous script. Waits for it, but at most MENU_WAIT_MS.
  function afterZoneMenu(pageWindow, callback) {
    const started = Date.now();
    const check = () => {
      if (read(() => pageWindow.WH.getPageData('menu.def.zones'), null) || Date.now() - started > MENU_WAIT_MS) callback();
      else setTimeout(check, MENU_POLL_MS);
    };
    check();
  }

  function readPage(pageWindow) {
    const env = read(() => pageWindow.WH.getDataEnv(), null);
    const { pins, zoneIdsByUiMap } = read(() => mapperPins(pageWindow.g_mapperData), { pins: [], zoneIdsByUiMap: new Map() });
    const embeddedMap = document.querySelector('#guide-body .mapper-zone-link a[href*="/zone="]');
    return {
      envKey: read(() => pageWindow.WH.dataEnvKey[env], 'live'),
      isRetail: read(() => pageWindow.WH.isRetailTree(env), true),
      locale: read(() => pageWindow.Locale.getName(), 'enus'),
      zones: zoneIndex(read(() => menuZones(pageWindow.WH.getPageData('menu.def.zones')), [])),
      zoneIdsByUiMap,
      pins,
      zoneId: zoneIdFromHref(location.pathname) ?? zoneIdFromHref(embeddedMap?.getAttribute('href')),
      pickedZoneId: null,
      floors: (zoneId) => {
        const floors = read(() => [...pageWindow.Mapper.multiLevelZones[zoneId]], []);
        return floors.length ? floors.map(String) : [String(zoneId)];
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Highlighting
  // ---------------------------------------------------------------------------

  let page;
  const scanned = new WeakMap(); // content element -> its scanState when last scanned

  // Wowhead re-renders an edited comment into the same element, so a change in its text, or in how many
  // highlights it holds, means it needs scanning again.
  function scanState(root) {
    return `${root.getElementsByClassName('whcm-coord').length}:${root.textContent}`;
  }

  function scan() {
    document.querySelectorAll(CONTENT_SELECTOR).forEach(processRoot);
  }

  function processRoot(root) {
    // A staff response is a content element inside a comment's, and is scanned along with the comment.
    if (root.parentElement?.closest(CONTENT_SELECTOR) || scanned.get(root) === scanState(root)) return;

    const wraps = [];
    let previousMention = null;
    for (const line of collectLines(root)) {
      const coords = findCoords(line.text);
      // Typo-tolerant name matching is slower, so it only runs where there's a coordinate to resolve.
      const mentions = zoneMentions(line.text, line.skipped, page.zones, { fuzzy: coords.length > 0 });
      for (const coord of coords) {
        // Only coordinates within a single text node are wrapped, not ones split by markup or inside a link.
        const at = line.textNodes.findLast((t) => t.start <= coord.start);
        if (!at || coord.end > at.start + at.node.length) continue;
        const zone = resolveZone({ coord, line: { text: line.text, mentions }, previousMention, page });
        wraps.push({ node: at.node, start: coord.start - at.start, coord, zone });
      }
      previousMention = mentions.at(-1) ?? previousMention;
    }
    // Last match first, so splitting a text node keeps earlier offsets valid.
    for (const w of wraps.reverse()) wrap(w);
    scanned.set(root, scanState(root));
  }

  // Splits a content element into lines at <br> and block edges. Each line records its text nodes, and the
  // ranges of skipped elements: links, code and existing highlights.
  function collectLines(root) {
    const lines = [];
    let line = { text: '', textNodes: [], skipped: [] };
    const breakLine = () => {
      if (line.text.trim()) lines.push(line);
      line = { text: '', textNodes: [], skipped: [] };
    };
    const skip = (element) => {
      const start = line.text.length;
      line.text += element.textContent;
      const zoneId = element.tagName === 'A' ? zoneIdFromHref(element.getAttribute('href')) : null;
      // Zone links also name zones the menu doesn't list, such as dungeons.
      if (zoneId && !page.zones.namesById.has(zoneId)) page.zones.namesById.set(zoneId, element.textContent.trim());
      line.skipped.push({ start, end: line.text.length, zoneId });
    };
    const walk = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          line.textNodes.push({ node: child, start: line.text.length });
          line.text += child.data;
        } else if (child.tagName === 'BR') {
          breakLine();
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const block = BLOCK_TAGS.has(child.tagName);
          if (block) breakLine();
          if (SKIP_TAGS.has(child.tagName) || child.classList.contains('whcm-coord')) skip(child);
          else walk(child);
          if (block) breakLine();
        }
      }
    };
    walk(root);
    breakLine();
    return lines;
  }

  function wrap({ node, start, coord, zone }) {
    const text = node.splitText(start);
    text.splitText(coord.end - coord.start);
    const span = document.createElement('span');
    span.className = 'whcm-coord';
    span.tabIndex = 0;
    span.role = 'button';
    span.ariaExpanded = 'false';
    span.title = 'Show on map';
    span.dataset.x = coord.x;
    span.dataset.y = coord.y;
    if (zone) {
      span.dataset.zone = zone.zoneId;
      span.dataset.via = zone.via;
    }
    text.replaceWith(span);
    span.append(text);
  }

  // Comments render when their tab opens, on paging, when replies expand and when edited.
  function observe() {
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        scan();
      }, SCAN_DELAY_MS);
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------------------
  // Popup
  // ---------------------------------------------------------------------------

  let popup;
  let current = null; // the highlight the popup is attached to
  let anchorWatcher;

  // Drawn after Wowhead's 11px map pin (/images/Mapper/pin-red.png), which turns blocky when scaled up: a soft
  // shadow, a black outline, a red ring lit from the top right, a dark ring, and a red centre.
  const PIN_SVG = `
    <svg class="whcm-pin" viewBox="-11 -11 22 22" aria-hidden="true">
      <defs>
        <radialGradient id="whcm-pin-shadow">
          <stop offset="0.75" stop-color="#000" stop-opacity="0.85" />
          <stop offset="1" stop-color="#000" stop-opacity="0" />
        </radialGradient>
        <linearGradient id="whcm-pin-ring" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#ff8c71" />
          <stop offset="0.5" stop-color="#fa654d" />
          <stop offset="1" stop-color="#e54023" />
        </linearGradient>
        <radialGradient id="whcm-pin-centre" cx="0.35" cy="0.35" r="0.8">
          <stop offset="0" stop-color="#fa654d" />
          <stop offset="1" stop-color="#97301d" />
        </radialGradient>
      </defs>
      <circle r="11" fill="url(#whcm-pin-shadow)" />
      <circle r="9" fill="#000" />
      <circle r="7" fill="url(#whcm-pin-ring)" />
      <circle r="5" fill="#06141a" />
      <circle r="3" fill="url(#whcm-pin-centre)" />
    </svg>`;

  // The popup is anchored centred below its highlight, or above if there's no room. The browser keeps it in the
  // window and attached while scrolling, and hides it while the highlight is scrolled out of view. The close
  // button takes its look from the class Wowhead uses for the red closer on its tooltips.
  const STYLES = `
    .whcm-coord { color: #ffd100; text-decoration: underline dotted; cursor: pointer; }
    .whcm-current { anchor-name: --whcm-current; }
    .whcm-popup { position-anchor: --whcm-current; position-area: bottom; position-try-fallbacks: flip-block;
      position-visibility: anchors-visible; inset: auto; margin: ${POPUP_GAP}px; overflow: visible;
      width: ${MAP_WIDTH}px; max-width: calc(100vw - 40px); padding: 8px; box-sizing: content-box;
      background: #161616; border: 1px solid #444; border-radius: 4px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.6);
      color: #ddd; font: 13px/1.4 sans-serif; }
    .whcm-popup [hidden] { display: none !important; }
    .whcm-popup .wowhead-touch-tooltip-closer { border: 0; padding: 0; cursor: pointer; }
    .whcm-head { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; padding-right: 20px; }
    .whcm-title { flex: 1; font-weight: bold; }
    .whcm-map { position: relative; }
    .whcm-map img { display: block; width: 100%; height: auto; aspect-ratio: auto 772 / 515; }
    .whcm-pin { position: absolute; width: ${PIN_SIZE}px; height: ${PIN_SIZE}px; transform: translate(-50%, -50%); }
    .whcm-error { display: none; padding: 16px 0; color: #f88; }
    .whcm-failed .whcm-map, .whcm-unresolved .whcm-map { display: none; }
    .whcm-failed .whcm-error { display: block; }
  `;

  function createPopup() {
    const style = document.createElement('style');
    style.textContent = STYLES;
    document.head.append(style);

    popup = document.createElement('div');
    popup.className = 'whcm-popup';
    popup.popover = 'manual';
    popup.role = 'dialog';
    popup.setAttribute('aria-labelledby', 'whcm-title');
    popup.innerHTML = `
      <button type="button" class="wowhead-touch-tooltip-closer" aria-label="Close"></button>
      <div class="whcm-head">
        <span class="whcm-title" id="whcm-title"></span>
        <select class="whcm-zone" aria-label="Zone"></select>
        <select class="whcm-floor" aria-label="Floor"></select>
      </div>
      <div class="whcm-map"><img alt="">${PIN_SVG}</div>
      <div class="whcm-error">No map image for this zone.</div>`;
    document.body.append(popup);

    // Clearing the source lets the next attempt load it again.
    const img = popup.querySelector('img');
    img.addEventListener('error', () => {
      popup.classList.add('whcm-failed');
      img.removeAttribute('src');
    });

    popup.querySelector('.wowhead-touch-tooltip-closer').addEventListener('click', hidePopup);
    popup.querySelector('.whcm-zone').addEventListener('change', (event) => {
      pickZone(Number(event.target.value));
      showPopup(current);
    });
    popup.querySelector('.whcm-floor').addEventListener('change', (event) => {
      current.dataset.floor = event.target.value;
      showPopup(current);
    });

    document.addEventListener('click', (event) => {
      const span = event.target.closest?.('.whcm-coord');
      if (span) togglePopup(span);
    });
    document.addEventListener('keydown', (event) => {
      const span = event.target.closest?.('.whcm-coord');
      if (event.key === 'Escape' && current) {
        hidePopup();
      } else if (span && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        togglePopup(span, { focus: true });
      }
    });

    // Closes the popup when its highlight is removed or hidden, as when paging or switching tabs.
    anchorWatcher = new IntersectionObserver((entries) => {
      for (const { target, boundingClientRect: box } of entries) {
        if (target === current && !box.width && !box.height) hidePopup();
      }
    });
  }

  // With `focus` (when opened from the keyboard), focus moves into the popup.
  function togglePopup(span, { focus = false } = {}) {
    if (span === current) return hidePopup();
    showPopup(span);
    if (focus) {
      const picker = popup.querySelector('.whcm-zone');
      (picker.hidden ? popup.querySelector('.wowhead-touch-tooltip-closer') : picker).focus();
    }
  }

  function showPopup(span) {
    if (span !== current) {
      detach();
      current = span;
      current.classList.add('whcm-current');
      current.ariaExpanded = 'true';
      anchorWatcher.observe(current);
    }
    const zoneId = Number(span.dataset.zone) || null;
    popup.querySelector('.whcm-title').textContent = `${zoneId ? zoneName(zoneId) : 'Which zone?'} · ${span.dataset.x}, ${span.dataset.y}`;
    popup.classList.toggle('whcm-unresolved', !zoneId);
    popup.classList.remove('whcm-failed');
    fillZonePicker(!zoneId || span.dataset.via === 'picked', zoneId);

    if (zoneId) {
      const floors = page.floors(zoneId);
      const floor = floors.includes(span.dataset.floor) ? span.dataset.floor : floors[0];
      fillFloorPicker(floors, floor);
      showMap(mapImageUrl(page, floor), span.dataset.x, span.dataset.y);
    } else {
      fillFloorPicker([]);
    }
    popup.showPopover();
  }

  // Focus inside the popup goes back to its highlight.
  function hidePopup() {
    if (!current) return;
    if (popup.contains(document.activeElement)) current.focus();
    detach();
    popup.hidePopover();
  }

  function detach() {
    if (!current) return;
    current.classList.remove('whcm-current');
    current.ariaExpanded = 'false';
    anchorWatcher.unobserve(current);
    current = null;
  }

  function showMap(url, x, y) {
    const img = popup.querySelector('img');
    if (img.getAttribute('src') !== url) img.src = url;
    const pin = popup.querySelector('.whcm-pin');
    pin.style.left = `${x}%`;
    pin.style.top = `${y}%`;
  }

  function zoneName(zoneId) {
    return page.zones.namesById.get(zoneId) ?? `Zone ${zoneId}`;
  }

  // Zones on this page come first, then every zone in the game version.
  function fillZonePicker(visible, selected) {
    const select = popup.querySelector('.whcm-zone');
    select.hidden = !visible;
    if (!visible) return;

    if (!select.options.length) {
      const onPage = [...new Set([page.zoneId, ...page.pins.map((p) => p.zoneId)])].filter(Boolean);
      const all = [...page.zones.namesById.keys()].sort((a, b) => zoneName(a).localeCompare(zoneName(b)));
      const placeholder = new Option('Choose a zone…', '');
      placeholder.disabled = true;
      select.append(placeholder);
      for (const [label, ids] of [['On this page', onPage], ['All zones', all]]) {
        if (!ids.length) continue;
        const group = document.createElement('optgroup');
        group.label = label;
        group.append(...ids.map((id) => new Option(zoneName(id), id)));
        select.append(group);
      }
    }
    select.value = selected ?? '';
  }

  function fillFloorPicker(floors, selected) {
    const select = popup.querySelector('.whcm-floor');
    select.hidden = floors.length < 2;
    select.replaceChildren(...floors.map((name, i) => new Option(`Floor ${i + 1}`, name, false, name === selected)));
  }

  // The chosen zone applies to every coordinate on the page without one, including ones rendered later. Picking
  // again changes it for all of them.
  function pickZone(zoneId) {
    page.pickedZoneId = zoneId;
    for (const span of document.querySelectorAll('.whcm-coord:not([data-zone]), .whcm-coord[data-via="picked"]')) {
      span.dataset.zone = zoneId;
      span.dataset.via = 'picked';
    }
  }

  // ---------------------------------------------------------------------------
  // Startup
  // ---------------------------------------------------------------------------

  function start() {
    const pageWindow = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    afterZoneMenu(pageWindow, () => {
      page = readPage(pageWindow);
      createPopup();
      scan();
      observe();
    });
  }

  if (typeof window === 'undefined') {
    module.exports = { findCoords, zoneIndex, zoneMentions, zoneByName, closestZone, resolveZone, menuZones, mapperPins, mapImageUrl };
  } else {
    start();
  }
})();
