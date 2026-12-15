import { create } from 'qrcode';
import { describe, expect, it } from 'vitest';
import { DEMO_QR_ERROR_CORRECTION, DEMO_QR_QUIET_ZONE, buildDemoQrShape } from './landingQr';

// 本番の URL に近い長さの URL（オリジン + デモのリンク先の形）
const URL_SAMPLE = 'https://app-example-1234567890-an.a.run.app/g/anchor_mxn07x2xkg9m7n';

// path の 1 つの長方形の書き方（M<x> <y>h<幅>v1H<x>z）。これ以外の書き方が混ざっていないことも確かめる
const RECT_PATTERN = /M(\d+) (\d+)h(\d+)v1H(\d+)z/g;

// path を点の並び（行ごとの真偽の表。余白を除いた座標）に戻す。描いた形を、qrcode の点の並びと突き合わせるため
function decodePath(path: string, moduleCount: number): boolean[][] {
  const grid = Array.from({ length: moduleCount }, () => Array<boolean>(moduleCount).fill(false));
  for (const [, x, y, width, back] of path.matchAll(RECT_PATTERN)) {
    // 長方形は左上から右へ幅の分だけ進み、1 下がって、同じ x へ戻る形でなければならない
    expect(back).toBe(x);
    const col = Number(x) - DEMO_QR_QUIET_ZONE;
    const row = Number(y) - DEMO_QR_QUIET_ZONE;
    // 余白（周りの 4 点）には何も描かない
    expect(row).toBeGreaterThanOrEqual(0);
    expect(row).toBeLessThan(moduleCount);
    expect(col).toBeGreaterThanOrEqual(0);
    expect(col + Number(width)).toBeLessThanOrEqual(moduleCount);
    for (let c = col; c < col + Number(width); c++) {
      // 同じ点を 2 度描かない（重なりがあれば、まとめ方の誤り）
      expect(grid[row][c]).toBe(false);
      grid[row][c] = true;
    }
  }
  return grid;
}

// qrcode が作る点の並び（同じ誤り訂正の強さ）を、行ごとの真偽の表にする
function expectedGrid(text: string): boolean[][] {
  const { modules } = create(text, { errorCorrectionLevel: DEMO_QR_ERROR_CORRECTION });
  return Array.from({ length: modules.size }, (_, row) =>
    Array.from({ length: modules.size }, (_, col) => modules.get(row, col) === 1),
  );
}

describe('buildDemoQrShape', () => {
  // 点の数と viewBox の大きさ（点の数 + 両側の余白）
  it('点の数は qrcode と同じで、viewBox は両側に 4 点ずつの余白を足した大きさ', () => {
    const shape = buildDemoQrShape(URL_SAMPLE);
    const { modules } = create(URL_SAMPLE, { errorCorrectionLevel: DEMO_QR_ERROR_CORRECTION });
    expect(DEMO_QR_QUIET_ZONE).toBe(4);
    expect(shape.moduleCount).toBe(modules.size);
    expect(shape.viewBoxSize).toBe(modules.size + 8);
  });

  // 描いた path を点の並びに戻すと、qrcode が作った点の並びと 1 点も違わない（その URL を表す QR を描いている）
  it.each([
    ['本番に近い長さの URL', URL_SAMPLE],
    ['短い URL', 'https://a.example/g/a'],
    ['長い URL', `https://app.example.com/g/${'a'.repeat(64)}`],
  ])('%s: path が qrcode の点の並びと一致する', (_name, text) => {
    const shape = buildDemoQrShape(text);
    expect(decodePath(shape.path, shape.moduleCount)).toEqual(expectedGrid(text));
  });

  // path には決めた形の長方形だけが並ぶ（ほかの命令や文字が混ざらない）
  it('path は決めた形の長方形だけでできている', () => {
    const { path } = buildDemoQrShape(URL_SAMPLE);
    expect(path).not.toBe('');
    expect(path.replace(RECT_PATTERN, '')).toBe('');
  });

  // 3 つの角の位置合わせの四角（外周 7×7 が黒、その内側 1 周が白、中の 3×3 が黒）が描かれている
  it('3 つの角に位置合わせの四角がある', () => {
    const shape = buildDemoQrShape(URL_SAMPLE);
    const grid = decodePath(shape.path, shape.moduleCount);
    const far = shape.moduleCount - 7;
    for (const [top, left] of [
      [0, 0],
      [0, far],
      [far, 0],
    ]) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const ring = Math.min(r, c, 6 - r, 6 - c);
          expect({ top, left, r, c, dark: grid[top + r][left + c] }).toEqual({ top, left, r, c, dark: ring !== 1 });
        }
      }
    }
  });

  // 同じ URL なら同じ形、違う URL なら違う形（要求のたびに作っても結果が揺れない）
  it('同じ URL なら同じ形、違う URL なら違う形', () => {
    expect(buildDemoQrShape(URL_SAMPLE)).toEqual(buildDemoQrShape(URL_SAMPLE));
    expect(buildDemoQrShape(URL_SAMPLE).path).not.toBe(buildDemoQrShape(`${URL_SAMPLE}x`).path);
  });
});
