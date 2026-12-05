import { describe, expect, it } from 'vitest';
import { BOARD_CENTER } from '../../src/shared/boardGeometry';
import { scoreFromBoardCoords } from '../../src/shared/scoring';
import { invertMatrix3x3 } from '../../src/shared/vision/homography';
import type { Matrix3x3 } from '../../src/shared/vision/types';
import { cameraPosition, labelsAround, shadowCandidates, UNITS_PER_MM, type CameraPosition } from '../../src/proba/geometry';
import { Visit } from '../../src/proba/visit';
import { crc32 } from '../../src/proba/zip';

/** Mesterséges kamera, amely a tábla közepére néz: image→board homográfia. */
function homographyFor(c: CameraPosition, f = 1.5): Matrix3x3 {
  const norm = (v: number[]) => v.map((x) => x / Math.hypot(...v));
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = norm([-c.x, -c.y, -c.z]);
  const right = norm(cross(forward, [0, 1, 0]));
  const down = cross(forward, right);
  const R = [right, down, forward];
  const t = R.map((r) => -(r[0] * c.x + r[1] * c.y + r[2] * c.z));
  // board units → mm → kamera → kép
  const mm = [[1 / UNITS_PER_MM, 0, -BOARD_CENTER / UNITS_PER_MM], [0, 1 / UNITS_PER_MM, -BOARD_CENTER / UNITS_PER_MM], [0, 0, 1]];
  const P = R.map((r, i) => [r[0], r[1], t[i]]);
  const K = [[f, 0, 0.5], [0, f, 0.5], [0, 0, 1]];
  const mul = (a: number[][], b: number[][]) => a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
  return invertMatrix3x3(mul(K, mul(P, mm)) as Matrix3x3)!;
}

const at = (xMm: number, yMm: number) => ({ x: BOARD_CENTER + xMm * UNITS_PER_MM, y: BOARD_CENTER + yMm * UNITS_PER_MM });
const tip = (xMm: number, yMm: number, confidence = 0.95) => ({ ...at(xMm, yMm), confidence });

describe('próbaoldal: geometria', () => {
  it.each([
    { x: -300, y: 100, z: 500 },
    { x: 250, y: 250, z: 400 },
    { x: 20, y: -350, z: 600 },
  ])('visszaszámolja a kamera helyét %o', (camera) => {
    const found = cameraPosition(homographyFor(camera))!;
    expect(found.x).toBeCloseTo(camera.x, 0);
    expect(found.y).toBeCloseTo(camera.y, 0);
    expect(found.z).toBeCloseTo(camera.z, 0);
  });

  it('a takarási sáv a kamerával ellentétes irányba indul', () => {
    // Kamera balra: a középtől jobbra lévő mezők takartak (6-os oldal), a 11-es nem.
    const labels = [...shadowCandidates(at(50, 0), { x: -400, y: 0, z: 400 }).keys()];
    expect(labels).toContain('S6');
    expect(labels.some((l) => l.endsWith('11'))).toBe(false);
  });

  it('drótnál több mezőt ad, mező közepén egyet', () => {
    expect(labelsAround(at(0, 60), 1.5)).toEqual(['S20']);
    expect(labelsAround(at(0, 97.5), 1.5).sort()).toEqual(['S20', 'T20']);
  });
});

describe('próbaoldal: kör', () => {
  const camera = { x: -400, y: 0, z: 400 };

  it('egy nyilat egyszer ír be, és takarásnál kérdez', () => {
    const visit = new Visit();
    expect(visit.frame([tip(0, 60)], camera)).toHaveLength(1);
    expect(visit.question).toBeNull();
    expect(visit.frame([tip(0, 60)], camera)).toHaveLength(0);
    expect(visit.question?.type).toBe('takaras');
    visit.answer('S20');
    expect(visit.darts.map((d) => d.source)).toEqual(['kamera', 'valasztott']);
    // Később mégis látszik: nem kerül be harmadiknak.
    visit.frame([tip(0, 60), tip(6, 66)], camera);
    expect(visit.darts).toHaveLength(2);
  });

  it('drótnál választást kér, és javítottnak jelöli', () => {
    const visit = new Visit();
    visit.frame([tip(0, 97.5)], camera);
    expect(visit.question?.type).toBe('drot');
    const other = scoreFromBoardCoords(at(0, 97.5).x, at(0, 97.5).y).label === 'T20' ? 'S20' : 'T20';
    visit.answer(other);
    expect(visit.darts[0]).toMatchObject({ label: other, source: 'javitott' });
  });

  it('a halvány hegyet nem írja be, de javaslatnak elöl hozza', () => {
    const visit = new Visit();
    visit.frame([tip(0, 60)], camera);
    visit.frame([tip(0, 60), tip(60, 0, 0.6)], camera);
    expect(visit.darts).toHaveLength(1);
    expect(visit.question?.options[0]).toBe('S6');
  });

  it('lezárás után a bent maradt nyíl nem számít újra', () => {
    const visit = new Visit();
    visit.frame([tip(0, 60)], camera);
    expect(visit.close().map((d) => d.label)).toEqual(['S20', 'miss', 'miss']);
    expect(visit.frame([tip(0, 60)], camera)).toHaveLength(0);
    expect(visit.darts).toHaveLength(0);
    visit.frame([], camera);
    expect(visit.frame([tip(0, 60)], camera)).toHaveLength(1);
  });
});

it('zip ellenőrző összeg', () => {
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
});
