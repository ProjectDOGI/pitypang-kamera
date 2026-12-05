// Pitypang kiegészítés: kamerairány a homográfiából, takarási sáv, drótközelség.
// Becslés, valódi táblán még nem mérve.

import { BOARD_CENTER, BOARD_MAX, MM_TO_NORMALIZED } from '../shared/boardGeometry';
import { scoreFromBoardCoords } from '../shared/scoring';
import { invertMatrix3x3 } from '../shared/vision/homography';
import type { Matrix3x3 } from '../shared/vision/types';

export const UNITS_PER_MM = BOARD_MAX * MM_TO_NORMALIZED;

export interface Point { x: number; y: number }

/** A kamera helye mm-ben: x jobbra, y fel a tábla közepétől, z a táblától a dobó felé. */
export interface CameraPosition { x: number; y: number; z: number }

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

/** Ha a fókusztávolság nem számolható (szemből néző kamera), ezt vesszük (kb. 40° látószög). */
const FALLBACK_FOCAL = 1.4;

export function cameraPosition(imageToBoard: Matrix3x3): CameraPosition | null {
  const g = invertMatrix3x3(imageToBoard);
  if (!g) return null;
  // mm → táblaegység → kép (a kép közepére tolva)
  const column = (i: number): V3 => {
    const value = (row: number) => i < 2
      ? g[row][i] * UNITS_PER_MM
      : g[row][0] * BOARD_CENTER + g[row][1] * BOARD_CENTER + g[row][2];
    const w = value(2);
    return [value(0) - 0.5 * w, value(1) - 0.5 * w, w];
  };
  const h1 = column(0);
  const h2 = column(1);
  const h3 = column(2);

  // Zhang: két feltétel a fókusztávolság négyzetének reciprokára (q), legkisebb négyzetekkel.
  const n = Math.hypot(...h1) || 1;
  const a = scale(h1, 1 / n);
  const b = scale(h2, 1 / n);
  const rows: [number, number][] = [
    [a[0] * b[0] + a[1] * b[1], -a[2] * b[2]],
    [a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2, b[2] ** 2 - a[2] ** 2],
  ];
  const den = rows[0][0] ** 2 + rows[1][0] ** 2;
  let q = den > 1e-18 ? (rows[0][0] * rows[0][1] + rows[1][0] * rows[1][1]) / den : 0;
  const focal = q > 0 ? 1 / Math.sqrt(q) : 0;
  if (!(focal > 0.4 && focal < 8)) q = 1 / FALLBACK_FOCAL ** 2;
  const f = 1 / Math.sqrt(q);

  const k = (h: V3): V3 => [h[0] / f, h[1] / f, h[2]];
  let r1 = k(h1);
  let r2 = k(h2);
  let t = k(h3);
  const norm = (Math.hypot(...r1) + Math.hypot(...r2)) / 2;
  if (!(norm > 0)) return null;
  const sign = t[2] < 0 ? -1 : 1;
  r1 = scale(r1, sign / norm);
  r2 = scale(r2, sign / norm);
  t = scale(t, sign / norm);
  const r3 = cross(r1, r2);
  const position = { x: -dot(r1, t), y: -dot(r2, t), z: -dot(r3, t) };
  return Number.isFinite(position.x + position.y + position.z) && position.z > 0 ? position : null;
}

/** Egy átlagos steel nyíl hossza a táblától és a takarás fél szélessége a hegynél / a tollnál. */
const DART_LENGTH_MM = 150;
const HALF_WIDTH_TIP_MM = 5;
const HALF_WIDTH_FLIGHT_MM = 20;

/**
 * Mely mezőkre eshet egy nyílhegy, amelyet a `front` nyíl takar a kamera elől.
 * A nyíl minden magasságát a kamerából a táblára vetíti, és a sávot mintavételezi.
 */
export function shadowCandidates(front: Point, camera: CameraPosition): Map<string, number> {
  const weights = new Map<string, number>();
  const px = (front.x - BOARD_CENTER) / UNITS_PER_MM;
  const py = (front.y - BOARD_CENTER) / UNITS_PER_MM;
  const maxHeight = Math.min(DART_LENGTH_MM, camera.z * 0.7);

  for (let height = 0; height <= maxHeight; height += 3) {
    const stretch = camera.z / (camera.z - height);
    const sx = camera.x + (px - camera.x) * stretch;
    const sy = camera.y + (py - camera.y) * stretch;
    const length = Math.hypot(px - camera.x, py - camera.y) || 1;
    const nx = -(py - camera.y) / length;
    const ny = (px - camera.x) / length;
    const half = HALF_WIDTH_TIP_MM + (HALF_WIDTH_FLIGHT_MM - HALF_WIDTH_TIP_MM) * (height / DART_LENGTH_MM);
    // A hegyhez közeli takarás a valószínűbb.
    const weight = 1 - 0.6 * (height / DART_LENGTH_MM);
    for (const side of [-1, -0.5, 0, 0.5, 1]) {
      const label = scoreFromBoardCoords(
        BOARD_CENTER + (sx + nx * half * side) * UNITS_PER_MM,
        BOARD_CENTER + (sy + ny * half * side) * UNITS_PER_MM,
      ).label;
      weights.set(label, (weights.get(label) ?? 0) + weight);
    }
  }
  return weights;
}

/** A pont `radiusMm` sugarú környezetében előforduló mezők; az első a pont saját mezője. */
export function labelsAround(point: Point, radiusMm: number): string[] {
  const labels = new Set([scoreFromBoardCoords(point.x, point.y).label]);
  const radius = radiusMm * UNITS_PER_MM;
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * 2 * Math.PI;
    labels.add(scoreFromBoardCoords(point.x + radius * Math.cos(angle), point.y + radius * Math.sin(angle)).label);
  }
  return [...labels];
}
