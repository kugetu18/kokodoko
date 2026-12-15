// 評価用の合成データ（エリア 1・スポット既定 240・アンカー 3）。シードが同じなら同じデータになる。
import { computeDistance } from '@/lib/chat/geometry';
import type { AnchorPoint, Area, Position, Spot } from '@/lib/types';
import { createRng, sha256OfJson, type Rng } from './random';

export const DEFAULT_SPOT_COUNT = 240;
export const AREA_ID = 'eval-park';

/** スポットの主ラベル（カタログ語）と、既定 240 件のときの件数。 */
export const SPOT_TYPE_COUNTS: ReadonlyArray<readonly [label: string, count: number]> = [
  ['アトラクション', 50],
  ['飲食', 30],
  ['ショップ', 25],
  ['トイレ', 25],
  ['カフェ', 15],
  ['展示', 15],
  ['自販機', 15],
  ['休憩所', 10],
  ['AED', 8],
  ['給水', 8],
  ['授乳室', 6],
  ['ロッカー', 6],
  ['移動手段', 6],
  ['ATM', 4],
  ['喫煙所', 4],
  ['案内所', 3],
  ['救護室', 3],
  ['車椅子貸出', 2],
  ['ベビーカー貸出', 2],
  ['駐車場', 3],
];

/** 同名スポット（name が「トイレ」）の件数。名前を指定する問題には使わない。 */
export const SAME_NAME_TOILET_COUNT = 6;
export const SAME_NAME = 'トイレ';

/** 第 2・第 3 のラベル（0〜2 個）。機能のラベルは付けない（正解を曖昧にしないため）。 */
const SECONDARY_LABELS = [
  '子供向け',
  '屋内',
  '屋外',
  '写真映え',
  '静か',
  '賑やか',
  'ファミリー向け',
  '車椅子可',
  '景観良',
  '涼しい',
];

export interface EnglishName {
  latin: string;
  /** 片仮名の読み（片仮名で聞く問題に使う）。 */
  kana: string;
}

/** 英語名だけのスポット（主ラベルごと）。既定 240 件では全件（36 件、15%）を使う。 */
const ENGLISH_NAMES: Record<string, readonly EnglishName[]> = {
  アトラクション: [
    { latin: 'Galaxy Coaster', kana: 'ギャラクシーコースター' },
    { latin: 'Dragon Flight', kana: 'ドラゴンフライト' },
    { latin: 'Sky Wheel', kana: 'スカイホイール' },
    { latin: 'Willow River', kana: 'ウィローリバー' },
    { latin: 'Spooky Hall', kana: 'スプーキーホール' },
    { latin: 'Rocket Spin', kana: 'ロケットスピン' },
    { latin: 'Pirate Voyage', kana: 'パイレーツボヤージュ' },
    { latin: 'Magic Carousel', kana: 'マジックカルーセル' },
    { latin: 'Thunder Drop', kana: 'サンダードロップ' },
    { latin: 'Star Racer', kana: 'スターレーサー' },
    { latin: 'Wonder Maze', kana: 'ワンダーメイズ' },
    { latin: 'Rapids Run', kana: 'ラピッズラン' },
  ],
  飲食: [
    { latin: "Pirate's Grill", kana: 'パイレーツグリル' },
    { latin: 'Sunset Diner', kana: 'サンセットダイナー' },
    { latin: 'Burger Harbor', kana: 'バーガーハーバー' },
    { latin: 'Noodle Garden', kana: 'ヌードルガーデン' },
    { latin: 'Ocean Kitchen', kana: 'オーシャンキッチン' },
    { latin: 'Pizza Terrace', kana: 'ピザテラス' },
    { latin: 'Royal Buffet', kana: 'ロイヤルビュッフェ' },
    { latin: 'Taco Town', kana: 'タコタウン' },
  ],
  ショップ: [
    { latin: 'Sunny Shop', kana: 'サニーショップ' },
    { latin: 'Treasure Store', kana: 'トレジャーストア' },
    { latin: 'Candy Corner', kana: 'キャンディコーナー' },
    { latin: 'Toy Box', kana: 'トイボックス' },
    { latin: 'Gift Gallery', kana: 'ギフトギャラリー' },
    { latin: 'Star Market', kana: 'スターマーケット' },
  ],
  カフェ: [
    { latin: 'Moonlight Café', kana: 'ムーンライトカフェ' },
    { latin: 'Forest Café', kana: 'フォレストカフェ' },
    { latin: 'Cloud Café', kana: 'クラウドカフェ' },
    { latin: 'Harbor Café', kana: 'ハーバーカフェ' },
    { latin: 'Garden Café', kana: 'ガーデンカフェ' },
    { latin: 'Rainbow Café', kana: 'レインボーカフェ' },
  ],
  展示: [
    { latin: 'Dino Museum', kana: 'ダイノミュージアム' },
    { latin: 'Ocean Gallery', kana: 'オーシャンギャラリー' },
    { latin: 'Space Hall', kana: 'スペースホール' },
    { latin: 'Butterfly House', kana: 'バタフライハウス' },
  ],
};

/** 日本語名の組み立て（形容 × 名詞）。名詞が機能語を含むなら、その主ラベルの種類にだけ使う。 */
const NAME_ADJECTIVES = [
  '星降る', '虹色の', '風の', '月影の', '黄金の', '森の', '海賊の', '夢見る', 'きらめく', '魔法の',
  '白い', '青空の', '秘密の', '雪の', '花咲く', '銀河の', '太陽の', '小さな', '不思議の', '時計塔の',
];
const NAME_NOUNS: Record<string, readonly string[]> = {
  アトラクション: [
    'メリーゴーラウンド', 'コースター', '観覧車', 'ゴーカート', 'シアター', '迷路',
    'ボートライド', 'ブランコ', '空中散歩', '探検ツアー', '汽車', 'ティーカップ',
  ],
  飲食: ['レストラン', '食堂', 'グリル', 'キッチン', 'ダイナー', '洋食亭'],
  ショップ: ['ショップ', 'ストア', '雑貨店', 'おみやげ館', '商店'],
  カフェ: ['カフェ', '喫茶室', 'ティールーム'],
  展示: ['ギャラリー', 'ミュージアム', '水族館', '標本館', '記念館'],
};

/** 設備のスポットの名前は「場所 ＋ 機能語」。 */
const FACILITY_SUFFIX: Record<string, string> = {
  トイレ: 'トイレ',
  自販機: '自販機コーナー',
  休憩所: '休憩所',
  AED: 'AED',
  給水: '給水所',
  授乳室: '授乳室',
  ロッカー: 'コインロッカー',
  移動手段: 'バス停',
  ATM: 'ATM',
  喫煙所: '喫煙所',
  案内所: 'インフォメーション',
  救護室: '救護室',
  車椅子貸出: '車椅子貸出所',
  ベビーカー貸出: 'ベビーカー貸出所',
  駐車場: '駐車場',
};
const PLACES = [
  'ひまわり通り', '噴水広場', '森の小径', '湖畔', '西ゲート', '東ゲート', '南ゲート', '時計台',
  '大階段', '花時計', '風車の丘', '芝生広場', '桟橋', '石畳通り', '竹林', 'バラ園', '北の丘',
  '南の丘', '展望デッキ', '円形劇場前', '橋のたもと', '中央通り', '港エリア', '森エリア',
  '冒険エリア', '夢エリア', '星の広場', '月の広場', '虹の橋', '白樺並木', '野外ステージ',
  '池のほとり', '迎賓館前', '灯台下', '果樹園', '水車小屋', '鐘楼前', '砂浜', '温室前', '牧草地',
];

/** アンカー 3 地点（位置は固定）。 */
export const ANCHORS: readonly AnchorPoint[] = [
  { id: 'anc-gate', areaId: AREA_ID, label: '正面ゲート', position: { x: 0.5, y: 0.95 }, createdAt: 1 },
  { id: 'anc-plaza', areaId: AREA_ID, label: '中央広場', position: { x: 0.5, y: 0.5 }, createdAt: 1 },
  { id: 'anc-north', areaId: AREA_ID, label: '北エリア入口', position: { x: 0.2, y: 0.1 }, createdAt: 1 },
];

export interface EvalDataset {
  seed: number;
  area: Area;
  spots: Spot[];
  anchors: AnchorPoint[];
  /** 英語名だけのスポット（spotId → 名前と読み）。 */
  englishNames: Record<string, EnglishName>;
  /** 言語判定の前に取り除く固有名（スポット名・読み・アンカー名・エリア名。長い順）。 */
  properNames: string[];
  /** { area, spots, anchors } の SHA-256。 */
  hash: string;
}

export interface DatasetOptions {
  spotCount?: number;
}

/** 件数を spotCount に合わせて比例配分する（各種類 1 件以上。差分はアトラクションで吸収）。 */
export function scaledTypeCounts(spotCount: number): Array<[string, number]> {
  const base = SPOT_TYPE_COUNTS.reduce((sum, [, c]) => sum + c, 0);
  const counts: Array<[string, number]> = SPOT_TYPE_COUNTS.map(([label, c]) => [
    label,
    spotCount === base ? c : Math.max(1, Math.round((c * spotCount) / base)),
  ]);
  const total = counts.reduce((sum, [, c]) => sum + c, 0);
  counts[0][1] += spotCount - total;
  if (counts[0][1] < 1) throw new Error(`spotCount が小さすぎます（${spotCount}）`);
  return counts;
}

function randomPosition(rng: Rng): Position {
  const coord = () => Number((0.02 + rng.next() * 0.96).toFixed(4));
  return { x: coord(), y: coord() };
}

function tooClose(p: Position, others: readonly Position[]): boolean {
  return others.some((o) => Math.hypot(p.x - o.x, p.y - o.y) < 0.01);
}

function placeSpot(rng: Rng, others: readonly Position[]): Position {
  for (let i = 0; i < 10_000; i++) {
    const p = randomPosition(rng);
    if (!tooClose(p, others)) return p;
  }
  throw new Error('スポットの位置を決められませんでした（密集しすぎ）');
}

/** 主ラベル × アンカーごとに、丸め後の距離が同値になる組を探す。見つかれば後ろのスポットの index。 */
function findDistanceTie(spots: readonly Spot[], primary: readonly string[]): number | null {
  const byLabel = new Map<string, number[]>();
  primary.forEach((label, i) => byLabel.set(label, [...(byLabel.get(label) ?? []), i]));
  for (const indexes of byLabel.values()) {
    for (const anchor of ANCHORS) {
      const seen = new Set<number>();
      for (const i of indexes) {
        const d = computeDistance(spots[i].position, anchor.position);
        if (seen.has(d)) return i;
        seen.add(d);
      }
    }
  }
  return null;
}

export function generateDataset(seed: number, options: DatasetOptions = {}): EvalDataset {
  const spotCount = options.spotCount ?? DEFAULT_SPOT_COUNT;
  const rng = createRng(seed);
  const typeCounts = scaledTypeCounts(spotCount);
  const ratio = spotCount / DEFAULT_SPOT_COUNT;

  // 種類ごとの名前（英語名 → 日本語名の順に割り当てる）
  interface Draft {
    label: string;
    name: string;
    english?: EnglishName;
  }
  const drafts: Draft[] = [];
  const usedNames = new Set<string>();
  const places = rng.shuffle(PLACES);
  for (const [label, count] of typeCounts) {
    const english = ENGLISH_NAMES[label] ?? [];
    const englishCount = Math.min(english.length, Math.round(english.length * ratio), count);
    for (let i = 0; i < englishCount; i++) {
      drafts.push({ label, name: english[i].latin, english: english[i] });
      usedNames.add(english[i].latin);
    }
    const rest = count - englishCount;
    if (NAME_NOUNS[label]) {
      const combos = rng.shuffle(
        NAME_ADJECTIVES.flatMap((adj) => NAME_NOUNS[label].map((noun) => `${adj}${noun}`)),
      );
      let k = 0;
      for (let i = 0; i < rest; i++) {
        while (usedNames.has(combos[k])) k++;
        if (k >= combos.length) throw new Error(`${label} の名前が足りません`);
        usedNames.add(combos[k]);
        drafts.push({ label, name: combos[k] });
        k++;
      }
    } else {
      const suffix = FACILITY_SUFFIX[label];
      const sameName = label === 'トイレ' ? Math.min(SAME_NAME_TOILET_COUNT, rest) : 0;
      for (let i = 0; i < sameName; i++) drafts.push({ label, name: SAME_NAME });
      const offset = rng.int(0, places.length - 1);
      for (let i = 0; i < rest - sameName; i++) {
        if (i >= places.length) throw new Error(`${label} の場所の名前が足りません`);
        const name = `${places[(offset + i) % places.length]}${suffix}`;
        usedNames.add(name);
        drafts.push({ label, name });
      }
    }
  }

  // ID の並びに種類が偏らないよう並べ替え、位置とラベルを付ける
  const ordered = rng.shuffle(drafts);
  const positions: Position[] = [];
  const englishNames: Record<string, EnglishName> = {};
  const spots: Spot[] = ordered.map((d, i) => {
    const id = `sp-${String(i + 1).padStart(3, '0')}`;
    const position = placeSpot(rng, positions);
    positions.push(position);
    const extra = rng.shuffle(SECONDARY_LABELS).slice(0, rng.int(0, 2));
    if (extra.includes('屋内') && extra.includes('屋外')) extra.pop();
    const labels = [d.label, ...extra];
    if (d.english) englishNames[id] = d.english;
    return {
      id,
      areaId: AREA_ID,
      name: d.name,
      labels,
      description: `${d.name}。${labels.join('・')}。`,
      position,
      createdAt: 1,
    };
  });

  // 採点に使う距離に同値を出さない（route の並べ替えは安定ソートなので、同値だと正解が一意に決まらない）
  const primary = ordered.map((d) => d.label);
  for (let guard = 0; ; guard++) {
    if (guard > 10_000) throw new Error('距離の同値を解消できませんでした');
    const tie = findDistanceTie(spots, primary);
    if (tie === null) break;
    const others = spots.filter((_, i) => i !== tie).map((s) => s.position);
    spots[tie] = { ...spots[tie], position: placeSpot(rng, others) };
  }

  const fallbackSpot = spots.find((s) => s.labels[0] === '案内所');
  const area: Area = {
    id: AREA_ID,
    name: '評価用テーマパーク',
    domain: 'theme-park',
    spotsRevision: 1,
    fallbackMessage: 'インフォメーションセンターでお尋ねください',
    ...(fallbackSpot ? { fallbackSpotId: fallbackSpot.id } : {}),
    createdAt: 1,
  };
  const anchors = ANCHORS.map((a) => ({ ...a, position: { ...a.position } }));

  const properNames = [
    ...new Set([
      ...spots.map((s) => s.name),
      ...Object.values(englishNames).flatMap((n) => [n.latin, n.kana]),
      ...anchors.map((a) => a.label),
      area.name,
    ]),
  ].sort((a, b) => b.length - a.length);

  return {
    seed,
    area,
    spots,
    anchors,
    englishNames,
    properNames,
    hash: sha256OfJson({ area, spots, anchors }),
  };
}
