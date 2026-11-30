// Times the userscript in headless Firefox on a synthetic page of Wowhead-style comments, with Wowhead's
// globals stubbed. The zone lists come from live pages; the comments are generated from a fixed seed, so runs
// are comparable. Firefox reports times to the millisecond.
// Usage: node tools/bench.mjs [--comments 300,2000]   (set FIREFOX if firefox isn't on PATH)
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { menuZones } from '../wowhead-coord-mapper.user.js';
import { launchFirefox } from './bidi.mjs';

const VERSIONS = {
  forever: { url: 'https://www.wowhead.com/forever/object=415106/burned-out-remains', envKey: 'classicplus', isRetail: false },
  retail: { url: 'https://www.wowhead.com/zone=1519/stormwind-city', envKey: 'live', isRetail: true },
};
const RUNS = 5; // fresh page each, median reported

// Filler for generated comments; zone names, typos of them and coordinates are mixed in.
const WORDS = (
  'the quest chest is behind cave camp near you can find it at on a of kill mobs drop respawn loot boss elite ' +
  'patrols road north south east west hut tower upstairs entrance under bridge spawns rare took me minutes found ' +
  'this after turn in for rewards gold worth really easy group solo with'
).split(' ');

const { values: options } = parseArgs({ options: { comments: { type: 'string', default: '300,2000' } } });
const userscript = readFileSync(new URL('../wowhead-coord-mapper.user.js', import.meta.url), 'utf8');

const browser = await launchFirefox();
try {
  const menus = {};
  for (const [version, { url }] of Object.entries(VERSIONS)) {
    await browser.navigate(url);
    menus[version] = await browser.evaluate(`WH.getPageData('menu.def.zones')`);
  }

  console.log('version  comments  highlights  scan (ms)  rescan (ms)  popup (ms, first/later)');
  for (const [version, menu] of Object.entries(menus)) {
    for (const count of options.comments.split(',').map(Number)) {
      const html = comments(count, menuZones(menu).map((z) => z.name), seededRandom(1));
      const runs = [];
      for (let run = 0; run < RUNS; run++) {
        await browser.navigate('data:text/html,<!doctype html><title>bench</title>', 'document.readyState === "complete"');
        runs.push(await browser.evaluate(measure(VERSIONS[version], menu, html)));
      }
      const median = (key) => runs.map((r) => r[key]).sort((a, b) => a - b)[RUNS >> 1];
      console.log(
        `${version.padEnd(8)} ${String(count).padStart(8)} ${String(runs[0].highlights).padStart(11)} ${String(median('scan')).padStart(10)} ` +
          `${String(median('rescan')).padStart(12)} ${String(median('popupFirst')).padStart(8)} / ${median('popupLater')}`,
      );
    }
  }
} finally {
  await browser.close();
}

// Page JS that loads the userscript into the page and times:
// - scan: the userscript's startup, which with the zone menu already present includes the initial scan;
// - rescan: the scan the script schedules after an unrelated change to the page, timed by wrapping setTimeout;
// - popup: clicking a highlight until the popup is laid out, first an unresolved one (which builds the zone
//   picker), then a resolved one.
function measure({ envKey, isRetail }, menu, html) {
  return `(async () => {
    const nativeSetTimeout = window.setTimeout;
    const settle = () => new Promise((resolve) => requestAnimationFrame(() => nativeSetTimeout(resolve, 0)));
    const scheduled = [];
    window.setTimeout = (callback, delay, ...args) => nativeSetTimeout(() => {
      const start = performance.now();
      callback(...args);
      scheduled.push(performance.now() - start);
    }, delay);

    window.WH = {
      getDataEnv: () => 1,
      dataEnvKey: { 1: ${JSON.stringify(envKey)} },
      isRetailTree: () => ${isRetail},
      getPageData: (key) => (key === 'menu.def.zones' ? ${JSON.stringify(menu)} : undefined),
    };
    window.Locale = { getName: () => 'enus' };
    window.g_mapperData = { 17: [{ coords: [[46.3, 73.9], [50.1, 20.2]], uiMapId: 1413 }], 40: [{ coords: [[37.4, 50.6]] }] };
    document.body.innerHTML = '<div id="tab-comments">' + ${JSON.stringify(html)} + '</div>';
    await settle();

    let start = performance.now();
    (0, eval)(${JSON.stringify(userscript)});
    const scan = performance.now() - start;
    await settle();

    scheduled.length = 0;
    document.body.append(document.createElement('div'));
    while (!scheduled.length) await settle();
    const rescan = scheduled[0];

    const popup = document.querySelector('.whcm-popup');
    const times = [];
    for (const selector of ['.whcm-coord:not([data-zone])', '.whcm-coord[data-zone]']) {
      start = performance.now();
      document.querySelector(selector).click();
      popup.getBoundingClientRect();
      times.push(performance.now() - start);
      popup.hidePopover();
      await settle();
    }
    return { highlights: document.querySelectorAll('.whcm-coord').length, scan, rescan, popupFirst: times[0], popupLater: times[1] };
  })()`;
}

// Comments of one to four lines. Lines are mostly 5 to 35 words, sometimes 150; some name a zone, a few
// misspell one, and about one in eight has a coordinate.
function comments(count, zoneNames, random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const typo = (name) => {
    const i = 1 + Math.floor(random() * (name.length - 2));
    return name.slice(0, i) + name.slice(i + 1);
  };
  const line = () => {
    const words = Array.from({ length: random() < 0.05 ? 150 : 5 + Math.floor(random() * 30) }, () => pick(WORDS));
    const insert = (text) => words.splice(Math.floor(random() * words.length), 0, text);
    if (random() < 0.3) insert(pick(zoneNames));
    if (random() < 0.03) insert(typo(pick(zoneNames)));
    if (random() < 0.12) insert(`${Math.floor(random() * 90 + 5)}.${Math.floor(random() * 10)}, ${Math.floor(random() * 90 + 5)}`);
    return words.join(' ').replace(/[&<>]/g, ' ');
  };
  const comment = () => Array.from({ length: 1 + Math.floor(random() * 4) }, line).join('<br>');
  return Array.from({ length: count }, () => `<div class="comment"><div class="comment-body">${comment()}</div></div>`).join('');
}

function seededRandom(seed) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}
