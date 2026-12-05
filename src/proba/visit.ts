// Pitypang kiegészítés: egy kamera, egy telefon, szerver nélkül. A kör (3 nyíl) állapota.

import { DartTracker } from '../server/scoring/tracker';
import { THROW_WINDOW_DART_RADIUS } from '../shared/vision/constants';
import type { BoardTip } from '../shared/vision/types';
import { labelsAround, shadowCandidates, type CameraPosition, type Point } from './geometry';

export type DartSource = 'kamera' | 'javitott' | 'valasztott' | 'kezi';

export interface Dart {
  id: number;
  label: string;
  source: DartSource;
  /** Amit a kamera eredetileg mondott; kézi nyílnál nincs. */
  cameraLabel?: string;
  position?: Point;
  confidence?: number;
}

export type Question =
  | { type: 'drot'; dartId: number; options: string[] }
  | { type: 'takaras'; options: string[] };

export const STRONG_TIP = 0.8;
export const WEAK_TIP = 0.5;

export function pointsOf(label: string): number {
  if (label === 'DB') return 50;
  if (label === 'SB') return 25;
  const match = label.match(/^([SDT])(\d+)$/);
  return match ? Number(match[2]) * ({ S: 1, D: 2, T: 3 }[match[1] as 'S' | 'D' | 'T']) : 0;
}

export class Visit {
  darts: Dart[] = [];
  question: Question | null = null;
  boardEmpty = true;
  /** A kör le van zárva, de a tábla még nem volt üres: a bent lévő nyilak nem számolnak újra. */
  waitingForClear = false;
  /** Hány mm-en belüli drótnál kérdezzen. 0 = soha. */
  askRadiusMm = 1.5;
  private tracker = new DartTracker();
  private nextId = 1;

  /** Egy képkocka eredménye. Visszaadja az újonnan beírt nyilakat. */
  frame(tips: BoardTip[], camera: CameraPosition | null): Dart[] {
    const strong = tips.filter((t) => t.confidence >= STRONG_TIP);
    if (strong.length === 0) {
      this.boardEmpty = true;
      if (this.question?.type === 'takaras') this.question = null;
      if (this.waitingForClear) {
        this.waitingForClear = false;
        this.tracker.reset();
      }
      return [];
    }
    this.boardEmpty = false;
    if (this.waitingForClear) return [];

    const fresh = this.tracker.ingest([{ deviceId: 'cam', tips: strong }]);
    const added: Dart[] = [];
    for (const found of fresh) {
      const position = { x: found.x, y: found.y };
      // Ha a takart nyilat már kézzel beírták, és később mégis látszik: ne kerüljön be kétszer.
      const twin = this.darts.find((d) => !d.position && d.source === 'valasztott' && d.label === found.score.label);
      if (twin) {
        twin.position = position;
        continue;
      }
      if (this.darts.length >= 3) break;
      const dart: Dart = {
        id: this.nextId++,
        label: found.score.label,
        cameraLabel: found.score.label,
        source: 'kamera',
        position,
        confidence: found.confidence,
      };
      this.darts.push(dart);
      added.push(dart);
      const around = this.askRadiusMm > 0 ? labelsAround(position, this.askRadiusMm) : [];
      this.question = around.length > 1 ? { type: 'drot', dartId: dart.id, options: around.slice(0, 4) } : null;
    }

    if (fresh.length === 0 && this.missedThrow(strong)) {
      this.question = { type: 'takaras', options: this.hiddenOptions(tips, camera) };
    }
    return added;
  }

  /** Volt mozgás, minden ismert nyíl látszik, új hegy nincs: lehet, hogy takarásba érkezett egy. */
  private missedThrow(strong: BoardTip[]): boolean {
    const known = this.darts.filter((d) => d.position);
    if (known.length === 0 || this.darts.length >= 3) return false;
    return known.every((d) =>
      strong.some((t) => Math.hypot(t.x - d.position!.x, t.y - d.position!.y) < THROW_WINDOW_DART_RADIUS));
  }

  private hiddenOptions(tips: BoardTip[], camera: CameraPosition | null): string[] {
    const known = this.darts.filter((d) => d.position);
    // Először a halvány, de még nem ismert hegyek.
    const faint = tips
      .filter((t) => t.confidence >= WEAK_TIP && t.confidence < STRONG_TIP)
      .filter((t) => known.every((d) => Math.hypot(t.x - d.position!.x, t.y - d.position!.y) >= THROW_WINDOW_DART_RADIUS))
      .sort((a, b) => b.confidence - a.confidence)
      .map((t) => labelsAround(t, 0)[0]);
    const weights = new Map<string, number>();
    for (const dart of known) {
      const found = camera
        ? shadowCandidates(dart.position!, camera)
        : new Map(labelsAround(dart.position!, 8).map((label) => [label, 1]));
      for (const [label, weight] of found) weights.set(label, (weights.get(label) ?? 0) + weight);
    }
    const shadow = [...weights].sort((a, b) => b[1] - a[1]).map(([label]) => label);
    return [...new Set([...faint, ...shadow])].filter((label) => label !== 'miss').slice(0, 4);
  }

  /** Válasz a kérdésre. */
  answer(label: string): void {
    const question = this.question;
    if (!question) return;
    this.question = null;
    if (question.type === 'drot') {
      const dart = this.darts.find((d) => d.id === question.dartId);
      if (dart) this.set(dart.id, label);
    } else if (this.darts.length < 3) {
      this.darts.push({ id: this.nextId++, label, source: 'valasztott' });
    }
  }

  dismiss(): void {
    this.question = null;
  }

  add(label: string): void {
    if (this.darts.length >= 3) return;
    this.darts.push({ id: this.nextId++, label, source: 'kezi' });
    this.question = null;
  }

  set(id: number, label: string): void {
    const dart = this.darts.find((d) => d.id === id);
    if (!dart) return;
    dart.label = label;
    if (dart.cameraLabel !== undefined) dart.source = label === dart.cameraLabel ? 'kamera' : 'javitott';
    if (this.question?.type === 'drot' && this.question.dartId === id) this.question = null;
  }

  /** Törli a nyilat. A követő emlékszik rá, ezért a még bent lévő nyíl nem kerül vissza magától. */
  remove(id: number): void {
    this.darts = this.darts.filter((d) => d.id !== id);
    this.question = null;
  }

  /** Lezárja a kört, a hiányzó nyilak mellé dobásnak számítanak. */
  close(): Dart[] {
    while (this.darts.length < 3) this.darts.push({ id: this.nextId++, label: 'miss', source: 'kezi' });
    const closed = this.darts;
    this.darts = [];
    this.question = null;
    if (this.boardEmpty) this.tracker.reset();
    else this.waitingForClear = true;
    return closed;
  }

  reset(): void {
    this.darts = [];
    this.question = null;
    this.waitingForClear = false;
    this.boardEmpty = true;
    this.tracker.reset();
  }
}
