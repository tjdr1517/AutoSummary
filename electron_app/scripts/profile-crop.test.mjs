import test from 'node:test'
import assert from 'node:assert/strict'
import { cropBounds } from '../src/renderer/src/profile-crop.ts'

test('가로·세로 사진의 최초 범위는 중앙 정사각형이다', () => {
  assert.deepEqual(cropBounds(600, 400, { x: 300, y: 200, zoom: 1 }), { x: 100, y: 0, size: 400, position: { x: 300, y: 200, zoom: 1 } })
  assert.deepEqual(cropBounds(400, 600, { x: 200, y: 300, zoom: 1 }), { x: 0, y: 100, size: 400, position: { x: 200, y: 300, zoom: 1 } })
})

test('확대 후 이동하고 다시 축소해도 빈 가장자리가 생기지 않는다', () => {
  const zoomed = cropBounds(600, 400, { x: 550, y: 350, zoom: 4 })
  assert.deepEqual([zoomed.x, zoomed.y, zoomed.size], [500, 300, 100])
  const reduced = cropBounds(600, 400, { ...zoomed.position, zoom: 1 })
  assert.deepEqual([reduced.x, reduced.y, reduced.size], [200, 0, 400])
  for (const [width, height] of [[1, 8000], [8000, 1], [4032, 3024], [192, 192]]) {
    for (const x of [-10000, width / 2, 10000]) for (const y of [-10000, height / 2, 10000]) for (const zoom of [0.1, 1, 2.13, 4, 10]) {
      const crop = cropBounds(width, height, { x, y, zoom })
      assert.ok(crop.x >= -1e-9 && crop.y >= -1e-9)
      assert.ok(crop.x + crop.size <= width + 1e-9 && crop.y + crop.size <= height + 1e-9)
      assert.ok(crop.position.zoom >= 1 && crop.position.zoom <= 4)
    }
  }
})
