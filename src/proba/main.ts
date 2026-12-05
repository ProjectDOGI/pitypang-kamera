// Pitypang próbaoldal: egy telefon, egy kamera, szerver nélkül.

import { loadSettings } from '../client/lib/scorerStorage';
import type { Rotation } from '../client/vision/rotate';
import { createVisionRuntime, type FrameInfo } from '../client/vision/visionRuntime';
import { boardToNormalized, invertMatrix3x3 } from '../shared/vision/homography';
import { sliderValueToLensK1 } from '../shared/vision/lensDistortion';
import { BOARD_CENTER, BOARD_MAX, NORMALIZED_RADII } from '../shared/boardGeometry';
import type { Matrix3x3 } from '../shared/vision/types';
import { cameraPosition } from './geometry';
import { addSample, boardImage, clearSamples, countSamples, exportSamples, labelSamples } from './recorder';
import { pointsOf, Visit, WEAK_TIP, type Dart } from './visit';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>('video');
const overlay = $<HTMLCanvasElement>('overlay');

const visit = new Visit();
let total = 0;
let lastFrame: FrameInfo | null = null;
let sampleIds: number[] = [];
let editing: number | 'new' | null = null;
let multiplier = 'S';
let recording = false;
let rotation: Rotation = 0;

const statistics = { nyilak: 0, kameraJo: 0, javitott: 0, valasztott: 0, kezi: 0, drotKerdes: 0, takarasKerdes: 0, korok: 0 };

const name = (label: string) =>
  label === 'miss' ? 'Mellé' : label === 'SB' ? '25' : label === 'DB' ? 'Bull' : label.startsWith('S') ? label.slice(1) : label;

const status = (text: string) => { $('status').textContent = text; };

const runtime = createVisionRuntime({
  video,
  onStatus: (s) => { if (s.stage === 'error') status(`Hiba: ${s.text}`); else if (s.stage === 'model') status('Modell betöltése…'); },
  onFrame: (frame) => {
    lastFrame = frame;
    draw(frame.result?.homography ?? null);
    status(frame.result
      ? `Tábla rendben (${frame.result.boardKeypoints}/8 pont, ${Math.round(frame.ms)} ms)`
      : 'Nem látom elég jól a táblát.');
  },
  onTips: (tips) => {
    const frame = lastFrame;
    if (!frame?.result) return;
    const { homography } = frame.result;
    const before = visit.question;
    const added = visit.frame(tips, cameraPosition(homography));
    const question = visit.question;
    const newQuestion = question && question !== before;
    if (newQuestion) statistics[question.type === 'drot' ? 'drotKerdes' : 'takarasKerdes']++;

    const hidden = newQuestion && question.type === 'takaras';
    if (recording && (added.length || hidden)) void record(frame, added, hidden ? 'takaras' : 'nyil');
    if (added.length) navigator.vibrate?.(40);

    // Kiszedés: ha mindhárom nyíl megvan és nincs nyitott kérdés, a kör magától lezárul.
    if (visit.boardEmpty && visit.darts.length === 3 && !visit.question) closeVisit('kiveves');
    else render();
  },
});
// A halvány hegyek is kellenek a javaslatokhoz; a beírás küszöbét a Visit kezeli.
runtime.setThresholds({ tip: WEAK_TIP });

async function record(frame: FrameInfo, added: Dart[], event: 'nyil' | 'takaras') {
  const homography = frame.result!.homography;
  const lens = runtime.lensCalibration;
  const keypoints = frame.keypoints.filter((k) => k[2] >= WEAK_TIP);
  const dartIds = added.map((d) => d.id);
  const picture = boardImage(video, homography, lens, rotation);
  try {
    const image = await picture;
    if (!image) return;
    const id = await addSample({ time: new Date().toISOString(), event, dartIds, keypoints, homography, lens, rotation, image });
    sampleIds.push(id as number);
    await updateCount();
  } catch {
    status('A képet nem sikerült menteni (tele a tárhely?).');
  }
}

/** A látott tábla rajza a képre: ha a vonalak a drótokon ülnek, jó az illesztés. */
function draw(homography: Matrix3x3 | null) {
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  const inverse = homography && invertMatrix3x3(homography);
  if (!inverse) return;
  const k1 = sliderValueToLensK1(runtime.lensCalibration);
  const point = (radius: number, degrees: number) => {
    const a = (degrees * Math.PI) / 180;
    const p = boardToNormalized(
      [BOARD_CENTER + radius * BOARD_MAX * Math.sin(a), BOARD_CENTER + radius * BOARD_MAX * Math.cos(a)], inverse, k1);
    return p ? [p[0] * overlay.width, p[1] * overlay.height] as const : null;
  };
  ctx.strokeStyle = 'rgba(255,230,0,.8)';
  ctx.lineWidth = 1;
  const line = (points: (readonly [number, number] | null)[]) => {
    ctx.beginPath();
    for (const p of points) if (p) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
  };
  const R = NORMALIZED_RADII;
  for (const radius of [R.doubleOuter, R.doubleInner, R.tripleOuter, R.tripleInner, R.outerBull]) {
    line(Array.from({ length: 73 }, (_, i) => point(radius, i * 5)));
  }
  for (let i = 0; i < 20; i++) line([point(R.outerBull, 9 + i * 18), point(R.doubleOuter, 9 + i * 18)]);
}

function button(label: string, onClick: () => void, small = ''): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  if (small) element.appendChild(Object.assign(document.createElement('small'), { textContent: small }));
  element.addEventListener('click', onClick);
  return element;
}

const SOURCE = { kamera: 'kamera', javitott: 'javítva', valasztott: 'választva', kezi: 'kézzel' };

function render() {
  const slots = [0, 1, 2].map((i) => {
    const dart = visit.darts[i];
    return dart
      ? button(name(dart.label), () => openKeypad(dart.id), SOURCE[dart.source])
      : button('–', () => openKeypad('new'), `${i + 1}. nyíl`);
  });
  $('darts').replaceChildren(...slots);
  const sum = visit.darts.reduce((s, d) => s + pointsOf(d.label), 0);
  $('sum').textContent = String(sum);
  $('total').textContent = String(total);

  const question = visit.question;
  $('question').hidden = !question;
  if (question) {
    $('questionText').textContent = question.type === 'drot'
      ? `Drót közelében: ${name(visit.darts.find((d) => d.id === question.dartId)?.label ?? 'miss')} került be. Melyik a jó?`
      : 'Mozgást láttam, új nyilat nem. Ha dobtál, hova ment?';
    $('questionOptions').replaceChildren(
      ...question.options.map((label) => button(name(label), () => { visit.answer(label); render(); })),
      button('Más', () => openKeypad(question.type === 'drot' ? question.dartId : 'new')),
      ...(question.type === 'takaras'
        ? [button('Mellé', () => { visit.answer('miss'); render(); }), button('Nem dobtam', () => { visit.dismiss(); render(); })]
        : []),
    );
  }

  const share = statistics.nyilak ? Math.round((100 * statistics.kameraJo) / statistics.nyilak) : 0;
  $('stats').textContent =
    `Körök: ${statistics.korok} · nyilak: ${statistics.nyilak} · kamera magától: ${statistics.kameraJo} (${share}%) · `
    + `javítva: ${statistics.javitott} · választva: ${statistics.valasztott} · kézzel: ${statistics.kezi} · `
    + `kérdés drótnál: ${statistics.drotKerdes}, takarásnál: ${statistics.takarasKerdes}`;
}

function openKeypad(target: number | 'new') {
  editing = target;
  setMultiplier('S');
  $('keypadTitle').textContent = target === 'new' ? 'Új nyíl' : 'Javítás';
  $('remove').hidden = target === 'new';
  $('keypad').hidden = false;
  $('keypad').scrollIntoView({ block: 'nearest' });
}

function closeKeypad() {
  editing = null;
  $('keypad').hidden = true;
}

function choose(label: string) {
  if (editing === 'new') {
    if (visit.question?.type === 'takaras') visit.answer(label);
    else visit.add(label);
  } else if (editing !== null) {
    visit.set(editing, label);
  }
  closeKeypad();
  render();
}

function setMultiplier(value: string) {
  multiplier = value;
  for (const b of $('multipliers').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.m === value));
}

function closeVisit(confirmedBy: 'gomb' | 'kiveves') {
  const darts = visit.close();
  closeKeypad();
  statistics.korok++;
  for (const dart of darts) {
    statistics.nyilak++;
    total += pointsOf(dart.label);
    if (dart.source === 'kamera') statistics.kameraJo++;
    else statistics[dart.source]++;
  }
  const ids = sampleIds;
  sampleIds = [];
  if (ids.length) void labelSamples(ids, darts, confirmedBy);
  render();
}

async function updateCount() {
  try { $('count').textContent = String(await countSamples()); } catch { /* privát mód */ }
}

// A forgatást kameránként megjegyezzük, hogy ne kelljen újra beállítani.
const rotationKey = () => `pitypang-forgatas:${runtime.camera.label}`;

function setRotation(value: Rotation) {
  rotation = value;
  runtime.setRotation(value);
  // Az előnézet is fordul, így a rávetített vonalak a helyükön maradnak.
  video.style.transform = `rotate(${value}deg)`;
  $('rotate').textContent = `Kép forgatása (${value}°)`;
  draw(null);
}

async function startCamera(deviceId?: string) {
  const startButton = $<HTMLButtonElement>('start');
  startButton.disabled = true;
  try {
    let back: string | undefined;
    if (!deviceId) {
      // Engedélykérés; a kamerák neve csak utána látszik.
      const probe = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      back = probe.getVideoTracks()[0]?.getSettings().deviceId;
      probe.getTracks().forEach((t) => t.stop());
    }
    const cameras = await runtime.listCameras();
    // Sorrend: a most választott, a legutóbb használt, a telefon hátlapi kamerája.
    const lastUsed = loadSettings().camera;
    const chosen = cameras.find((c) => c.deviceId === deviceId)
      ?? cameras.find((c) => c.label === lastUsed)
      ?? cameras.find((c) => c.deviceId === back)
      ?? runtime.preferredCamera(cameras);
    if (!chosen) throw new Error('Nem találtam kamerát.');
    $('camera').replaceChildren(...cameras.map((c, i) =>
      new Option(c.label || `Kamera ${i + 1}`, c.deviceId, false, c.deviceId === chosen.deviceId)));
    await runtime.start(chosen.deviceId);
    startButton.hidden = true;
    let saved = 0;
    try { saved = Number(localStorage.getItem(rotationKey())) || 0; } catch { /* letiltott tárhely */ }
    setRotation(([90, 180, 270].includes(saved) ? saved : 0) as Rotation);
    $('rotateRow').hidden = false;
    status('Fut. Az egész tábla legyen a négyzetben, a 20-as felül.');
    setupZoom();
    void navigator.wakeLock?.request('screen').catch(() => {});
    void runtime.infer();
  } catch (error) {
    status(`Nem sikerült: ${error instanceof Error ? error.message : String(error)}`);
    startButton.hidden = false;
  } finally {
    startButton.disabled = false;
  }
}

function setupZoom() {
  const zoom = $<HTMLInputElement>('zoom');
  const range = runtime.camera.zoomRange();
  zoom.disabled = !range;
  if (!range) return;
  zoom.min = String(range.min);
  zoom.max = String(range.max);
  zoom.step = String(range.step);
  zoom.value = String(runtime.camera.storedZoom() ?? range.min);
}

$('start').addEventListener('click', () => void startCamera());
$('rotate').addEventListener('click', () => {
  // Menet közbeni forgatásnál a bent lévő nyilak helye érvénytelen, ezért a kör újraindul.
  if (visit.darts.length && !confirm('A forgatás törli a mostani kört. Mehet?')) return;
  setRotation(((rotation + 90) % 360) as Rotation);
  try { localStorage.setItem(rotationKey(), String(rotation)); } catch { /* letiltott tárhely */ }
  visit.reset();
  sampleIds = [];
  closeKeypad();
  render();
  void runtime.infer();
});
$('camera').addEventListener('change', (e) => void startCamera((e.target as HTMLSelectElement).value));
$('zoom').addEventListener('change', (e) => {
  void runtime.camera.applyZoom(Number((e.target as HTMLInputElement).value)).then(() => runtime.infer());
});
$('model').addEventListener('change', (e) => {
  runtime.setModel((e.target as HTMLSelectElement).value);
  const current = $<HTMLSelectElement>('camera').value;
  if (runtime.camera.active) void startCamera(current);
});
$('lens').addEventListener('input', (e) => {
  const value = Number((e.target as HTMLInputElement).value);
  runtime.setLensCalibration(value);
  $('lensValue').textContent = String(value);
});
$('lens').addEventListener('change', () => void runtime.infer());
$('ask').addEventListener('change', (e) => { visit.askRadiusMm = Number((e.target as HTMLSelectElement).value); });
$('record').addEventListener('change', (e) => { recording = (e.target as HTMLInputElement).checked; });
$('close').addEventListener('click', () => closeVisit('gomb'));
$('reset').addEventListener('click', () => {
  if (!confirm('Nullázod a pontokat?')) return;
  visit.reset();
  total = 0;
  sampleIds = [];
  closeKeypad();
  render();
});
$('numbers').replaceChildren(...Array.from({ length: 20 }, (_, i) =>
  button(String(i + 1), () => choose(`${multiplier}${i + 1}`))));
for (const b of $('multipliers').querySelectorAll('button')) b.addEventListener('click', () => setMultiplier(b.dataset.m!));
for (const b of $('keypad').querySelectorAll<HTMLButtonElement>('button[data-label]')) {
  b.addEventListener('click', () => choose(b.dataset.label!));
}
$('cancel').addEventListener('click', closeKeypad);
$('remove').addEventListener('click', () => {
  if (typeof editing === 'number') visit.remove(editing);
  closeKeypad();
  render();
});
$('export').addEventListener('click', () => void (async () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await exportSamples(statistics));
  link.download = `pitypang-proba-${new Date().toISOString().slice(0, 10)}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
})());
$('wipe').addEventListener('click', () => {
  if (!confirm('Törlöd az összes mentett képet erről a telefonról?')) return;
  sampleIds = [];
  void clearSamples().then(updateCount);
});

render();
void updateCount();
