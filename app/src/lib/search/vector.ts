/**
 * ベクトルの計算（純関数）。cosine は L2 正規化したベクトルどうしの内積で求める。
 */

/**
 * L2 正規化して Float32Array で返す。ゼロベクトル・空・有限でない要素を含むものは向きが定まらないので null
 * （呼び出し側は「ベクトルが無い」ものとして扱う）。
 */
export function l2Normalize(vector: ArrayLike<number>): Float32Array | null {
  const n = vector.length;
  if (n === 0) return null;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const x = vector[i];
    if (!Number.isFinite(x)) return null;
    sumSq += x * x;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0 || !Number.isFinite(norm)) return null;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = vector[i] / norm;
  return out;
}

/** 内積。長さが違えば RangeError（次元の不一致は呼び出し側で先に除く）。 */
export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) {
    throw new RangeError(`ベクトルの長さが違います（${a.length} と ${b.length}）`);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** 0〜1 に丸める。NaN は 0。 */
export function clamp01(x: number): number {
  if (Number.isNaN(x)) return 0;
  return Math.min(1, Math.max(0, x));
}
