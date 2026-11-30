import test from 'node:test';
import assert from 'node:assert/strict';
import { findCoords } from '../wowhead-coord-mapper.user.js';

const pairs = (text) => findCoords(text).map(({ x, y }) => [x, y]);

test('matches common coordinate formats', () => {
  assert.deepEqual(pairs('1. 1. Travel to 46, 73 in The Barrens'), [[46, 73]]);
  assert.deepEqual(pairs('back to Loch Modan at 53.8, 65.8 in the Wetlands'), [[53.8, 65.8]]);
  assert.deepEqual(pairs('It is at 13.689, 19.222.'), [[13.689, 19.222]]);
  assert.deepEqual(pairs('the cave (45.2, 67.8) north'), [[45.2, 67.8]]);
  assert.deepEqual(pairs('45,67 or 48 ,70'), [[45, 67], [48, 70]]);
  assert.deepEqual(pairs('at 46, 73, then 50, 60'), [[46, 73], [50, 60]]);
});

test('matches decimal commas', () => {
  assert.deepEqual(pairs('Der Eingang ist bei 45,2 67,8.'), [[45.2, 67.8]]);
  assert.deepEqual(pairs('bei 45,2; 67,8 und 45,25 / 67,85'), [[45.2, 67.8], [45.25, 67.85]]);
  assert.deepEqual(pairs('la grotte (45,2, 67,8)'), [[45.2, 67.8]]);
});

test('reports where each match is', () => {
  const [match] = findCoords('Travel to 46, 73 in');
  assert.equal(match.start, 10);
  assert.equal(match.end, 16);
});

test('parses /way commands', () => {
  assert.deepEqual(findCoords('/way #1413 46.3 73.9 Burned-Out Remains')[0], {
    start: 0, end: 20, x: 46.3, y: 73.9, way: { uiMapId: 1413, zoneName: null },
  });
  assert.deepEqual(findCoords('/way Stonetalon Mountains 51 51')[0].way, { uiMapId: null, zoneName: 'Stonetalon Mountains' });
  assert.deepEqual(findCoords("/way Un'Goro Crater 44.2, 8.1")[0].way, { uiMapId: null, zoneName: "Un'Goro Crater" });
  assert.deepEqual(findCoords('/WAY 46.3 73.9')[0].way, { uiMapId: null, zoneName: null });
  assert.equal(findCoords('/way 46.3 73.9').length, 1);
  assert.deepEqual(pairs('/way 45,2 67,8'), [[45.2, 67.8]]);
  assert.deepEqual(pairs('/way 45,67 in Westfall'), [[45, 67]]);
});

test('ignores numbers that are not coordinates', () => {
  for (const text of [
    'costs 1,234 gold',
    'Sep 22, 2026',
    'patch 11.0.5',
    'respawns at 3:45, 12 minutes',
    'items 1, 2, 3, 4',
    'level 27-28 Highland Spiders',
    '46 73 without a comma',
    '/way 46 735',
  ]) {
    assert.deepEqual(pairs(text), [], text);
  }
});
