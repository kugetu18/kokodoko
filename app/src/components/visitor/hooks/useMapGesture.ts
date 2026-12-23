'use client';

/**
 * 来館者画面マップのパン + ピンチズームを統括するフック。
 *
 *  - 1 本指: scroll 余地があるときドラッグでパン（スペーサー方式では zoom=1.0 でも可）
 *  - 2 本指: ピンチで連続ズーム。ズーム値は連続値（下限〜4.0 clamp）
 *  - 中点が指の真下に保たれるよう scrollLeft/Top を補正する
 *  - 呼び出し側で `touchAction: 'none'` を必ず設定すること（iOS Safari ネイティブピンチ抑止）
 *  - ダブルタップでタップ位置を中心に拡大（既に拡大していれば等倍へ戻す）
 *  - ZoomControls FAB 用に `zoomByFactor`（コンテナ中心を維持して係数倍）を公開
 *  - MapCanvas は scroll content の上下左右に「入れ物の半分」の透明スペーサーを置く構成。
 *    マップ wrapper は scroll content 内で (containerW/2, containerH/2) だけずれて始まるため、指の
 *    真下維持の計算ではこのオフセットを補正する。パン可否は zoom 閾値ではなく scroll 余地の実測で判定。
 *  - 初期 cover zoom の外部設定用に `setZoom` を公開する。
 *  - 入れ物の実寸（containerSize）を ResizeObserver で追い、MapCanvas が地図とスペーサーの
 *    寸法を px で決めるのに使う。倍率の下限もこの実寸と地図の縦横比から決める。
 *  - 押せる要素（ボタン・ピンなど）の上で始まった操作は、地図の操作として扱わない。
 *  - 倍率を変えた結果、地図の全体が入れ物に収まるときは、地図の全体を中央に寄せる。
 *  - ピンチの途中で入れ物の寸法が変わったら、そのピンチは打ち切る（指を置き直すと再開する）。
 *
 * 実装の肝:
 *   zoom や入れ物の寸法が変わるとスクロール領域の実寸が再レンダー後に確定するため、同じイベント
 *   ハンドラ内で scrollLeft/Top を変更しても clamp されて意図通りに動かない。
 *   そのため、補正値を pendingAdjustRef に書いておき、反映後の useLayoutEffect
 *   で DOM に書き戻す二段構えにしている。ダブルタップ / FAB ズーム / 寸法変更も同じ経路を使う。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  MAX_ZOOM,
  centerWholeMapScroll,
  clampZoom,
  computeMinZoom,
  computeResizeView,
  isWholeMapFit,
  resolveMapAspectRatio,
  vhToPx,
} from './mapGeometry';
import { isMapGestureIgnoredTarget } from './gestureTarget';
import { prefersReducedMotion } from './useReducedMotion';

const INITIAL_ZOOM = 1.0;
// 1 本指のポインタが「ほぼ動かずに離れた」と見なす移動距離の閾値（px）。
// この閾値を超えるとタップ扱いせず、パンと同等のジェスチャに分類する。
const TAP_MOVE_THRESHOLD_PX = 8;
// パン可否判定の端数誤差吸収（px）。scroll 余地がこの値を超えるときだけパン開始する。
const PAN_SLACK_PX = 1;
// ダブルタップ判定: 1 タップ目と 2 タップ目の間隔（ms）と位置差（px）の上限
const DOUBLE_TAP_INTERVAL_MS = 300;
const DOUBLE_TAP_DISTANCE_PX = 30;
// ダブルタップ時のズーム倍率（1.0 のとき）。既に拡大中なら 1.0 に戻す
const DOUBLE_TAP_ZOOM_TO = 2.0;
// FAB の 1 タップで拡大 / 縮小する係数
export const ZOOM_STEP_IN = 1.25;
export const ZOOM_STEP_OUT = 1 / ZOOM_STEP_IN;

interface Point {
  x: number;
  y: number;
}

export interface ContainerSize {
  w: number;
  h: number;
}

interface PinchStart {
  distance0: number;
  zoom0: number;
  midpoint0: Point;
  scroll0: Point;
  // ピンチ開始時のコンテナ位置（midpoint をコンテンツ座標に変換する基準）
  container0: { left: number; top: number };
  // ピンチ開始時のマップ wrapper の scroll content 内オフセット（= スペーサー入れ物の半分）。
  // 指の真下維持を、wrapper のずれ込みを込みで補正するため保持する。
  offset: Point;
}

interface PinchAdjust {
  // zoom 反映後に DOM へ書き戻すスクロール値
  scroll: Point;
}

interface PanStart {
  pointerId: number;
  startX: number;
  startY: number;
  scrollX: number;
  scrollY: number;
}

interface TapTracker {
  // 開始時のクライアント座標。これと比較して移動量を測る
  startX: number;
  startY: number;
  // 一度でも閾値を超えたらタップ扱いしない
  moved: boolean;
}

export interface UseMapGestureOptions {
  // マップ背景タップ時のコールバック（ボトムシートを peek へスナップする等）。
  // 2 本指ピンチ・パン中の指離脱では発火しない（指がほぼ動いていない場合のみ）。
  // ボタンやピンなど押せる要素の上で始まった操作では発火しない。
  onTap?: () => void;
  // マップ画像の width / height（倍率の下限と、全体を中央に寄せる位置の計算に使う）
  mapAspectRatio?: number;
  // 検索バーが覆う高さ px（全体を中央に寄せる位置の算出にのみ使う）
  topInsetPx?: number;
  // シートが覆う高さ vh（全体を中央に寄せる位置の算出にのみ使う）
  bottomInsetVh?: number;
}

export interface UseMapGestureResult {
  zoom: number;
  // 倍率の下限（0.8 と、地図の全体が入れ物に収まる倍率の小さい方）。入れ物の寸法に追従する
  minZoom: number;
  maxZoom: number;
  // scroll-container の実寸。未計測（初回レンダー・SSR）のときは 0
  containerSize: ContainerSize;
  // 外部から zoom を設定する（初期 cover zoom 設定用）。下限/上限に clamp される。
  setZoom: (next: number | ((prev: number) => number)) => void;
  // コンテナ中心を保ったまま `factor` 倍する。FAB の +/- 用。
  // 内部でピンチと同じ pendingAdjustRef 経路を使い、zoom 反映後の useLayoutEffect で scroll を補正する。
  zoomByFactor: (factor: number) => void;
  scrollRef: RefObject<HTMLDivElement>;
  isPanning: boolean;
  // <div ref={scrollRef} {...handlers}> として展開して使う
  handlers: {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => void;
  };
}

// マップ wrapper の scroll content 内オフセット（スペーサー = 入れ物の半分）を実測で返す。
function getMapOffset(el: HTMLDivElement): Point {
  return { x: el.clientWidth / 2, y: el.clientHeight / 2 };
}

export function useMapGesture(options: UseMapGestureOptions = {}): UseMapGestureResult {
  const [zoom, setZoomState] = useState<number>(INITIAL_ZOOM);
  const [isPanning, setIsPanning] = useState(false);
  const [containerSize, setContainerSize] = useState<ContainerSize>({ w: 0, h: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);

  // 現在押下中の各ポインタ位置（pointerId → クライアント座標）
  const pointersRef = useRef<Map<number, Point>>(new Map());
  const pinchStartRef = useRef<PinchStart | null>(null);
  const pendingAdjustRef = useRef<PinchAdjust | null>(null);
  const panStartRef = useRef<PanStart | null>(null);
  // 「タップ」と「ドラッグ」を区別するため、1 本指の開始位置と移動量を追跡する
  const tapTrackerRef = useRef<TapTracker | null>(null);
  // ダブルタップ判定用に「直前のシングルタップ完了時刻と座標」を保持する
  const lastTapRef = useRef<{ at: number; x: number; y: number } | null>(null);
  // シングルタップ確定までの遅延タイマー（次タップ来たらダブルタップ扱いに切替）
  const pendingTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // クロージャから最新の zoom を参照するための ref
  const zoomRef = useRef(INITIAL_ZOOM);
  // ピンチ中に最後に求めた倍率（再レンダー前でも、指を離した時点の倍率を参照するため）
  const pinchZoomRef = useRef<number | null>(null);
  // 直近に計測した入れ物の寸法（ResizeObserver のコールバックで前後を比べるため）
  const sizeRef = useRef<ContainerSize>({ w: 0, h: 0 });
  // useCallback の deps を増やさないよう options は ref に保持する
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // 画面が消えた後に onTap を呼ばないよう、次のタップを待っているタイマーを消す
  useEffect(
    () => () => {
      if (pendingTapTimerRef.current) clearTimeout(pendingTapTimerRef.current);
    },
    []
  );

  // 未設定だけでなく 0・NaN・無限大も既定の 4:3 にそろえ、描画と同じ縦横比で計算する
  const mapAspectRatio = resolveMapAspectRatio(options.mapAspectRatio);
  const minZoom = computeMinZoom(containerSize.w, containerSize.h, mapAspectRatio);
  // コールバックから最新の下限を参照するための ref（レンダーごとに更新）
  const minZoomRef = useRef(minZoom);
  minZoomRef.current = minZoom;

  // 全体を中央に寄せる位置の算出に使う、現在の縦横比と inset（px）
  const getFitParams = useCallback(() => {
    const opts = optionsRef.current;
    return {
      aspect: resolveMapAspectRatio(opts.mapAspectRatio),
      topInsetPx: opts.topInsetPx ?? 0,
      bottomInsetPx: vhToPx(opts.bottomInsetVh ?? 0),
    };
  }, []);

  const setZoom = useCallback<UseMapGestureResult['setZoom']>((next) => {
    setZoomState((prev) =>
      clampZoom(typeof next === 'function' ? next(prev) : next, minZoomRef.current)
    );
  }, []);

  // 入れ物の実寸を計測し、寸法が変わったら追従する（画面の回転・窓の大きさの変更・アドレスバーの出没）。
  // 2 回目以降の変化では、倍率を新しい下限に合わせ、見ていた位置（または全体の中央寄せ）を保つ。
  // ResizeObserver のコールバック時点では、中身はまだ前の寸法で並んでいるため、
  // ここで読んだ scroll 値は前の寸法での値になる。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      const prev = sizeRef.current;
      if (next.w === prev.w && next.h === prev.h) return;
      if (prev.w > 0 && prev.h > 0) {
        // 2 回目以降の変化: 進行中のピンチを打ち切る。ピンチの基準（開始時の scroll・入れ物の位置・
        // スペーサーのずれ）は前の寸法で取ったものなので、新しい寸法の補正と混ぜると地図が跳ぶため。
        // pinchStartRef が空の間は 2 本指の move をピンチとして計算せず、指を置き直すまで待つ。
        // パンとタップの追跡はピンチ開始時に空にしてあるので、残った 1 本の指でパン・タップにもならない。
        pinchStartRef.current = null;
        pinchZoomRef.current = null;
      }
      if (prev.w > 0 && prev.h > 0 && next.w > 0 && next.h > 0) {
        const { aspect, topInsetPx, bottomInsetPx } = getFitParams();
        const view = computeResizeView({
          prevW: prev.w,
          prevH: prev.h,
          nextW: next.w,
          nextH: next.h,
          zoom: zoomRef.current,
          mapAspectRatio: aspect,
          scrollLeft: el.scrollLeft,
          scrollTop: el.scrollTop,
          topInsetPx,
          bottomInsetPx,
        });
        pendingAdjustRef.current = { scroll: { x: view.left, y: view.top } };
        setZoomState(view.zoom);
      }
      sizeRef.current = next;
      setContainerSize(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [getFitParams]);

  // ズーム指定点（マップ wrapper 内座標）を保ったまま zoomTo へ拡大/縮小する内部ヘルパ。
  // FAB（コンテナ中心）とダブルタップ（タップ位置）の共通経路。
  // マップ wrapper は scroll content 内でスペーサー分（入れ物の半分）だけずれているため、
  // wrapper 内座標を逆算する際に offset を引いて補正する（指の真下を維持する）。
  // 変更後の倍率で地図の全体が収まるときは、指定点ではなく地図の全体を中央に寄せる。
  const applyZoomAtClientPoint = useCallback(
    (zoomTo: number, clientX: number, clientY: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const target = clampZoom(zoomTo, minZoomRef.current);
      const current = zoomRef.current;
      if (Math.abs(target - current) < 1e-4) return;
      const { aspect, topInsetPx, bottomInsetPx } = getFitParams();
      if (isWholeMapFit(target, el.clientWidth, el.clientHeight, aspect)) {
        const c = centerWholeMapScroll(
          el.clientWidth,
          el.clientHeight,
          target,
          aspect,
          topInsetPx,
          bottomInsetPx
        );
        pendingAdjustRef.current = { scroll: { x: c.left, y: c.top } };
        setZoomState(target);
        return;
      }
      const rect = el.getBoundingClientRect();
      const offset = getMapOffset(el);
      // 指定スクリーン位置が指していたマップ wrapper 内座標を current zoom 基準で算出
      const contentX = (el.scrollLeft + clientX - rect.left - offset.x) / current;
      const contentY = (el.scrollTop + clientY - rect.top - offset.y) / current;
      // 新 zoom でも同じスクリーン位置になるように scroll を逆算
      const newScrollX = contentX * target + offset.x - (clientX - rect.left);
      const newScrollY = contentY * target + offset.y - (clientY - rect.top);
      pendingAdjustRef.current = { scroll: { x: newScrollX, y: newScrollY } };
      setZoomState(target);
    },
    [getFitParams]
  );

  // FAB +/- で呼び出す「コンテナ中心保持の係数ズーム」。
  // 中心点（rect 中央）の clientX/Y を applyZoomAtClientPoint に渡すことで pinch と同じ補正を効かせる。
  const zoomByFactor = useCallback<UseMapGestureResult['zoomByFactor']>(
    (factor) => {
      const el = scrollRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      applyZoomAtClientPoint(zoomRef.current * factor, centerX, centerY);
    },
    [applyZoomAtClientPoint]
  );

  // ピンチ / FAB / ダブルタップ / 寸法変更で zoom や寸法が変わった直後に scrollLeft/Top を補正する。
  // 外部からの setZoom 等で pendingAdjustRef が null のときは何もしない。
  useLayoutEffect(() => {
    zoomRef.current = zoom;
    const el = scrollRef.current;
    const adjust = pendingAdjustRef.current;
    if (!el || !adjust) return;
    el.scrollLeft = adjust.scroll.x;
    el.scrollTop = adjust.scroll.y;
    pendingAdjustRef.current = null;
  }, [zoom, containerSize.w, containerSize.h]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    // ボタンやピンなど押せる要素の上で始まった操作は、地図の操作に入れない。
    // ここで取り込み（setPointerCapture）をすると、マウスの click がボタンに届かなくなる。
    if (isMapGestureIgnoredTarget(e.target, el)) return;
    // マウスは左ボタンのみ受理。タッチ・ペンは button 値が 0 でなくても受理する
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // capture が既に取られている等は無視
    }

    if (pointersRef.current.size === 2) {
      // 2 本指到達でピンチ開始（パン中だった場合はパンを破棄してピンチ優先）
      const [p1, p2] = Array.from(pointersRef.current.values());
      const distance0 = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const midpoint0 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const rect = el.getBoundingClientRect();
      pinchStartRef.current = {
        distance0,
        zoom0: zoomRef.current,
        midpoint0,
        scroll0: { x: el.scrollLeft, y: el.scrollTop },
        container0: { left: rect.left, top: rect.top },
        offset: getMapOffset(el),
      };
      pinchZoomRef.current = null;
      panStartRef.current = null;
      // 2 本指に切り替わったらタップ判定は無効化
      tapTrackerRef.current = null;
      setIsPanning(false);
    } else if (pointersRef.current.size === 1) {
      // 1 本指: scroll 余地があればパン開始（スペーサー方式では zoom=1.0 でもドラッグ可）。
      // 加えてタップ判定の追跡を開始（背景タップ用）。
      const canPanNow =
        el.scrollWidth > el.clientWidth + PAN_SLACK_PX ||
        el.scrollHeight > el.clientHeight + PAN_SLACK_PX;
      if (canPanNow) {
        panStartRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          scrollX: el.scrollLeft,
          scrollY: el.scrollTop,
        };
        setIsPanning(true);
      }
      tapTrackerRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
    }
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const distance = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const midpoint = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const start = pinchStartRef.current;
      const ratio = distance / start.distance0;
      const newZoom = clampZoom(start.zoom0 * ratio, minZoomRef.current);

      // 中点が指の真下に保たれるよう scroll を計算。
      // 開始時に midpoint が指していたマップ wrapper 内座標を求め、新ズームでも同じスクリーン位置に保つ。
      // マップ wrapper は scroll content 内でスペーサー分（offset）ずれているため、その分を補正する。
      const contentMidX =
        (start.scroll0.x + start.midpoint0.x - start.container0.left - start.offset.x) /
        start.zoom0;
      const contentMidY =
        (start.scroll0.y + start.midpoint0.y - start.container0.top - start.offset.y) /
        start.zoom0;
      const newScrollX =
        contentMidX * newZoom + start.offset.x - (midpoint.x - start.container0.left);
      const newScrollY =
        contentMidY * newZoom + start.offset.y - (midpoint.y - start.container0.top);

      pinchZoomRef.current = newZoom;
      if (Math.abs(newZoom - zoomRef.current) < 1e-9) {
        // 下限・上限に張り付いて倍率が描画済みの値から変わらないときは、再レンダーが起きず
        // useLayoutEffect で書き戻せないため、ここで直接 scroll を当てる（指に合わせた移動を保つ）。
        // 直前の move が別の倍率を予約済み（まだ描画前）のこともあるため、state も描画済みの値に
        // 戻して古い予約を打ち消す。最終の state が描画済みの値と同じなら React は zoom を変えずに
        // 済ませ、補正の useLayoutEffect も走らないので、補正値は空のままでよい。
        // 描画済みの値そのもの（newZoom ではなく zoomRef.current）を入れるのは、端数の差で
        // 再描画が起きて、直接当てた scroll と食い違うのを避けるため。
        pendingAdjustRef.current = null;
        el.scrollLeft = newScrollX;
        el.scrollTop = newScrollY;
        setZoomState(zoomRef.current);
        return;
      }
      pendingAdjustRef.current = {
        scroll: { x: newScrollX, y: newScrollY },
      };
      setZoomState(newZoom);
    } else if (pointersRef.current.size === 1) {
      // タップ判定: 開始位置から閾値以上動いたら moved=true でタップ無効化
      const tap = tapTrackerRef.current;
      if (tap && !tap.moved) {
        const dx = e.clientX - tap.startX;
        const dy = e.clientY - tap.startY;
        if (Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD_PX) {
          tap.moved = true;
        }
      }
      if (panStartRef.current) {
        const start = panStartRef.current;
        const dx = e.clientX - start.startX;
        const dy = e.clientY - start.startY;
        el.scrollLeft = start.scrollX - dx;
        el.scrollTop = start.scrollY - dy;
      }
    }
  }, []);

  // ピンチを終えた時点で地図の全体が収まっていれば、地図の全体を中央に寄せる。
  // ピンチ中に寄せると指の下の位置と喧嘩するため、指を離したときだけ行う。
  const centerAfterPinch = useCallback(
    (el: HTMLDivElement) => {
      const finalZoom = pinchZoomRef.current;
      pinchZoomRef.current = null;
      if (finalZoom === null) return;
      const { aspect, topInsetPx, bottomInsetPx } = getFitParams();
      if (!isWholeMapFit(finalZoom, el.clientWidth, el.clientHeight, aspect)) return;
      const c = centerWholeMapScroll(
        el.clientWidth,
        el.clientHeight,
        finalZoom,
        aspect,
        topInsetPx,
        bottomInsetPx
      );
      if (pendingAdjustRef.current && Math.abs(finalZoom - zoomRef.current) >= 1e-9) {
        // 最後の倍率がまだ描画に反映されていない: 反映後に書き戻す値を差し替える
        pendingAdjustRef.current = { scroll: { x: c.left, y: c.top } };
        return;
      }
      pendingAdjustRef.current = null;
      el.scrollTo({
        left: c.left,
        top: c.top,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    },
    [getFitParams]
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      // 地図の操作として受け付けていないポインタ（押せる要素の上で始まったもの）は無視する
      if (!pointersRef.current.has(e.pointerId)) return;
      const el = scrollRef.current;
      pointersRef.current.delete(e.pointerId);
      try {
        el?.releasePointerCapture(e.pointerId);
      } catch {
        // capture が既に解放されていれば無視
      }
      if (pointersRef.current.size < 2) {
        // ピンチ起因の pendingAdjust は保持し、useLayoutEffect で消費させる
        if (pinchStartRef.current && el) centerAfterPinch(el);
        pinchStartRef.current = null;
      }
      if (pointersRef.current.size === 0) {
        panStartRef.current = null;
        setIsPanning(false);
        // 全指離脱時にタップ判定: 移動量が閾値内ならシングル / ダブルタップを区別する
        const tap = tapTrackerRef.current;
        if (tap && !tap.moved) {
          const now = performance.now();
          const last = lastTapRef.current;
          const isDouble =
            last !== null &&
            now - last.at < DOUBLE_TAP_INTERVAL_MS &&
            Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_DISTANCE_PX;
          if (isDouble) {
            // ダブルタップ確定: 遅延予約中のシングルタップ発火をキャンセルしてズームに切替
            if (pendingTapTimerRef.current) {
              clearTimeout(pendingTapTimerRef.current);
              pendingTapTimerRef.current = null;
            }
            lastTapRef.current = null;
            // 既に拡大中なら等倍へ戻す（Google Maps 互換のトグル動作）
            const target = zoomRef.current > 1.1 ? INITIAL_ZOOM : DOUBLE_TAP_ZOOM_TO;
            applyZoomAtClientPoint(target, e.clientX, e.clientY);
          } else {
            // シングルタップ候補: 次タップ到達までの間 onTap 発火を遅延予約
            lastTapRef.current = { at: now, x: e.clientX, y: e.clientY };
            if (pendingTapTimerRef.current) clearTimeout(pendingTapTimerRef.current);
            const onTap = optionsRef.current.onTap;
            pendingTapTimerRef.current = setTimeout(() => {
              pendingTapTimerRef.current = null;
              lastTapRef.current = null;
              onTap?.();
            }, DOUBLE_TAP_INTERVAL_MS);
          }
        }
        tapTrackerRef.current = null;
      }
    },
    [applyZoomAtClientPoint, centerAfterPinch]
  );

  return {
    zoom,
    minZoom,
    maxZoom: MAX_ZOOM,
    containerSize,
    setZoom,
    zoomByFactor,
    scrollRef,
    isPanning,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
  };
}
