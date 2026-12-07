export interface CropPosition { x: number; y: number; zoom: number }
export function cropBounds(width: number, height: number, position: CropPosition): { x: number; y: number; size: number; position: CropPosition } {
  const zoom = Math.max(1, Math.min(4, position.zoom))
  const size = Math.min(width, height) / zoom
  const x = Math.max(size / 2, Math.min(width - size / 2, position.x))
  const y = Math.max(size / 2, Math.min(height - size / 2, position.y))
  return { x: x - size / 2, y: y - size / 2, size, position: { x, y, zoom } }
}
