// Pitypang kiegészítés: elforgatva (pl. fejjel lefelé) felszerelt kamera. A modell csak álló
// tábláról ad helyes mezőt, ezért a középső négyzetet forgatva kapja meg.

import { getCenterSquareCrop } from './frame';

export type Rotation = 0 | 90 | 180 | 270;

let canvas: HTMLCanvasElement | null = null;

/** A videó középső négyzete elforgatva; 0 foknál maga a videó. A vászon újrahasznosul. */
export function rotatedFrame(video: HTMLVideoElement, rotation: Rotation): HTMLVideoElement | HTMLCanvasElement {
  if (rotation === 0) return video;
  const { cropX, cropY, cropSize } = getCenterSquareCrop(video);
  canvas ??= document.createElement('canvas');
  if (canvas.width !== cropSize) canvas.width = canvas.height = cropSize;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, cropSize / 2, cropSize / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(video, cropX, cropY, cropSize, cropSize, -cropSize / 2, -cropSize / 2, cropSize, cropSize);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}
