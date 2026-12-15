'use client';

/**
 * 指定スポットの正規化座標をマップ visible エリアの中央へ smooth scroll するフック。
 *
 * 役割（操作モデルの主役）:
 *  - チャット応答で出たチップをタップしたとき、その番号のピンを画面中央へ持ってくる。
 *  - zoom は変えず pan のみ。ユーザーが手で決めた拡大率を尊重する。
 *  - zoom を変えないのでコンテンツ寸法が再計算されず、effect 内で直接
 *    scrollTo({ behavior:'smooth' }) を呼べる（useLayoutEffect の二段構えは不要）。
 *  - 同じ spot id を連続タップしても再パンするよう、呼び出し側は nonce 入りの `signature` を渡す。
 *  - target が null のときは no-op。
 */
import { useEffect, useRef, type RefObject } from 'react';
import { centerPointScroll, resolveMapAspectRatio } from './mapGeometry';
import { prefersReducedMotion } from './useReducedMotion';

interface Point {
  x: number;
  y: number;
}

export interface UsePanToSpotOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  // 現在の zoom（座標計算のみに使用。変化では再パンしない）
  zoom: number;
  // パン先の正規化座標。null のとき何もしない
  target: Point | null;
  // マップ画像の width / height
  mapAspectRatio?: number;
  // 検索バーが覆う高さ px（visible 中央の算出にのみ使う）
  topInsetPx?: number;
  // シートが覆う高さ vh（visible 中央の算出にのみ使う）
  bottomInsetVh?: number;
  // 再パンのトリガキー。spot id + nonce 等で「同一スポット連続タップ」も区別する
  signature: string;
}

export function usePanToSpot({
  scrollRef,
  zoom,
  target,
  mapAspectRatio: rawMapAspectRatio,
  topInsetPx = 0,
  bottomInsetVh = 0,
  signature,
}: UsePanToSpotOptions): void {
  // 未設定だけでなく 0・NaN・無限大も既定の 4:3 にそろえ、描画と同じ縦横比で計算する
  const mapAspectRatio = resolveMapAspectRatio(rawMapAspectRatio);
  // 最新の zoom を ref に保持し、deps は signature だけに絞る（パン中の zoom 変化で再発火させない）
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // 最新の target も ref で参照（座標オブジェクト自体の変化では再パンしない）
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    const t = targetRef.current;
    if (!t) return;
    const el = scrollRef.current;
    if (!el) return;
    const scroll = centerPointScroll(
      el,
      t,
      zoomRef.current,
      mapAspectRatio,
      topInsetPx,
      bottomInsetVh
    );
    if (!scroll) return;
    // モーション低減時は smooth スクロール（画面が滑る動き）を避けて auto で瞬間移動する。
    el.scrollTo({
      left: scroll.left,
      top: scroll.top,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    // signature 変化のみで再パン。target / inset / aspect の変化は明示トリガにしない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}
