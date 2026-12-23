'use client';

/**
 * 来館者画面マップのジオメトリ計算ユーティリティ。
 *
 * スペーサー方式の scroll-container 構成:
 *   [上スペーサー containerH/2]
 *   [左スペーサー containerW/2][マップ wrapper width=zoom*containerW aspectRatio][右スペーサー containerW/2]
 *   [下スペーサー containerH/2]
 *
 * 寸法はすべて scroll-container の実寸（clientWidth / clientHeight）を基準にする。
 * 画面の単位（vw / vh）を使うと、検索バーの高さやスクロールバーの幅の分だけ
 * 実寸とずれ、中央に置いたはずの点が下や右にずれるため。
 *
 * スペーサーを上下左右とも「画面半分」にすることで、マップ上のどの正規化座標（端の点を
 * 含む）でも visible エリア中央へ配置でき、かつ全方向にドラッグ余地が確保される。
 * 「マップを大きく描画」と「検索バー / シートに隠れた端をドラッグで覗ける」を両立する。
 *
 * 座標系メモ:
 *  - scroll content の原点はスペーサーを含めた左上。マップ wrapper はスペーサー分
 *    （containerW/2, containerH/2）だけずれて始まる。
 *  - visible エリア = 検索バー裏（topInsetPx）とシート裏（bottomInsetVh）を除いた、
 *    ユーザーが実際に見たい範囲。中央配置はこの範囲の中央を基準にする。
 */

interface Point {
  x: number;
  y: number;
}

export interface CenterScrollResult {
  left: number;
  top: number;
}

// 倍率の基準は scroll-container の幅（zoom=1.0 で地図の幅 = 入れ物の幅）。
// 下限は「0.8」と「地図の全体が入れ物に収まる倍率」の小さい方。横に広い画面に縦長の地図を
// 出すと 0.8 でも地図の一部しか見えないため、全体が見えるところまで縮小できるようにする。
export const BASE_MIN_ZOOM = 0.8;
export const MAX_ZOOM = 4.0;
// 倍率の比較の端数の許容（ボタンの有効・無効や「全体が収まるか」の判定に使う）
export const ZOOM_EPSILON = 1e-3;
// 地図の縦横比（幅 / 高さ）が未設定・不正なときに使う既定値（4:3）
export const DEFAULT_MAP_ASPECT_RATIO = 4 / 3;

/**
 * 地図の縦横比を、描画と計算で共通に使う値へそろえる。
 * 有限で 0 より大きいときだけ採用し、それ以外（未設定・0・負・NaN・無限大）は既定の 4:3 にする。
 * 縦横比で割る計算があるため、0 や NaN をそのまま通すと scroll 値が無限大や NaN になるのを防ぐ。
 */
export function resolveMapAspectRatio(value: number | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  return DEFAULT_MAP_ASPECT_RATIO;
}

/** シートが覆う高さ vh を px に換算する（window が無い node の試験では 0）。 */
export function vhToPx(vh: number): number {
  return typeof window === 'undefined' ? 0 : (window.innerHeight * vh) / 100;
}

/**
 * 地図の全体が入れ物に収まる倍率を返す（幅と高さの、きつい方に合わせる）。
 * zoom は入れ物の幅が基準なので、幅で収まる倍率は常に 1.0。
 * 高さで収まる倍率は「入れ物の高さ × 縦横比 ÷ 入れ物の幅」。
 * 入れ物の寸法が未確定（0 以下）や縦横比が不正なときは 1.0 を返す（下限を 0.8 のままにするため）。
 */
export function computeFitZoom(
  containerW: number,
  containerH: number,
  mapAspectRatio: number
): number {
  if (containerW <= 0 || containerH <= 0 || !(mapAspectRatio > 0)) return 1.0;
  return Math.min(1.0, (containerH * mapAspectRatio) / containerW);
}

/** 倍率の下限（0.8 と、地図の全体が収まる倍率の小さい方）。 */
export function computeMinZoom(
  containerW: number,
  containerH: number,
  mapAspectRatio: number
): number {
  return Math.min(BASE_MIN_ZOOM, computeFitZoom(containerW, containerH, mapAspectRatio));
}

/** 倍率を下限と上限の間に収める。 */
export function clampZoom(zoom: number, minZoom: number): number {
  return Math.max(minZoom, Math.min(MAX_ZOOM, zoom));
}

/** この倍率で地図の全体が入れ物に収まるか。 */
export function isWholeMapFit(
  zoom: number,
  containerW: number,
  containerH: number,
  mapAspectRatio: number
): boolean {
  if (containerW <= 0 || containerH <= 0) return false;
  return zoom <= computeFitZoom(containerW, containerH, mapAspectRatio) + ZOOM_EPSILON;
}

/**
 * 地図の全体を入れ物の中央に寄せる scrollLeft / scrollTop を返す。
 *
 *  - 横: 地図の中心を入れ物の中央に置く。
 *  - 縦: 検索バー裏とシート裏を除いた visible 範囲の中央に地図の中心を置く。ただし地図が
 *    入れ物からはみ出さない範囲に収める（シートが上がっていて visible 範囲に入りきらないとき、
 *    上端が入れ物の外に出て見えなくなるより、シートの裏に一部が隠れる方を選ぶ。シートは
 *    下げれば見えるが、入れ物の外はドラッグしないと見えないため）。
 *    地図が入れ物より高いとき（全体が収まらない倍率）は、visible 中央に置くだけにする。
 */
export function centerWholeMapScroll(
  containerW: number,
  containerH: number,
  zoom: number,
  mapAspectRatio: number,
  topInsetPx: number,
  bottomInsetPx: number
): CenterScrollResult {
  const innerW = zoom * containerW;
  const innerH = innerW / mapAspectRatio;
  const visibleCenterY = (topInsetPx + (containerH - bottomInsetPx)) / 2;
  // 地図の上端を置きたい画面上の位置（入れ物の上端基準）
  let mapTop = visibleCenterY - innerH / 2;
  if (innerH <= containerH) {
    mapTop = Math.max(0, Math.min(containerH - innerH, mapTop));
  }
  // マップ wrapper は scroll content 内で (containerW/2, containerH/2) だけずれて始まる
  return {
    left: containerW / 2 + innerW / 2 - containerW / 2,
    top: containerH / 2 - mapTop,
  };
}

export interface ResizeViewInput {
  prevW: number;
  prevH: number;
  nextW: number;
  nextH: number;
  zoom: number;
  mapAspectRatio: number;
  // 寸法が変わる前の scroll 値（中身はまだ前の寸法で並んでいる）
  scrollLeft: number;
  scrollTop: number;
  topInsetPx: number;
  bottomInsetPx: number;
}

export interface ResizeViewResult {
  zoom: number;
  left: number;
  top: number;
}

/**
 * 入れ物の大きさが変わったとき（画面の回転・窓の大きさの変更など）の倍率と scroll を返す。
 *
 *  - 倍率は新しい寸法での下限に合わせて引き上げる（下限が上がったときに追従させる）。
 *  - 地図の全体が収まる倍率なら、地図の全体を中央に寄せる。
 *  - それ以外は、入れ物の中央に見えていた地図上の点を、新しい寸法でも中央に保つ。
 *    マップ wrapper は (containerW/2, containerH/2) だけずれて始まるため、
 *    入れ物の中央に見えている点の地図内の位置は、ちょうど (scrollLeft, scrollTop) になる。
 */
export function computeResizeView(input: ResizeViewInput): ResizeViewResult {
  const { prevW, nextW, nextH, mapAspectRatio } = input;
  const zoom = clampZoom(input.zoom, computeMinZoom(nextW, nextH, mapAspectRatio));
  if (isWholeMapFit(zoom, nextW, nextH, mapAspectRatio)) {
    const c = centerWholeMapScroll(
      nextW,
      nextH,
      zoom,
      mapAspectRatio,
      input.topInsetPx,
      input.bottomInsetPx
    );
    return { zoom, ...c };
  }
  const prevInnerW = input.zoom * prevW;
  const prevInnerH = prevInnerW / mapAspectRatio;
  const nx = prevInnerW > 0 ? input.scrollLeft / prevInnerW : 0.5;
  const ny = prevInnerH > 0 ? input.scrollTop / prevInnerH : 0.5;
  const nextInnerW = zoom * nextW;
  const nextInnerH = nextInnerW / mapAspectRatio;
  return { zoom, left: nx * nextInnerW, top: ny * nextInnerH };
}

/**
 * 正規化座標 point を visible エリアの中央に置くための scrollLeft / scrollTop を返す。
 * scroll-container の実寸が未確定（clientWidth/Height が 0）のときは null を返す。
 *
 * @param el            scroll-container 要素
 * @param point         マップ上の正規化座標（0.0〜1.0）
 * @param zoom          現在のズーム倍率（マップ wrapper の width = zoom * containerW）
 * @param mapAspectRatio マップ画像の width / height
 * @param topInsetPx    検索バーが覆う高さ px（visible 中央の算出にのみ使う）
 * @param bottomInsetVh シートが覆う高さ vh（visible 中央の算出にのみ使う）
 */
export function centerPointScroll(
  el: HTMLDivElement,
  point: Point,
  zoom: number,
  mapAspectRatio: number,
  topInsetPx: number,
  bottomInsetVh: number
): CenterScrollResult | null {
  const containerW = el.clientWidth;
  const containerH = el.clientHeight;
  if (containerW <= 0 || containerH <= 0) return null;

  const bottomInsetPx = vhToPx(bottomInsetVh);
  // ユーザーが見たい可視範囲の中央 y（検索バー裏とシート裏を除いた範囲の中央）
  const visibleCenterY = (topInsetPx + (containerH - bottomInsetPx)) / 2;

  // マップ wrapper は上下左右が「画面半分」のスペーサーで囲まれているため、
  // scroll content 内では (containerW/2, containerH/2) だけずれて始まる。
  // この余地により、マップ端の正規化座標でも visible 中央へ配置できる。
  const innerW = zoom * containerW;
  const innerH = innerW / mapAspectRatio;
  const pointContentX = containerW / 2 + innerW * point.x;
  const pointContentY = containerH / 2 + innerH * point.y;

  // point を visible 中央（横はコンテナ中央）に置く scroll 値。
  // 範囲外の値はブラウザの scrollTo が自動 clamp するため、ここでは clamp しない。
  return {
    left: pointContentX - containerW / 2,
    top: pointContentY - visibleCenterY,
  };
}

/**
 * 横長マップを画面全体に「埋める」ための初期 cover zoom を計算する。
 *
 * マップ wrapper は width = zoom * containerW で、zoom=1.0 のとき横幅は container にちょうど収まる。
 * 不足するのは縦方向だけなので、container の高さを覆うのに必要な zoom を返す。
 * 縦長マップは zoom=1.0 で既に縦が余る / はみ出るため 1.0 を返す（cover 不要）。
 * 上限（MAX_ZOOM）では切らないので、呼び出し側で切る。倍率を設定する側も、最初の位置を計算する側も、
 * 切った後の値を使う（位置だけ別の倍率で計算すると、中央から外れる）。
 */
export function computeCoverZoom(
  containerW: number,
  containerH: number,
  mapAspectRatio: number
): number {
  if (containerW <= 0 || containerH <= 0) return 1.0;
  // 縦を覆う条件: zoom * containerW / mapAspectRatio >= containerH
  const zoomToCoverHeight = (containerH * mapAspectRatio) / containerW;
  return Math.max(1.0, zoomToCoverHeight);
}
