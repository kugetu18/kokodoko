'use client';

/**
 * 来館者画面のマップキャンバス。
 *
 *  - 余白色は親（visitor-shell）のフラットグレーを透かす（自身は背景指定なし）
 *  - 画像は object-contain で aspect 維持
 *  - 番号付きピン（matchedSpots の配列順 = ① ② ③ …）+ 現在地ピン
 *  - パン / ピンチ / ダブルタップ / FAB は useMapGesture フックに委譲
 *  - touchAction: 'none' で iOS Safari ネイティブピンチを抑止
 *  - 右下に ZoomControls（+/-） を浮かべる
 *
 * スペーサー方式の可視領域設計:
 *  - マップは画面全体に大きく描画する（横長マップは初期 cover zoom で画面を埋める）。
 *  - scroll content の上下左右に「入れ物の半分」の透明スペーサーを置く。これにより
 *    (a) マップ端の正規化座標（端にある現在地アンカー等）でも画面中央へ配置でき、
 *    (b) 検索バー / シートに隠れた端をユーザーが全方向ドラッグで覗ける。
 *  - 地図とスペーサーの寸法は、画面の単位（vw / vh）ではなく入れ物の実寸（px）で決める。
 *    画面の単位だと検索バーの高さやスクロールバーの幅の分だけ実寸とずれ、中央に置いた点がずれるため。
 *    実寸が未計測の初回描画（SSR を含む）だけは、画面の単位で仮に描く。
 *  - スクロールバーは隠す（移動はドラッグ・ピンチ・ボタンで行う。パソコンで幅を取って
 *    地図の見える範囲と中央の計算を狂わせるため）。
 *  - 自動でマップを動かすのは「初期マウント / 検索クリア時のアンカー中央配置」と
 *    「チップタップ時のピン中央 pan」と「縮小して地図の全体が収まったときの全体の中央寄せ」だけ。
 *    検索結果の非同期到着では動かさない。
 *
 * 不変条件:
 *  - ピン座標は正規化（0.0〜1.0）、マップ画像基準
 *  - 詳細カードを開く条件は「画像 or URL あり」のまま不変（カード起動の判定は親 VisitorView 側）
 */

import { useMemo } from 'react';
import { blobProxyPath } from '@/lib/blob/http';
import { isSpotLabelShown, type AnchorPoint, type Area, type Spot } from '@/lib/types';
import NumberedPin from './NumberedPin';
import CurrentLocationPin from './CurrentLocationPin';
import ZoomControls from './ZoomControls';
import { useMapGesture, ZOOM_STEP_IN, ZOOM_STEP_OUT } from './hooks/useMapGesture';
import { useCenterOnAnchor } from './hooks/useCenterOnAnchor';
import { usePanToSpot } from './hooks/usePanToSpot';
import { ZOOM_EPSILON, resolveMapAspectRatio } from './hooks/mapGeometry';
import { useVisitorText } from './i18n/visitorTextContext';

interface Props {
  area: Area;
  anchor: AnchorPoint;
  // 表示対象スポット。配列順がそのまま番号（インデックス + 1）になる
  matchedSpots: Spot[];
  // ピンタップ通知（タップ可否や詳細カード起動の判定は親 VisitorView で行う）
  onSelectSpot?: (spotId: string) => void;
  // マップ背景（画像・余白）をタップしたとき発火。親がボトムシートを peek にスナップする
  onBackgroundTap?: () => void;
  // 検索バーが覆う高さ px（visible 中央の算出にのみ使う）
  topInsetPx?: number;
  // シートが覆う高さ vh（visible 中央の算出にのみ使う）。シート hidden 時は 0
  bottomInsetVh?: number;
  // 初期マウント / 検索クリア時にアンカー中央へ戻すトリガキー（VisitorView が nonce を更新する）
  anchorCenterSignature: string;
  // チップタップで pan + 強発光させる対象。nonce で同 id 連続タップにも再発火させる
  highlight?: { spotId: string; nonce: number } | null;
  // ZoomControls FAB の bottom 位置（CSS 文字列）
  zoomFabBottomCss?: string;
}

export default function MapCanvas({
  area,
  anchor,
  matchedSpots,
  onSelectSpot,
  onBackgroundTap,
  topInsetPx = 0,
  bottomInsetVh = 0,
  anchorCenterSignature,
  highlight,
  zoomFabBottomCss = '24px',
}: Props) {
  const text = useVisitorText();
  // 地図の縦横比は、描画（CSS の aspectRatio）と各フックの計算で同じ値を使う。
  // 0・NaN・無限大などの不正な値は、どちらも既定の 4:3 にそろえる。
  const mapAspectRatio = resolveMapAspectRatio(area.mapAspectRatio);
  const {
    zoom,
    minZoom,
    maxZoom,
    containerSize,
    setZoom,
    zoomByFactor,
    scrollRef,
    isPanning,
    handlers,
  } = useMapGesture({
    onTap: onBackgroundTap,
    mapAspectRatio,
    topInsetPx,
    bottomInsetVh,
  });
  // 入れ物の実寸が確定しているか（確定前は画面の単位で仮に描き、初回の中央配置も待つ）
  const sized = containerSize.w > 0 && containerSize.h > 0;
  const halfW = sized ? `${containerSize.w / 2}px` : '50vw';
  const halfH = sized ? `${containerSize.h / 2}px` : '50vh';
  const mapWidth = sized ? `${zoom * containerSize.w}px` : `${zoom * 100}vw`;

  const mapImageUrl = useMemo(
    () => (area.mapImagePath ? blobProxyPath(area.mapImagePath) : null),
    [area.mapImagePath]
  );

  // 初期マウント（横長マップは cover zoom も適用）/ 検索クリア時に、現在地アンカーを
  // visible エリア中央へ配置する。検索結果の非同期到着では動かさない。
  useCenterOnAnchor({
    scrollRef,
    zoom,
    setZoom,
    anchor: anchor.position,
    mapAspectRatio,
    topInsetPx,
    bottomInsetVh,
    signature: anchorCenterSignature,
    ready: sized,
  });

  // チップタップ起因のピン中央寄せ。matchedSpots から該当点を引き、null/未該当なら no-op
  const panTarget = useMemo(() => {
    if (!highlight) return null;
    const s = matchedSpots.find((sp) => sp.id === highlight.spotId);
    return s ? s.position : null;
  }, [highlight, matchedSpots]);
  // panTarget 自体は座標オブジェクトなので、同 id 連続タップでも nonce 差で再パンを発火させる
  const panSignature = highlight ? `${highlight.spotId}|${highlight.nonce}` : '';

  usePanToSpot({
    scrollRef,
    zoom,
    target: panTarget,
    mapAspectRatio,
    topInsetPx,
    bottomInsetVh,
    signature: panSignature,
  });

  if (!mapImageUrl) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-red-600 p-4">
        {text.mapImageMissing}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      {...handlers}
      // absolute inset-0 で親（flex-1 の relative 領域）のサイズに固定する。
      // h-full だと親チェーンの高さが内容依存になり、50vh スペーサーがレイアウト全体を
      // 押し広げてしまうため、scroll-container はフロー外に出して寸法を確定させる。
      // スクロールバーは隠す（Firefox・新しい Chrome は scrollbar-width、Safari・古い Chrome は疑似要素）
      className={`absolute inset-0 overflow-auto select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
        isPanning ? 'cursor-grabbing' : 'cursor-grab'
      }`}
      style={{ touchAction: 'none' }}
    >
      {/* 上スペーサー（入れ物の半分）: 上端アンカーの中央配置 + 検索バー裏のドラッグ余地（透明） */}
      <div style={{ height: halfH }} aria-hidden />

      {/* 中段: 左スペーサー + マップ本体 + 右スペーサー の横並び。w-max で中身幅に広がる */}
      <div className="flex w-max">
        {/* 左スペーサー（入れ物の半分）: 左端アンカーの中央配置（透明） */}
        <div className="shrink-0" style={{ width: halfW }} aria-hidden />

        <div
          className="relative shrink-0"
          style={{
            width: mapWidth,
            aspectRatio: `${mapAspectRatio}`,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={mapImageUrl}
            alt={area.name}
            // エリア名は登録した日本語のまま読み上げる
            lang="ja"
            className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            draggable={false}
          />
          {matchedSpots.map((s, idx) => {
            // 同 id を連続タップした際にも強発光を再発火させるため、
            // 通常 key（spot id）の後ろに nonce を足してハイライト時だけ React に再マウントさせる。
            const isHighlighted = highlight != null && highlight.spotId === s.id;
            const pinKey = isHighlighted ? `${s.id}#${highlight.nonce}` : s.id;
            // 詳細カードを開ける条件は「画像 or URL あり」（VisitorView の spotHasCard と同義）
            const hasDetail = Boolean(s.imagePath || s.url);
            return (
              <NumberedPin
                key={pinKey}
                x={s.position.x}
                y={s.position.y}
                number={idx + 1}
                label={s.name}
                showLabel={isSpotLabelShown(s, area)}
                interactive
                hasDetail={hasDetail}
                highlighted={isHighlighted}
                onSelect={onSelectSpot ? () => onSelectSpot(s.id) : undefined}
              />
            );
          })}
          <CurrentLocationPin
            x={anchor.position.x}
            y={anchor.position.y}
            label={anchor.label}
          />
        </div>

        {/* 右スペーサー（入れ物の半分）: 右端アンカーの中央配置（透明） */}
        <div className="shrink-0" style={{ width: halfW }} aria-hidden />
      </div>

      {/* 下スペーサー（入れ物の半分）: 下端アンカーの中央配置 + シート裏のドラッグ余地（透明） */}
      <div style={{ height: halfH }} aria-hidden />

      {/* 右下フローティングのズーム FAB（position: fixed なので scroll の影響を受けない）。 */}
      <ZoomControls
        bottomCss={zoomFabBottomCss}
        canZoomIn={zoom < maxZoom - ZOOM_EPSILON}
        canZoomOut={zoom > minZoom + ZOOM_EPSILON}
        onZoomIn={() => zoomByFactor(ZOOM_STEP_IN)}
        onZoomOut={() => zoomByFactor(ZOOM_STEP_OUT)}
      />
    </div>
  );
}
