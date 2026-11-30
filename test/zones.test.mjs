import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closestZone, findCoords, mapImageUrl, mapperPins, menuZones, resolveZone, zoneByName, zoneIndex, zoneMentions,
} from '../wowhead-coord-mapper.user.js';

// Shaped like WH.getPageData('menu.def.zones') on WoW Forever.
const MENU = [
  ['cities', 'Cities', null, null, { heading: true }],
  ['1519', 'Stormwind City', '/forever/zone=1519/stormwind-city'],
  ['1637', 'Orgrimmar', '/forever/zone=1637/orgrimmar'],
  ['1497', 'Undercity', '/forever/zone=1497/undercity'],
  ['100', 'Levels 1–20', '/forever/zones/levels-1-20', [
    ['17', 'The Barrens', '/forever/zone=17/the-barrens'],
    ['40', 'Westfall', '/forever/zone=40/westfall'],
    ['38', 'Loch Modan', '/forever/zone=38/loch-modan'],
    ['11', 'Wetlands', '/forever/zone=11/wetlands'],
    ['490', "Un'Goro Crater", '/forever/zone=490/ungoro-crater'],
    ['-1', 'Dungeons', null, [['718', 'Wailing Caverns', '/forever/zone=718/wailing-caverns']]],
  ]],
  ['instances', 'Instances', null, [['-2', 'Raids', null, [['2717', 'Molten Core', '/forever/zone=2717/molten-core']]]]],
  ['16509', 'Stormwind City', '/forever/zone=16509/stormwind-city'],
];

const zones = zoneIndex(menuZones(MENU));
const PAGE = { zones, zoneIdsByUiMap: new Map([[1413, 17]]), pins: [], zoneId: null, pickedZoneId: null };

// "[Name:17]" marks a link to zone 17, and "[Name:]" any other link.
function line(markup, options) {
  let text = '';
  const skipped = [];
  for (const part of markup.split(/(\[[^\]]+:\d*\])/)) {
    const link = /^\[(.+):(\d*)\]$/.exec(part);
    if (link) skipped.push({ start: text.length, end: text.length + link[1].length, zoneId: Number(link[2]) || null });
    text += link ? link[1] : part;
  }
  return { text, mentions: zoneMentions(text, skipped, zones, options) };
}

const mentioned = (markup, options) => line(markup, options).mentions.map((m) => m.zoneId);

// As on the page, where a line with a coordinate is also searched for misspelt zone names.
function resolve(markup, { page = {}, previousMention = null } = {}) {
  const l = line(markup, { fuzzy: true });
  const [coord] = findCoords(l.text);
  return resolveZone({ coord, line: l, previousMention, page: { ...PAGE, ...page } });
}

test('menuZones skips dungeon and raid groups', () => {
  assert.deepEqual(menuZones(MENU).map((z) => z.id), [1519, 1637, 1497, 17, 40, 38, 11, 490, 16509]);
});

test('zoneIndex keeps the first zone for a shared name', () => {
  assert.equal(zones.idsByName.get('stormwind city'), 1519);
  assert.equal(zones.namesById.get(16509), 'Stormwind City');
});

test('zone names match with or without "the" and either apostrophe', () => {
  assert.deepEqual(mentioned('in the Wetlands near the barrens'), [11, 17]);
  assert.deepEqual(mentioned('Un’Goro Crater and Stormwind  City'), [490, 1519]);
  assert.deepEqual(mentioned('Westfallen Wetlandsish'), []);
});

test('zone links count once, and names inside other links not at all', () => {
  assert.deepEqual(mentioned('at [Excavation Site: Wetlands:16732]'), [16732]);
  assert.deepEqual(mentioned('The [Westfall Brigade Guard:] patrols at 52, 80'), []);
});

test('shorthands count when a line names no zone in full', () => {
  assert.deepEqual(mentioned('Fly to Org, then Stormwind'), [1637, 1519]);
  assert.deepEqual(mentioned('the UC flight master'), [1497]);
  assert.deepEqual(mentioned('Uc or uc'), []);
  assert.deepEqual(mentioned('Org, then Westfall'), [40]);
  assert.deepEqual(mentioned('STV is not in this game version'), []);
});

test('misspelt zone names match only as a fallback', () => {
  assert.deepEqual(mentioned('at 45, 67 in Westfal', { fuzzy: true }), [40]);
  assert.deepEqual(mentioned('in the Wetland', { fuzzy: true }), [11]);
  assert.deepEqual(mentioned('Ungoro Crater, or Stormwind Cty', { fuzzy: true }), [490, 1519]);
  assert.deepEqual(mentioned('Westfield is not a zone', { fuzzy: true }), []);
  assert.deepEqual(mentioned('in Westfal'), []);
  assert.deepEqual(mentioned('From Loch Modan go to 45, 67 in Wetland', { fuzzy: true }), [38]);
});

test('zoneByName tries the full name, then shorthands, then typos', () => {
  assert.equal(zoneByName('the Undercity', zones), 1497);
  assert.equal(zoneByName('UC', zones), 1497);
  assert.equal(zoneByName('Orgimmar', zones), 1637);
  assert.equal(zoneByName('Gilneas', zones), null);
});

test('closestZone allows a typo per six characters, and refuses ties', () => {
  const twins = zoneIndex([{ id: 1, name: 'Westfall' }, { id: 2, name: 'Eastfall' }]);
  assert.deepEqual(closestZone('Westfal', twins), { zoneId: 1, distance: 1 });
  assert.deepEqual(closestZone('Vestfall', twins), { zoneId: 1, distance: 1 });
  assert.equal(closestZone('Wastfall', twins), null);
  assert.equal(closestZone('Wstfl', twins), null);
});

test('prefers the zone named right after the coordinate with "in"', () => {
  assert.deepEqual(resolve('Travel to 46, 73 in [The Barrens:17]'), { zoneId: 17, via: 'line-in' });
  assert.deepEqual(resolve('back to Loch Modan at 53.8, 65.8 in the Wetlands'), { zoneId: 11, via: 'line-in' });
  assert.deepEqual(resolve('the cave at 45, 67 in Westfal'), { zoneId: 40, via: 'line-in' });
  assert.deepEqual(resolve('the vendor at 45, 67 in Org'), { zoneId: 1637, via: 'line-in' });
});

test('otherwise uses the nearest zone on the line', () => {
  assert.deepEqual(resolve('In Westfall, go to 37, 50'), { zoneId: 40, via: 'line' });
});

test('/way names its zone directly', () => {
  assert.deepEqual(resolve('/way #1413 46.3 73.9 in Westfall'), { zoneId: 17, via: 'way' });
  assert.deepEqual(resolve('/way Westfall 37 50'), { zoneId: 40, via: 'way' });
  assert.deepEqual(resolve('/way Westfal 37 50'), { zoneId: 40, via: 'way' });
  assert.deepEqual(resolve('/way Org 45 67'), { zoneId: 1637, via: 'way' });
});

test('falls back to an earlier line, then the page', () => {
  const earlier = { start: 0, end: 8, zoneId: 40 };
  assert.deepEqual(resolve('then go to 37, 50', { previousMention: earlier }), { zoneId: 40, via: 'earlier' });

  const pins = [{ zoneId: 17, x: 46.3, y: 73.9 }, { zoneId: 40, x: 37.4, y: 50.6 }];
  assert.deepEqual(resolve('it is at 37, 51', { page: { pins } }), { zoneId: 40, via: 'pin-near' });
  assert.equal(resolve('it is at 80, 20', { page: { pins } }), null);
  assert.deepEqual(resolve('it is at 80, 20', { page: { pins: pins.slice(0, 1) } }), { zoneId: 17, via: 'pin-zone' });

  assert.deepEqual(resolve('it is at 80, 20', { page: { zoneId: 1519 } }), { zoneId: 1519, via: 'page' });
  assert.deepEqual(resolve('it is at 80, 20', { page: { pickedZoneId: 38 } }), { zoneId: 38, via: 'picked' });
});

test('mapperPins reads pins and uiMap ids from every floor', () => {
  const { pins, zoneIdsByUiMap } = mapperPins({ 17: [{ coords: [[46.3, 73.9]], uiMapId: 1413 }], 4395: [{ coords: [] }, { coords: [[50, 50]] }] });
  assert.deepEqual(pins, [{ zoneId: 17, x: 46.3, y: 73.9 }, { zoneId: 4395, x: 50, y: 50 }]);
  assert.deepEqual([...zoneIdsByUiMap], [[1413, 17]]);
});

test('mapImageUrl follows Wowhead\'s layout', () => {
  assert.equal(
    mapImageUrl({ envKey: 'classicplus', isRetail: false, locale: 'enus' }, '17'),
    'https://wow.zamimg.com/images/wow/classicplus/maps/enus/zoom/17.jpg',
  );
  assert.equal(
    mapImageUrl({ envKey: 'live', isRetail: true, locale: 'enus' }, '4395-1'),
    'https://wow.zamimg.com/images/wow/maps/enus/zoom/4395-1.jpg',
  );
  assert.equal(
    mapImageUrl({ envKey: 'ptr', isRetail: true, locale: 'enus' }, '1519'),
    'https://wow.zamimg.com/images/wow/maps/ptr/zoom/1519.jpg',
  );
});
