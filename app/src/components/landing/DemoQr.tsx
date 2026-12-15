/**
 * デモの来館者画面をひらく QR コード。
 *
 * - サーバー側で描く（'use client' を付けない）。点の並びは landingQr.ts で作り、ここでは <svg> に入れるだけ。
 * - 地は白、点は製品の濃い緑。色を逆にしない（白い点に暗い地の QR は、読めないカメラがあるため）。
 *   白い地は SVG の中に描くので、周りの白い余白（4 点）は、置いた箱の色に左右されない。
 *   色は属性で付ける（地は fill の値、点は currentColor）。CSS が読めなくても、白地に黒の読める QR のまま残るように
 *   （class で fill を付けると、CSS が無いとき地も点も既定の黒になり、真っ黒の四角になる）。
 * - 160px で出す。URL が 64 文字ほどなら 37×37 点（余白を足して 45 点）で 1 点が約 3.5px になり、
 *   画面に映した QR をスマートフォンで読める大きさになる。URL が長くなると点が増えて 1 点が小さくなるので、大きさを見直す。
 * - 読み上げでは 1 枚の画像として読む（role="img" と aria-label）。押せる要素は置かない。
 */
import { buildDemoQrShape } from './landingQr';

// 画面での 1 辺の大きさ（px）。className の h-40 w-40 と同じ値
const DEMO_QR_SIZE_PX = 160;

export default function DemoQr({ url }: { url: string }) {
  const { viewBoxSize, path } = buildDemoQrShape(url);
  return (
    <svg
      role="img"
      aria-label="デモの来館者画面をひらく QR コード"
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      width={DEMO_QR_SIZE_PX}
      height={DEMO_QR_SIZE_PX}
      shapeRendering="crispEdges"
      className="h-40 w-40 shrink-0 text-brand-green"
    >
      <rect width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
      <path d={path} fill="currentColor" />
    </svg>
  );
}
