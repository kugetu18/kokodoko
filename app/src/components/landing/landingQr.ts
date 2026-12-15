/**
 * 紹介ページ（/）に置く QR コードの形を作る。
 *
 * - 紹介ページのファイルのうち、qrcode を読み込めるのはこのファイルだけ（eslint.config.mjs で縛っている）。
 *   それも create の 1 つだけ。qrcode の入口はファイルを書く関数（toFile）なども持つので、ほかの名前は使わせない。
 * - サーバーで点の並びを作り、SVG の path の文字列にして返す。画面の部品はそれを <svg> に入れるだけ
 *   （ブラウザーの JavaScript も、画像のファイルも、HTML の文字列の流し込みも使わない）。
 * - 画面の部品（.tsx）は試験から確かめにくいので、計算はこの .ts に置いて試験する。
 */
import { create } from 'qrcode';

// 誤り訂正の強さ。管理画面の QR と同じ M（約 15% の欠けまで読める。強くすると点が増えて細かくなる）
export const DEMO_QR_ERROR_CORRECTION = 'M';

// QR の周りに空ける白い余白の幅（点の数）。読み取りの決まりで、最小 4 点が要る
export const DEMO_QR_QUIET_ZONE = 4;

/** SVG に描くための QR の形 */
export interface DemoQrShape {
  /** QR の 1 辺の点の数（余白を含まない） */
  moduleCount: number;
  /** viewBox の 1 辺の長さ（点の数 + 両側の余白） */
  viewBoxSize: number;
  /** 黒い点を、横に続く点ごとに 1 つの長方形にまとめた path の d */
  path: string;
}

/** 文字列を QR にし、SVG で描ける形（1 点を 1 の大きさとする座標）にする */
export function buildDemoQrShape(text: string): DemoQrShape {
  const { modules } = create(text, { errorCorrectionLevel: DEMO_QR_ERROR_CORRECTION });
  const size = modules.size;

  // 行ごとに左から見て、黒い点が続く所を 1 つの長方形（高さ 1）にまとめる（点ごとに書くより path が短くなる）
  const parts: string[] = [];
  for (let row = 0; row < size; row++) {
    let col = 0;
    while (col < size) {
      if (!modules.get(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < size && modules.get(row, col)) col++;
      const x = start + DEMO_QR_QUIET_ZONE;
      const y = row + DEMO_QR_QUIET_ZONE;
      parts.push(`M${x} ${y}h${col - start}v1H${x}z`);
    }
  }

  return { moduleCount: size, viewBoxSize: size + DEMO_QR_QUIET_ZONE * 2, path: parts.join('') };
}
