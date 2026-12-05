import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findNearestSpatialCandidate,
  getEdgeBumpVector,
  type SpatialCandidate,
} from './spatialNav';

const rowButtons: SpatialCandidate<string>[] = [
  { item: 'left-btn', rect: { left: 100, top: 600, width: 180, height: 54 } },
  { item: 'mid-btn', rect: { left: 320, top: 600, width: 180, height: 54 } },
  { item: 'right-btn', rect: { left: 540, top: 600, width: 180, height: 54 } },
];

test('RTL-safe visual geometry moves strictly +X on ArrowRight and -X on ArrowLeft', () => {
  const mid = rowButtons[1];
  const others = [rowButtons[0], rowButtons[2]];

  assert.equal(findNearestSpatialCandidate(mid.rect, others, 'ArrowRight'), 'right-btn');
  assert.equal(findNearestSpatialCandidate(mid.rect, others, 'ArrowLeft'), 'left-btn');
  // Edges return null so edge-bump feedback triggers
  assert.equal(findNearestSpatialCandidate(rowButtons[2].rect, [rowButtons[0], rowButtons[1]], 'ArrowRight'), null);
  assert.equal(findNearestSpatialCandidate(rowButtons[0].rect, [rowButtons[1], rowButtons[2]], 'ArrowLeft'), null);
});

test('Weighted axis distance prefers straight alignment over closer diagonal items', () => {
  const origin = { left: 300, top: 400, width: 100, height: 50 };
  const candidates: SpatialCandidate<string>[] = [
    // Slightly closer on primary Y (120px) but far off-axis horizontally (180px -> 120 + 450 = 570)
    { item: 'diagonal', rect: { left: 480, top: 520, width: 100, height: 50 } },
    // Straight down (160px on Y, 0px off-axis -> 160)
    { item: 'straight', rect: { left: 300, top: 560, width: 100, height: 50 } },
  ];

  assert.equal(findNearestSpatialCandidate(origin, candidates, 'ArrowDown'), 'straight');
});

test('Edge bump vectors produce subtle 4px directional offsets', () => {
  assert.deepEqual(getEdgeBumpVector('ArrowRight'), { x: 4, y: 0 });
  assert.deepEqual(getEdgeBumpVector('ArrowLeft'), { x: -4, y: 0 });
  assert.deepEqual(getEdgeBumpVector('ArrowUp'), { x: 0, y: -4 });
  assert.deepEqual(getEdgeBumpVector('ArrowDown'), { x: 0, y: 4 });
});
