'use client';

/**
 * 初期マウント時 / 検索クリア時に、現在地アンカーをマップの visible エリア中央へ
 * 配置するフック。
 *
 * 設計方針（役割の明確化）:
 *  - QR 読み取りで開く画面なので、初期視野の中心は「現在地アンカー」が最も自然。
 *  - 自動で動くのは「ユーザー操作前の初期値」と「ユーザーが押したクリア操作の直接の結果」だけ。
 *    検索結果の非同期到着では発火しない（呼び出し側が signature を更新するタイミングを制御する）。
 *
 * 初回マウント時のみの追加処理（cover zoom）:
 *  - 横長マップは zoom=1.0 だと縦に余白が出るため、画面全体を埋める cover zoom に切り替える。
 *  - zoom を変えるとマップ wrapper の実寸が再レンダー後に確定するため、scroll の適用は
 *    useMapGesture と同じく pendingScrollRef + useLayoutEffect([zoom]) の二段構えにする。
 *  - 検索クリア時は zoom を変えない（ユーザーが手で決めた拡大率を尊重し、pan のみ）。
 *
 * 再実行のトリガ:
 *  - 配列リテラルの参照比較を避けるため `signature` 文字列を deps に置く。
 *  - 初回は `ready`（入れ物の実寸を計測し、地図とスペーサーをその寸法で描画し終えた）まで待つ。
 *    寸法が確定する前の仮の描画で中央に置くと、確定後の描き直しで中身がずれて現在地が中央から外れるため。
 *  - 呼び出し側は初期値で 1 回 + 検索クリアのたびに更新する（例: `anchor:${nonce}`）。
 *
 * スクロール挙動:
 *  - 初回（マウント時）は behavior:'auto' で瞬間配置（初期表示で smooth が見えるのは不自然）。
 *  - 以降（検索クリア時）は behavior:'smooth' で滑らかに戻す。
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { MAX_ZOOM, centerPointScroll, computeCoverZoom, resolveMapAspectRatio } from './mapGeometry';
import { prefersReducedMotion } from './useReducedMotion';

interface Point {
  x: number;
  y: number;
}

export interface UseCenterOnAnchorOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  // 現在の zoom（読むだけ。変化で再センタリングしないよう deps には入れない）
  zoom: number;
  // 初期 cover zoom を設定するための setter（初回マウント時のみ使用）
  setZoom: (next: number) => void;
  // 現在地アンカーの正規化座標 0〜1
  anchor: Point;
  // マップ画像の width / height
  mapAspectRatio?: number;
  // 検索バーが覆う高さ px（visible 中央の算出にのみ使う）
  topInsetPx?: number;
  // シートが覆う高さ vh（visible 中央の算出にのみ使う）
  bottomInsetVh?: number;
  // 再センタリングのトリガキー。初期値 + 検索クリアのたびに更新する想定
  signature: string;
  // 入れ物の実寸が確定し、その寸法で描画済みか（false の間は初回の中央配置を待つ）
  ready?: boolean;
}

export function useCenterOnAnchor({
  scrollRef,
  zoom,
  setZoom,
  anchor,
  mapAspectRatio: rawMapAspectRatio,
  topInsetPx = 0,
  bottomInsetVh = 0,
  signature,
  ready = true,
}: UseCenterOnAnchorOptions): void {
  // 未設定だけでなく 0・NaN・無限大も既定の 4:3 にそろえ、描画と同じ縦横比で計算する
  const mapAspectRatio = resolveMapAspectRatio(rawMapAspectRatio);
  // 最新の zoom を ref に保持し、effect 内では deps を増やさず参照だけする
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // 最新のアンカー座標も ref で参照（座標自体の変化では再センタリングしない）
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  // 初回マウントは cover zoom 適用 + 瞬間スクロール、以降のクリアは smooth スクロール
  const firstRunRef = useRef(true);
  // cover zoom 反映後に当てる scroll 値（初回の二段構え用）。null のときは反映済み
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
  // 直前の zoom。初回マウント（zoom 未変化）の useLayoutEffect で pending を誤消費しないよう、
  // zoom が実際に変化したかを検出するために保持する。
  const prevZoomRef = useRef(zoom);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !ready) return;
    const isFirst = firstRunRef.current;
    firstRunRef.current = false;

    if (isFirst) {
      // 初回マウント: 横長マップは画面を埋める cover zoom へ切り替える
      // 実際の倍率は上限で切られるので、位置の計算にも切った後の値を使う（違う値で計算すると中央から外れる）
      const cover = Math.min(computeCoverZoom(el.clientWidth, el.clientHeight, mapAspectRatio), MAX_ZOOM);
      if (cover > zoomRef.current + 1e-4) {
        // cover zoom 反映後（マップ wrapper の実寸確定後）に scroll を当てる
        pendingScrollRef.current = centerPointScroll(
          el,
          anchorRef.current,
          cover,
          mapAspectRatio,
          topInsetPx,
          bottomInsetVh
        );
        setZoom(cover);
        return;
      }
    }

    // zoom 変更不要: その場でアンカーを visible 中央へスクロール
    const scroll = centerPointScroll(
      el,
      anchorRef.current,
      zoomRef.current,
      mapAspectRatio,
      topInsetPx,
      bottomInsetVh
    );
    if (!scroll) return;
    // 初回は瞬間配置。以降のクリアは smooth だが、モーション低減時は auto に退避する。
    el.scrollTo({
      left: scroll.left,
      top: scroll.top,
      behavior: isFirst || prefersReducedMotion() ? 'auto' : 'smooth',
    });
    // signature 変化（と、初回の ready の成立）のみで再センタリング。zoom / anchor / inset の変化は明示トリガにしない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, ready]);

  // 初回の cover zoom 反映後に、確定した実寸で pending scroll を適用する。
  // この effect は初回マウント時にも 1 度走るが、そのとき zoom はまだ cover に変わって
  // いない（setZoom は再レンダー後に反映）。古い zoom のまま scrollTo すると小さい
  // scroll 領域でクランプされるため、zoom が実際に変化した時だけ pending を消費する。
  useLayoutEffect(() => {
    const zoomChanged = prevZoomRef.current !== zoom;
    prevZoomRef.current = zoom;
    if (!zoomChanged) return;
    const pending = pendingScrollRef.current;
    pendingScrollRef.current = null;
    if (!pending) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ left: pending.left, top: pending.top, behavior: 'auto' });
  }, [zoom, scrollRef]);
}
