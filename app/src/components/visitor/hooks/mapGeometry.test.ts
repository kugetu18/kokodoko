import { describe, expect, it, vi } from 'vitest';
import {
  BASE_MIN_ZOOM,
  DEFAULT_MAP_ASPECT_RATIO,
  MAX_ZOOM,
  centerPointScroll,
  centerWholeMapScroll,
  clampZoom,
  computeCoverZoom,
  computeFitZoom,
  computeMinZoom,
  computeResizeView,
  isWholeMapFit,
  resolveMapAspectRatio,
  vhToPx,
} from '@/components/visitor/hooks/mapGeometry';

// node 環境には window が無いため bottomInset は 0 として扱われる。
function fakeEl(clientWidth: number, clientHeight: number): HTMLDivElement {
  return { clientWidth, clientHeight } as HTMLDivElement;
}

describe('computeCoverZoom', () => {
  it('横長マップで縦が不足するとき縦を覆う zoom を返す', () => {
    // 必要 zoom = 800 * 2 / 400 = 4
    expect(computeCoverZoom(400, 800, 2)).toBe(4);
  });

  it('縦長マップでは 1.0 を返す', () => {
    // 必要 zoom = 400 * 0.5 / 400 = 0.5 < 1
    expect(computeCoverZoom(400, 400, 0.5)).toBe(1.0);
  });

  it('必要 zoom がちょうど 1.0 のとき 1.0 を返す', () => {
    expect(computeCoverZoom(400, 400, 1)).toBe(1.0);
  });

  it('containerW が 0 以下のとき 1.0 を返す', () => {
    expect(computeCoverZoom(0, 800, 2)).toBe(1.0);
  });

  it('containerH が 0 以下のとき 1.0 を返す', () => {
    expect(computeCoverZoom(400, 0, 2)).toBe(1.0);
  });
});

describe('centerPointScroll', () => {
  it('clientWidth が 0 のとき null を返す', () => {
    expect(centerPointScroll(fakeEl(0, 600), { x: 0.5, y: 0.5 }, 1, 1, 0, 0)).toBeNull();
  });

  it('clientHeight が 0 のとき null を返す', () => {
    expect(centerPointScroll(fakeEl(400, 0), { x: 0.5, y: 0.5 }, 1, 1, 0, 0)).toBeNull();
  });

  it('マップ中央の点は topInset 0 のとき left/top ともにマップ中央の寸法に一致する', () => {
    // innerW=400, innerH=400。left = 200 + 200 - 200 = 200、top = 300 + 200 - 300 = 200
    expect(centerPointScroll(fakeEl(400, 600), { x: 0.5, y: 0.5 }, 1, 1, 0, 0)).toEqual({
      left: 200,
      top: 200,
    });
  });

  it('左上端（0,0）の点は left/top とも 0 になる', () => {
    // left = 200 + 0 - 200 = 0、top = 300 + 0 - 300 = 0
    expect(centerPointScroll(fakeEl(400, 600), { x: 0, y: 0 }, 1, 1, 0, 0)).toEqual({
      left: 0,
      top: 0,
    });
  });

  it('topInset を指定すると visible 中央が下がり top がその半分だけ減る', () => {
    // visibleCenterY = (100 + 600) / 2 = 350 → top = 300 + 200 - 350 = 150
    expect(centerPointScroll(fakeEl(400, 600), { x: 0.5, y: 0.5 }, 1, 1, 100, 0)).toEqual({
      left: 200,
      top: 150,
    });
  });

  it('zoom を上げるとマップ寸法に比例して scroll 量が増える', () => {
    // zoom=2: innerW=800, innerH=800。left = 800*0.5 = 400、top = 300 + 400 - 300 = 400
    expect(centerPointScroll(fakeEl(400, 600), { x: 0.5, y: 0.5 }, 2, 1, 0, 0)).toEqual({
      left: 400,
      top: 400,
    });
  });

  it('bottomInsetVh と window があるとき vh を px に換算して visible 中央が上がる', () => {
    vi.stubGlobal('window', { innerHeight: 800 });
    // bottomInsetPx = 800 * 25 / 100 = 200。visibleCenterY = (0 + 600 - 200) / 2 = 200
    // top = 300 + 200 - 200 = 300（/100 が無いと bottomInsetPx = 20000 となり top は大きく外れる）
    expect(centerPointScroll(fakeEl(400, 600), { x: 0.5, y: 0.5 }, 1, 1, 0, 25)).toEqual({
      left: 200,
      top: 300,
    });
  });

  it('mapAspectRatio が大きい（横長）ほど縦方向の寸法が小さくなる', () => {
    // aspect=2: innerW=400, innerH=200。top = 300 + 200 * 1 - 300 = 200（y=1）
    expect(centerPointScroll(fakeEl(400, 600), { x: 1, y: 1 }, 1, 2, 0, 0)).toEqual({
      left: 400,
      top: 200,
    });
  });
});

// 地図の縦横比（width / height）。縦長はデザインの地図（2000×2800）、横長は 4:3
const PORTRAIT = 5 / 7;
const LANDSCAPE = 4 / 3;

// 計測した来館者画面の入れ物の実寸（画面の大きさから検索バーの高さ 63px を引いたもの。
// スクロールバーは隠すので幅は画面の幅のまま）と、地図の全体が収まる倍率の期待値
const FIT_TABLE: Array<{ name: string; w: number; h: number; portrait: number; landscape: number }> = [
  { name: 'パソコン 1200×800', w: 1200, h: 737, portrait: 0.4387, landscape: 0.8189 },
  { name: 'パソコン 1440×900', w: 1440, h: 837, portrait: 0.4152, landscape: 0.775 },
  { name: 'タブレット横 1180×820', w: 1180, h: 757, portrait: 0.4582, landscape: 0.8554 },
  { name: 'タブレット縦 820×1180', w: 820, h: 1117, portrait: 0.9732, landscape: 1 },
  { name: 'スマートフォン 390×844', w: 390, h: 781, portrait: 1, landscape: 1 },
];

describe('computeFitZoom', () => {
  // 画面と地図の形ごとに、幅と高さのきつい方に合わせた倍率になる
  it.each(FIT_TABLE)('$name の縦長・横長の地図で全体が収まる倍率を返す', ({ w, h, portrait, landscape }) => {
    expect(computeFitZoom(w, h, PORTRAIT)).toBeCloseTo(portrait, 3);
    expect(computeFitZoom(w, h, LANDSCAPE)).toBeCloseTo(landscape, 3);
  });

  it('幅の方がきついときは 1.0（zoom の基準が入れ物の幅のため）', () => {
    expect(computeFitZoom(400, 2000, 1)).toBe(1);
  });

  // 入れ物の寸法が未計測のときや縦横比が不正なときは 1.0（下限を 0.8 のままにする）
  it.each([
    [0, 800, 1],
    [400, 0, 1],
    [400, 800, 0],
    [400, 800, Number.NaN],
  ])('寸法 %d×%d・縦横比 %d のときは 1.0 を返す', (w, h, aspect) => {
    expect(computeFitZoom(w, h, aspect)).toBe(1);
  });
});

describe('computeMinZoom', () => {
  it('全体が収まる倍率が 0.8 より小さいときは、その倍率を下限にする（パソコン・縦長）', () => {
    expect(computeMinZoom(1200, 737, PORTRAIT)).toBeCloseTo(0.4387, 3);
  });

  it('全体が収まる倍率が 0.8 以上のときは 0.8 のまま（スマートフォン・パソコンの横長）', () => {
    expect(computeMinZoom(390, 781, PORTRAIT)).toBe(BASE_MIN_ZOOM);
    expect(computeMinZoom(1200, 737, LANDSCAPE)).toBe(BASE_MIN_ZOOM);
  });

  it('入れ物が未計測のときは 0.8', () => {
    expect(computeMinZoom(0, 0, PORTRAIT)).toBe(BASE_MIN_ZOOM);
  });
});

describe('clampZoom', () => {
  it('下限より小さい値は下限に、上限より大きい値は上限にする', () => {
    expect(clampZoom(0.1, 0.44)).toBe(0.44);
    expect(clampZoom(9, 0.44)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5, 0.44)).toBe(1.5);
  });
});

describe('isWholeMapFit', () => {
  it('全体が収まる倍率以下なら true、それより大きければ false', () => {
    // パソコン・縦長: 収まる倍率は約 0.4387
    expect(isWholeMapFit(0.4387, 1200, 737, PORTRAIT)).toBe(true);
    expect(isWholeMapFit(0.3, 1200, 737, PORTRAIT)).toBe(true);
    expect(isWholeMapFit(0.512, 1200, 737, PORTRAIT)).toBe(false);
  });

  it('端数の誤差（0.001 未満）は収まる扱いにする', () => {
    const fit = computeFitZoom(1200, 737, PORTRAIT);
    expect(isWholeMapFit(fit + 0.0005, 1200, 737, PORTRAIT)).toBe(true);
  });

  it('入れ物が未計測のときは false', () => {
    expect(isWholeMapFit(0.5, 0, 737, PORTRAIT)).toBe(false);
    expect(isWholeMapFit(0.5, 1200, 0, PORTRAIT)).toBe(false);
  });
});

describe('centerWholeMapScroll', () => {
  it('地図の中心を入れ物の中央に置く（inset 0）', () => {
    // 入れ物 1000×600、zoom 0.4、縦横比 1 → 地図 400×400。
    // left = innerW/2 = 200。地図の上端は (600-400)/2 = 100 → top = 300 - 100 = 200
    expect(centerWholeMapScroll(1000, 600, 0.4, 1, 0, 0)).toEqual({ left: 200, top: 200 });
  });

  it('シートが覆うとき、地図の中心を visible 範囲の中央に置く', () => {
    // visible 中央 = (0 + 600 - 200) / 2 = 200。地図の上端 = 200 - 100 = 100 → top = 300 - 100 = 200
    // 地図 200×200（zoom 0.2）
    expect(centerWholeMapScroll(1000, 600, 0.2, 1, 0, 200)).toEqual({ left: 100, top: 200 });
  });

  it('visible 範囲に入りきらないときは、地図の上端が入れ物の外に出ないよう上端を 0 に止める', () => {
    // 地図 500×500（zoom 0.5）、visible 中央 = (600 - 300) / 2 = 150 → 上端 -100 → 0 に止める
    // top = 300 - 0 = 300
    expect(centerWholeMapScroll(1000, 600, 0.5, 1, 0, 300)).toEqual({ left: 250, top: 300 });
  });

  it('検索バーの inset が大きいときは、地図の下端が入れ物の外に出ないよう止める', () => {
    // 地図 500×500、visible 中央 = (500 + 600) / 2 = 550 → 上端 300 → 上限 600-500=100 に止める
    // top = 300 - 100 = 200
    expect(centerWholeMapScroll(1000, 600, 0.5, 1, 500, 0)).toEqual({ left: 250, top: 200 });
  });

  it('地図が入れ物より高いときは、visible 中央に置くだけにする', () => {
    // 地図 1000×1000（zoom 1）、visible 中央 300 → 上端 -200 → top = 300 + 200 = 500
    expect(centerWholeMapScroll(1000, 600, 1, 1, 0, 0)).toEqual({ left: 500, top: 500 });
  });

  it('パソコン・縦長の下限では、地図の左右の余白が等しくなる', () => {
    const zoom = computeFitZoom(1200, 737, PORTRAIT);
    const { left } = centerWholeMapScroll(1200, 737, zoom, PORTRAIT, 0, 0);
    // 地図の画面上の左端 = スペーサー(600) - scrollLeft。右の余白 = 1200 - (左端 + 地図の幅)
    const mapLeft = 600 - left;
    const mapRight = 1200 - (mapLeft + zoom * 1200);
    expect(mapLeft).toBeCloseTo(mapRight, 6);
  });
});

describe('computeResizeView', () => {
  const base = { topInsetPx: 0, bottomInsetPx: 0 };

  it('入れ物の中央に見えていた地図上の点を、新しい寸法でも中央に保つ', () => {
    // 前: 400×800、zoom 2、縦横比 1 → 地図 800×800。scroll (200, 600) は地図上の (0.25, 0.75)
    // 後: 800×400、zoom 2 → 地図 1600×1600 → (400, 1200)
    expect(
      computeResizeView({
        ...base,
        prevW: 400,
        prevH: 800,
        nextW: 800,
        nextH: 400,
        zoom: 2,
        mapAspectRatio: 1,
        scrollLeft: 200,
        scrollTop: 600,
      })
    ).toEqual({ zoom: 2, left: 400, top: 1200 });
  });

  it('新しい寸法で下限が上がったときは、倍率を下限まで引き上げる', () => {
    // パソコン・縦長の下限（約 0.44）にいた状態から、スマートフォンの寸法（下限 0.8）へ
    const r = computeResizeView({
      ...base,
      prevW: 1200,
      prevH: 737,
      nextW: 390,
      nextH: 781,
      zoom: 0.4387,
      mapAspectRatio: PORTRAIT,
      scrollLeft: 263,
      scrollTop: 369,
    });
    expect(r.zoom).toBe(BASE_MIN_ZOOM);
    // 0.8 は縦長の地図がスマートフォンに収まる倍率なので、全体を中央に寄せる
    expect(r).toEqual({ zoom: BASE_MIN_ZOOM, ...centerWholeMapScroll(390, 781, 0.8, PORTRAIT, 0, 0) });
  });

  it('前の地図の寸法が 0 のときは、地図の中心を中央に置く', () => {
    // 地図 1600×1600（zoom 4、縦横比 1、入れ物 400 幅）→ 中心は (800, 800)
    expect(
      computeResizeView({
        ...base,
        prevW: 0,
        prevH: 0,
        nextW: 400,
        nextH: 300,
        zoom: 4,
        mapAspectRatio: 1,
        scrollLeft: 0,
        scrollTop: 0,
      })
    ).toEqual({ zoom: 4, left: 800, top: 800 });
  });
});

// 描画（CSS の aspectRatio）と計算が同じ縦横比を使うための正規化。
// 縦横比で割る計算があるため、不正な値はすべて既定の 4:3 にそろうことを確かめる。
describe('resolveMapAspectRatio', () => {
  it('既定値は 4:3', () => {
    expect(DEFAULT_MAP_ASPECT_RATIO).toBe(4 / 3);
  });

  it('有限で 0 より大きい値はそのまま使う', () => {
    expect(resolveMapAspectRatio(1.5)).toBe(1.5);
    expect(resolveMapAspectRatio(0.5)).toBe(0.5);
  });

  it.each([
    ['0', 0],
    ['負の値', -1.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['undefined', undefined],
    ['null', null],
  ])('%s のときは既定の 4:3', (_label, value) => {
    expect(resolveMapAspectRatio(value)).toBe(DEFAULT_MAP_ASPECT_RATIO);
  });
});

describe('vhToPx', () => {
  it('window が無い（node）ときは 0', () => {
    expect(vhToPx(30)).toBe(0);
  });

  it('window があるときは innerHeight の割合を返す', () => {
    vi.stubGlobal('window', { innerHeight: 1000 });
    expect(vhToPx(30)).toBe(300);
  });
});
