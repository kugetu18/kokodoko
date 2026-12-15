// シード固定の擬似乱数（mulberry32）と、評価データのハッシュ。
// 同じシードなら同じ列を返す（評価の再現性のため）。
import { createHash } from 'node:crypto';

export interface Rng {
  /** [0, 1) の一様乱数。 */
  next(): number;
  /** min 以上 max 以下の整数。 */
  int(min: number, max: number): number;
  /** 配列から 1 つ選ぶ（空配列は throw）。 */
  pick<T>(items: readonly T[]): T;
  /** 並べ替えた新しい配列を返す（元の配列は変えない）。 */
  shuffle<T>(items: readonly T[]): T[];
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new Error('pick: 空の配列からは選べません');
      return items[int(0, items.length - 1)];
    },
    shuffle<T>(items: readonly T[]): T[] {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

/** 値を JSON にした SHA-256（16 進）。データと問題セットの同一性の確認に使う。 */
export function sha256OfJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
