// Tanítóképek: csak ha a kapcsoló be van kapcsolva. A kép a telefonon marad (IndexedDB),
// a tábla körén kívül minden fekete.

import { boardOutline } from '../client/vision/boardMask';
import { getCenterSquareCrop } from '../client/vision/frame';
import { rotatedFrame, type Rotation } from '../client/vision/rotate';
import type { Keypoint, Matrix3x3 } from '../shared/vision/types';
import type { Dart } from './visit';
import { zip } from './zip';

const SIZE = 960;

export interface Sample {
  id?: number;
  time: string;
  event: 'nyil' | 'takaras';
  /** A nyíl(ak) azonosítója a körben, a végleges eredmény ehhez kerül. */
  dartIds: number[];
  keypoints: Keypoint[];
  homography: Matrix3x3;
  lens: number;
  rotation: number;
  /** A kör végleges eredménye a lezáráskor. */
  visit?: { label: string; source: string; cameraLabel?: string; thisFrame: boolean }[];
  confirmedBy?: 'gomb' | 'kiveves';
  image: Blob;
}

/** A modell bemeneti négyzete, a táblán kívül kitakarva. Azonnal rajzol, hogy a képkocka ne csússzon el. */
export function boardImage(video: HTMLVideoElement, homography: Matrix3x3, lens: number, rotation: Rotation): Promise<Blob | null> {
  const outline = boardOutline({ homography, lensCalibration: lens });
  if (!outline) return Promise.resolve(null);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.beginPath();
  for (let i = 0; i < outline.length; i += 2) ctx.lineTo(outline[i] * SIZE, outline[i + 1] * SIZE);
  ctx.closePath();
  ctx.clip();
  const source = rotatedFrame(video, rotation);
  const { cropX, cropY, cropSize } = getCenterSquareCrop(source);
  ctx.drawImage(source, cropX, cropY, cropSize, cropSize, 0, 0, SIZE, SIZE);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('pitypang-proba', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('samples', mode);
    const request = work(transaction.objectStore('samples'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const addSample = (sample: Sample) => run('readwrite', (s) => s.add(sample));
export const countSamples = () => run('readonly', (s) => s.count());
export const clearSamples = () => run('readwrite', (s) => s.clear());

export async function labelSamples(ids: number[], darts: Dart[], confirmedBy: 'gomb' | 'kiveves'): Promise<void> {
  for (const id of ids) {
    const sample = (await run('readonly', (s) => s.get(id))) as Sample | undefined;
    if (!sample) continue;
    sample.visit = darts.map((d) => ({
      label: d.label, source: d.source, cameraLabel: d.cameraLabel, thisFrame: sample.dartIds.includes(d.id),
    }));
    sample.confirmedBy = confirmedBy;
    await run('readwrite', (s) => s.put(sample));
  }
}

export async function exportSamples(statistics: object): Promise<Blob> {
  const samples = (await run('readonly', (s) => s.getAll())) as Sample[];
  const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
  const list: object[] = [];
  for (const { image, ...rest } of samples) {
    const name = `kepek/${String(rest.id).padStart(5, '0')}.jpg`;
    files.push({ name, data: new Uint8Array(await image.arrayBuffer()) });
    list.push({ ...rest, image: name });
  }
  files.push({
    name: 'adatok.json',
    data: new TextEncoder().encode(JSON.stringify({ statistics, samples: list }, null, 1)),
  });
  return zip(files);
}
