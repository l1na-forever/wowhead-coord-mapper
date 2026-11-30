// Loads live Wowhead pages in headless Firefox with the userscript injected, checks which zones its
// highlights resolve to, and clicks them to check the popup, saving screenshots.
// Usage: node tools/check.mjs [--out DIR] [URL-FILTER]   (set FIREFOX if firefox isn't on PATH)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { KEYS, launchFirefox } from './bidi.mjs';

// `expect`: highlighted text in the page's own comments or guide, the zone id it should resolve to (null for
// unresolved), and optionally the rule that should pick it (its data-via). `synthetic`: comments added to the
// live page for cases its real comments don't cover. Each must end up with exactly the highlights it expects.
const PAGES = [
  {
    name: 'object-burned-out-remains',
    url: 'https://www.wowhead.com/forever/object=415106/burned-out-remains',
    expect: [
      ['46, 73', 17, 'line-in'],
      ['37, 50', 40, 'line-in'],
      ['51, 51', 406, 'line-in'],
      ['49, 12', 38, 'line-in'],
      ['81, 56', 267, 'line-in'],
    ],
    synthetic: [
      { html: 'It also spawns at 37.5, 50.5 sometimes.', expect: [['37.5, 50.5', 40, 'pin-near']] },
      { html: 'The chest is at 45, 67, behind the hut.', expect: [['45, 67', null]] },
      { html: 'Der Eingang ist bei 45,2 67,8 in Westfall.', expect: [['45,2 67,8', 40, 'line-in']] },
      { html: 'The cave is at 52, 42 in Westfal.', expect: [['52, 42', 40, 'line-in']] },
      { html: 'The vendor is at 52, 43 in Org.', expect: [['52, 43', 1637, 'line-in']] },
      // Wowhead nests a staff response's comment-body inside the comment's.
      {
        html: 'Thanks! <div class="text comment-body">Blue post: the cave is at 52, 41 in Westfall.</div>',
        expect: [['52, 41', 40, 'line-in']],
      },
      { html: 'The <a href="/forever/npc=3296/orgrimmar-grunt">Orgrimmar Grunt</a> patrols at 52, 80.', expect: [['52, 80', null]] },
      { html: 'Do quests <b>1, 2</b>, 3 and 4 in order.', expect: [] },
    ],
  },
  {
    name: 'guide-excavation-site',
    url: 'https://www.wowhead.com/forever/guide/excavation-site-wetlands-dungeon-overview-location-rewards',
    expect: [['53.8, 65.8', 11, 'line-in']],
    synthetic: [{ html: 'The entrance is at 61, 32.', expect: [['61, 32', 11, 'page']] }],
  },
];

const MENU_DELAY_MS = 2000;

const { values: options, positionals } = parseArgs({
  options: { out: { type: 'string', default: 'out' } },
  allowPositionals: true,
});
const userscript = readFileSync(new URL('../wowhead-coord-mapper.user.js', import.meta.url), 'utf8');
mkdirSync(options.out, { recursive: true });

const browser = await launchFirefox();
let failures = 0;
try {
  for (const page of PAGES.filter((p) => !positionals[0] || p.url.includes(positionals[0]))) {
    failures += await checkPage(page);
  }
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exitCode = failures ? 1 : 0;

async function checkPage({ name, url, expect, synthetic = [] }) {
  console.log(`\n${name}\n  ${url}`);
  // Injected once the DOM is ready, as a userscript manager does at document-idle. The zone menu loads
  // asynchronously; it's usually there by then, so it's held back for a while to check the script waits for it.
  await browser.navigate(url, `document.readyState !== 'loading' && !!window.WH`);
  await browser.evaluate(`(() => {
    const getPageData = WH.getPageData;
    WH.getPageData = function (key) {
      return key === 'menu.def.zones' ? undefined : getPageData.apply(this, arguments);
    };
    setTimeout(() => {
      WH.getPageData = getPageData;
      window.startedWithoutMenu = !!document.querySelector('.whcm-popup');
    }, ${MENU_DELAY_MS});
  })()`);
  await browser.run(userscript);
  await browser.waitForTimers();
  if (!(await browser.waitFor(`!!document.querySelector('.whcm-popup')`).catch(() => false))) {
    return report(false, 'the script never started (did the page reload after injection?)');
  }
  const startedWithoutMenu = await browser.waitFor(`'startedWithoutMenu' in window && [window.startedWithoutMenu]`);
  let failed = report(!startedWithoutMenu[0], 'script waits for the zone menu');

  // Comments only render once their tab opens; the script should pick them up on its own.
  await browser.evaluate(`document.querySelector('[data-href="#comments"]')?.click()`);
  const rendered = await browser.waitFor(`!!document.querySelector('#tab-comments .comment-body')`).catch(() => false);
  failed += report(rendered, 'comments rendered');
  for (const [i, { html }] of synthetic.entries()) await addComment(String(i), html);
  const wanted = [...expect, ...synthetic.flatMap((s) => s.expect)].map(([text]) => text);
  await browser
    .waitFor(`(() => {
      const found = new Set([...document.querySelectorAll('.whcm-coord')].map((el) => el.textContent));
      return ${JSON.stringify(wanted)}.every((text) => found.has(text));
    })()`, { timeout: 10000 })
    .catch(() => {});

  const found = await highlights();
  const real = found.filter((f) => f.comment === null);
  for (const expectation of expect) {
    const [text] = expectation;
    const stale = !real.some((f) => f.text === text) && !(await onPage(text));
    failed += stale ? report(false, `${text.padEnd(16)} is no longer on the page; update this check`) : compare(real, expectation);
  }
  for (const f of real.filter((f) => !expect.some(([text]) => text === f.text))) {
    console.log(`  also  ${f.text.padEnd(16)} ${describe(f)}`);
  }
  for (const [i, comment] of synthetic.entries()) {
    failed += compareSynthetic(found.filter((f) => f.comment === String(i)), comment);
  }
  failed += report(!found.some((f) => f.nested), 'no highlight inside another');

  const resolved = expect.find(([text]) => real.some((f) => f.text === text && f.zone));
  if (resolved) failed += await checkPopup(name, resolved[0]);
  const unresolved = found.find((f) => !f.zone);
  if (unresolved) failed += await checkPicker(name, unresolved.text);
  failed += await checkRescan();
  return failed;
}

// Clicks a highlight and checks the popup: where it sits, that it follows the highlight on scroll and closes
// when the highlight is hidden, and each way of closing it (the close button, a second click on the
// highlight, and the keyboard).
async function checkPopup(name, text) {
  const anchor = await open(text);
  if (!anchor) return report(false, `click ${text}: no popup`);
  const popup = await readPopup();
  let failed = report(popup.mapShown && popup.size !== '0x0' && popup.expanded === 'true', `click ${text}: "${popup.title}", map ${popup.size}, pin at ${popup.pin}`);
  console.log(`        ${popup.image}`);
  failed += report(popup.closer.position === 'absolute', "close button is styled by Wowhead's stylesheet");
  await screenshot(`${name}.png`, anchor, popup.box, popup.closer);

  const before = await placement();
  failed += report(before.side, `popup sits ${before.side ?? 'over the highlight'}, ${before.inWindow ? 'inside' : 'outside'} the window`);
  await browser.evaluate('scrollBy(0, 60)');
  const after = await placement();
  failed += report(Math.abs(after.offset - before.offset) < 1, `popup follows the highlight on scroll (offset ${before.offset} → ${after.offset})`);

  await browser.evaluate(`${highlightJs(text)}.closest('.comment-body, #guide-body').style.display = 'none'`);
  failed += report(await isClosed(), 'hiding the highlight closes it');
  await browser.evaluate(`document.querySelector('[style*="display: none"]:is(.comment-body, #guide-body)').style.display = ''`);

  const shown = await open(text);
  await clickCenter(popup.closer);
  failed += report(shown && (await isClosed()), 'close button closes it');

  await clickCenter(anchor);
  const reopened = await isOpen();
  await clickCenter(anchor);
  failed += report(reopened && (await isClosed()), 'clicking the coordinate again closes it');

  await browser.evaluate(`${highlightJs(text)}.focus()`);
  await browser.press(KEYS.enter);
  const openedByKey = await isOpen();
  const focusMoved = await browser.evaluate(`document.querySelector('.whcm-popup').contains(document.activeElement)`);
  await browser.press(KEYS.escape);
  const closedByKey = await isClosed();
  const focusBack = await browser.evaluate(`document.activeElement === ${highlightJs(text)}`);
  failed += report(openedByKey && focusMoved && closedByKey && focusBack, 'Enter opens it and focuses it; Escape closes it and returns focus');
  return failed;
}

// Opens an unresolved highlight, picks the first zone the picker offers, then another, and checks that the
// choice sticks, including for a coordinate added afterwards.
async function checkPicker(name, text) {
  const anchor = await open(text);
  if (!anchor) return report(false, `picker ${text}: no popup`);
  const before = await readPopup();
  let failed = report(
    before.picker && before.placeholder && !before.mapShown,
    `picker ${text}: "${before.title}", ${before.zonesOffered} zones offered`,
  );
  await screenshot(`${name}-picker-open.png`, anchor, before.box, before.closer);
  if (!before.picker) return failed;

  let zone;
  for (const index of [0, 1]) {
    zone = await pick(index);
    await waitForMap();
    const after = await readPopup();
    const picked = (await highlights()).find((f) => f.text === text);
    failed += report(
      picked?.zone === zone && picked.via === 'picked' && after.picker && after.mapShown && after.size !== '0x0',
      `picked zone ${zone}: "${after.title}", highlight now ${picked ? describe(picked) : 'gone'}, map ${after.size}`,
    );
    if (index === 0) await screenshot(`${name}-picker.png`, anchor, after.box, after.closer);
  }

  await addComment('picked-later', 'Another one at 12, 34.');
  const later = await waitForHighlight('12, 34', 'picked-later');
  failed += compare(later ? [later] : [], ['12, 34', zone, 'picked']);
  return failed;
}

// Wowhead re-renders an edited comment into the same element. Both a changed and an unchanged re-render
// should end up highlighted.
async function checkRescan() {
  await addComment('edited', 'Before the edit: 20, 30 in Westfall.');
  const first = await waitForHighlight('20, 30', 'edited');
  await setComment('edited', 'After the edit: 21, 31 in Westfall.');
  const edited = await waitForHighlight('21, 31', 'edited');
  await setComment('edited', 'After the edit: 21, 31 in Westfall.');
  const rerendered = await waitForHighlight('21, 31', 'edited');
  return report(first && edited?.zone === 40 && rerendered?.zone === 40, 'edited comments are scanned again');
}

// Closes any open popup, then clicks the highlight. Returns the highlight's box, or null if it has no popup.
async function open(text) {
  await browser.press(KEYS.escape);
  const anchor = await browser.evaluate(`(() => {
    const el = ${highlightJs(text)};
    if (!el) return null;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, width: r.width, height: r.height, coveredBy: el.contains(top) ? null : top?.outerHTML.slice(0, 120) };
  })()`);
  if (!anchor) return null;
  if (anchor.coveredBy) console.log(`        highlight is covered by ${anchor.coveredBy}`);
  await clickCenter(anchor);
  if (!(await isOpen())) return null;
  await waitForMap().catch(() => {});
  return anchor;
}

function pick(index) {
  return browser.evaluate(`(() => {
    const select = document.querySelector('.whcm-popup .whcm-zone');
    select.value = select.querySelectorAll('optgroup option')[${index}].value;
    select.dispatchEvent(new Event('change'));
    return Number(select.value);
  })()`);
}

function clickCenter(box) {
  return browser.click(box.x + box.width / 2, box.y + box.height / 2);
}

function isOpen() {
  return browser.waitFor(`document.querySelector('.whcm-popup:popover-open')`, { timeout: 8000 }).catch(() => false);
}

function isClosed() {
  return browser.waitFor(`!document.querySelector('.whcm-popup:popover-open')`, { timeout: 3000 }).catch(() => false);
}

// Unresolved popups show no map, only the zone picker.
function waitForMap() {
  return browser.waitFor(
    `(() => {
      const popup = document.querySelector('.whcm-popup');
      const img = popup.querySelector('img');
      return popup.classList.contains('whcm-unresolved') || (img.complete && img.naturalWidth > 0);
    })()`,
    { timeout: 8000 },
  );
}

function readPopup() {
  return browser.evaluate(`(() => {
    const popup = document.querySelector('.whcm-popup');
    const img = popup.querySelector('img');
    const pin = popup.querySelector('.whcm-pin');
    const select = popup.querySelector('.whcm-zone');
    const closer = popup.querySelector('.wowhead-touch-tooltip-closer');
    const r = popup.getBoundingClientRect();
    const c = closer.getBoundingClientRect();
    return {
      title: popup.querySelector('.whcm-title').textContent,
      expanded: document.querySelector('.whcm-current')?.ariaExpanded,
      picker: !select.hidden,
      placeholder: select.selectedIndex === 0 && select.options[0].disabled,
      zonesOffered: select.querySelectorAll('optgroup option').length,
      mapShown: getComputedStyle(popup.querySelector('.whcm-map')).display !== 'none',
      image: img.getAttribute('src'),
      size: img.naturalWidth + 'x' + img.naturalHeight,
      pin: pin.style.left + ', ' + pin.style.top,
      box: { x: r.x, y: r.y, width: r.width, height: r.height },
      closer: { x: c.x, y: c.y, width: c.width, height: c.height, position: getComputedStyle(closer).position },
    };
  })()`);
}

// Where the popup sits relative to its highlight, read after the next frame so scrolling has applied.
function placement() {
  return browser.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const a = document.querySelector('.whcm-current').getBoundingClientRect();
    const p = document.querySelector('.whcm-popup').getBoundingClientRect();
    resolve({
      side: p.top >= a.bottom ? 'below' : p.bottom <= a.top ? 'above' : null,
      inWindow: p.left >= 0 && p.right <= innerWidth && p.top >= 0 && p.bottom <= innerHeight,
      offset: Math.round(p.top - a.top),
    });
  })))`);
}

function highlights() {
  return browser.evaluate(`[...document.querySelectorAll('.whcm-coord')].map((el) => ({
    text: el.textContent,
    zone: Number(el.dataset.zone) || null,
    via: el.dataset.via ?? null,
    comment: el.closest('[data-synthetic]')?.dataset.synthetic ?? null,
    nested: !!el.parentElement.closest('.whcm-coord'),
  }))`);
}

function highlightJs(text) {
  return `[...document.querySelectorAll('.whcm-coord')].find((e) => e.textContent === ${JSON.stringify(text)})`;
}

function onPage(text) {
  return browser.evaluate(`[...document.querySelectorAll('.comment-body, #guide-body')].some((el) => el.textContent.includes(${JSON.stringify(text)}))`);
}

async function waitForHighlight(text, comment) {
  const js = `[...document.querySelectorAll('[data-synthetic="${comment}"] .whcm-coord')].find((e) => e.textContent === ${JSON.stringify(text)})`;
  if (!(await browser.waitFor(js, { timeout: 5000 }).catch(() => false))) return null;
  return browser.evaluate(`(() => { const el = ${js}; return { text: el.textContent, zone: Number(el.dataset.zone) || null, via: el.dataset.via ?? null }; })()`);
}

// Adds a comment that isn't on the live page, after the last real one, marked so it stands out in screenshots.
function addComment(id, html) {
  return browser.evaluate(`(() => {
    const body = document.createElement('div');
    body.className = 'comment-body';
    body.dataset.synthetic = ${JSON.stringify(id)};
    body.style.cssText = 'margin: 8px 0; padding: 8px; border: 1px dashed #888';
    body.innerHTML = ${JSON.stringify(`[synthetic] ${html}`)};
    const last = [...document.querySelectorAll('.comment, [data-synthetic]')].at(-1);
    if (last) last.after(body);
    else document.querySelector('#main-contents').append(body);
  })()`);
}

function setComment(id, html) {
  return browser.evaluate(`document.querySelector('[data-synthetic="${id}"]').innerHTML = ${JSON.stringify(`[synthetic] ${html}`)}`);
}

function compare(found, [text, zone, via]) {
  const hit = found.find((f) => f.text === text);
  const ok = hit !== undefined && hit.zone === zone && (!via || hit.via === via);
  const want = zone ? `${zone}${via ? ` (${via})` : ''}` : 'unresolved';
  return report(ok, `${text.padEnd(16)} want ${want}, got ${hit ? describe(hit) : 'no highlight'}`);
}

function compareSynthetic(found, { html, expect }) {
  const texts = found.map((f) => f.text);
  const summary = html.replace(/<[^>]+>/g, '');
  let failed = report(String(texts) === String(expect.map(([text]) => text)), `"${summary}" highlights [${texts.join(' | ')}]`);
  for (const expectation of expect) failed += compare(found, expectation);
  return failed;
}

function describe(highlight) {
  return highlight.zone ? `${highlight.zone} (${highlight.via})` : 'unresolved';
}

function report(ok, message) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${message}`);
  return ok ? 0 : 1;
}

async function screenshot(file, ...boxes) {
  const path = join(options.out, file);
  writeFileSync(path, await browser.screenshot(around(boxes)));
  console.log(`        screenshot: ${path}`);
}

// The smallest box holding all the given boxes, plus some padding.
function around(boxes, pad = 12) {
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  return {
    x, y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) + pad - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) + pad - y,
  };
}
