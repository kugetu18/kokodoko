// アプリで扱うエンティティの型定義。

import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';

export interface Position {
  // 正規化座標（0.0〜1.0）。マップ画像の幅・高さで割った比率。
  x: number;
  y: number;
}

export interface Area {
  id: string;
  name: string;
  // 取消後に画像未アップロードの状態もありうるため optional
  mapImagePath?: string;        // GCS object path: e.g. "areas/{areaId}/{版}.webp"
  mapAspectRatio?: number;      // width / height
  // 該当なし応答の文言（例「詳細はインフォメーションカウンターでご確認ください」）。
  // 未設定なら中立的なデフォルト文言を AI に生成させる（chat API 側の buildFallbackInstruction 参照）。
  fallbackMessage?: string;
  // 該当なし応答時にピン立てするスポット id（同エリア内）。fallbackMessage と組み合わせて使う。
  fallbackSpotId?: string;
  // 施設タイプ。管理画面のラベル入力 UI で「ドメイン系タブ」を
  // この値で自動フィルタする。未設定（汎用施設）の場合は全ドメイン語彙を選択可能。
  // 新ドメイン（美術館・水族館等）を追加する際は SpotLabelDomain の enum も併せて拡張する。
  domain?: SpotLabelDomain;
  // ピンの施設名ラベル表示のエリア既定値（一括の初期値。意味規則ではない）。
  // 'hide' のときラベルを既定で隠す。未設定/'show' は表示（現状挙動を維持）。
  // 最終判断は Spot.labelVisibility が上書きする。AI 入力には載せない。
  spotLabelDefault?: 'show' | 'hide';
  // スポット集合の改版番号（Context Cache 無効化用）。スポットの作成・更新・削除で +1。
  // Stage1 のキャッシュキー `area:{areaId}:v{spotsRevision}` に組み込み、変更後の次リクエストで
  // 自動的に cache miss → 再構築される。
  spotsRevision?: number;
  createdAt: number;
}

/**
 * Firestore から読み出した Area ドキュメントを正規化。
 * fallback 系フィールドは空文字や空白のみのときは undefined に揃え、保存時に Firestore 上に
 * 空文字が残らないようにする。
 */
export function normalizeArea(data: unknown): Area {
  const raw = data as Partial<Area>;
  const fallbackMessage =
    typeof raw.fallbackMessage === 'string' && raw.fallbackMessage.trim().length > 0
      ? raw.fallbackMessage.trim()
      : undefined;
  const fallbackSpotId =
    typeof raw.fallbackSpotId === 'string' && raw.fallbackSpotId.trim().length > 0
      ? raw.fallbackSpotId.trim()
      : undefined;
  // 既知ドメインのみ採用。未知文字列・undefined は「ドメイン未設定」として落とす。
  const domain =
    raw.domain === 'shrine' || raw.domain === 'zoo' || raw.domain === 'theme-park'
      ? raw.domain
      : undefined;
  // 'hide' のみ永続化対象。'show'/未設定は「表示（既定）」として undefined に揃える。
  const spotLabelDefault = raw.spotLabelDefault === 'hide' ? 'hide' : undefined;
  // spotsRevision は非負整数。未設定なら 0（Context Cache キーの v0 として機能）。
  const spotsRevision =
    typeof raw.spotsRevision === 'number' && Number.isFinite(raw.spotsRevision) && raw.spotsRevision >= 0
      ? Math.floor(raw.spotsRevision)
      : 0;
  return {
    id: raw.id ?? '',
    name: raw.name ?? '',
    ...(raw.mapImagePath ? { mapImagePath: raw.mapImagePath } : {}),
    ...(typeof raw.mapAspectRatio === 'number' ? { mapAspectRatio: raw.mapAspectRatio } : {}),
    ...(fallbackMessage ? { fallbackMessage } : {}),
    ...(fallbackSpotId ? { fallbackSpotId } : {}),
    ...(domain ? { domain } : {}),
    ...(spotLabelDefault ? { spotLabelDefault } : {}),
    spotsRevision,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

/**
 * スポット。分類は `labels` 1 本に統合されている。
 *
 *   - labels:      スポットの「設備・対象者・雰囲気・ドメイン」を表す文字列ラベル群。
 *                  Stage1（粗選別）の主要検索信号。カタログ語と自由ラベルが混在する。
 *   - description: 「AI 回答時の補足説明」。Stage2（回答生成）専用で検索には使わない。
 */
export interface Spot {
  id: string;
  areaId: string;
  name: string;
  labels: string[];
  description: string;
  position: Position;
  // 公式ページ等の外部リンク（任意）。来館者がピンをタップした詳細カードでのみ使用し、
  // AI 入力には絶対に載せない（入力トークン・検索精度に非影響という不変条件）。
  url?: string;
  // スポット画像の GCS オブジェクトパス（任意）。例 "spots/{spotId}/{版}.webp"。
  // url と同様、AI 入力には載せず詳細カード表示専用。
  imagePath?: string;
  // ピンの施設名ラベル表示のスポット個別設定（最終権限）。
  // 'show'/'hide' は明示上書き、未設定/'inherit' はエリア既定（spotLabelDefault）に従う。
  // マップ画像に名前が既に印字されている地点を運用者がピン単位で消すための設定。AI 入力には載せない。
  labelVisibility?: 'inherit' | 'show' | 'hide';
  createdAt: number;
}

// 外部リンクは http(s) のみ許可（来館者ブラウザで target=_blank 遷移するため、
// javascript: 等の危険スキームを弾く）。書き込み API と読み取り正規化で共用する。
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * スポット URL 入力の正規化。http(s) で始まる非空文字列のみ採用し、それ以外は undefined。
 * POST/PATCH の書き込みバリデーションと normalizeSpot の読み取りで共用する。
 */
export function normalizeSpotUrl(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  return trimmed.length > 0 && HTTP_URL_RE.test(trimmed) ? trimmed : undefined;
}

export interface AnchorPoint {
  id: string;
  areaId: string;
  label: string;
  position: Position;
  createdAt: number;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  gcsPath: string;              // e.g. "knowledge/{areaId|_global}/{docId}.txt"
  // 必須。横断は GLOBAL_AREA_ID。Firestore 上で欠けている・空の文書は
  // normalizeKnowledgeDoc() で GLOBAL_AREA_ID に補完する。
  areaId: string;
  syncStatus: 'pending' | 'synced' | 'failed';
  syncedAt?: number;
  syncError?: string;
  createdAt: number;
}

// 既知ラベルカタログの層。設備・対象者・雰囲気は全ドメイン共通、ドメインのみ施設タイプ別。
export type SpotLabelLayer = 'equipment' | 'audience' | 'atmosphere' | 'domain';
export type SpotLabelDomain = 'shrine' | 'zoo' | 'theme-park';

export interface SpotLabelDefinition {
  value: string;
  label: string;
  layer: SpotLabelLayer;
  // domain 層のみ設定。設備/対象者/雰囲気は undefined（全ドメイン共通）
  domain?: SpotLabelDomain;
  // 管理画面のツールチップ・autocomplete 検索対象に使う短い説明
  description?: string;
}

/**
 * 既知ラベルカタログ（設備・対象者・雰囲気・ドメインの 4 層構造）。
 *
 * 役割は「入力補助・描画・業務ルールのメタデータ」で、検索軸ではない。
 * 自由ラベル（カタログ外の labels 要素）も Stage1 はカタログ内外を区別せず照合する。
 *
 * value は全層 日本語そのまま。`value === label` を基本とし、
 * 表記カスタマイズの余地を残すため label フィールドは独立で持つ。
 */
export const SPOT_CATEGORIES: ReadonlyArray<SpotLabelDefinition> = [
  // ---- 設備系（equipment）24 件 ----
  { value: 'トイレ',         label: 'トイレ',         layer: 'equipment', description: '公衆トイレ全般' },
  { value: '多目的トイレ',   label: '多目的トイレ',   layer: 'equipment', description: '車椅子・オストメイト・介助に対応したトイレ' },
  { value: '飲食',           label: '飲食',           layer: 'equipment', description: 'レストラン・食事中心の店（カフェは別ラベル）' },
  { value: 'カフェ',         label: 'カフェ',         layer: 'equipment', description: 'カフェ・喫茶店・お茶や軽食でゆっくりできる場所' },
  { value: 'ショップ',       label: 'ショップ',       layer: 'equipment', description: '物販・売店・おみやげ' },
  { value: 'ATM',            label: 'ATM',            layer: 'equipment', description: '銀行ATM・両替機' },
  { value: 'AED',            label: 'AED',            layer: 'equipment', description: '自動体外式除細動器' },
  { value: '救護室',         label: '救護室',         layer: 'equipment', description: '救護所・医務室' },
  { value: '授乳室',         label: '授乳室',         layer: 'equipment', description: '授乳・オムツ替え対応' },
  { value: 'おむつ替え',     label: 'おむつ替え',     layer: 'equipment', description: 'おむつ替えの台・ベビーシート（トイレなど、授乳室以外の場所にあるものも）' },
  { value: '車椅子貸出',     label: '車椅子貸出',     layer: 'equipment', description: '車椅子の貸出窓口' },
  { value: 'ベビーカー貸出', label: 'ベビーカー貸出', layer: 'equipment', description: 'ベビーカーの貸出窓口' },
  { value: '展示',           label: '展示',           layer: 'equipment', description: '動物展示舎・展示室・観賞中心の施設' },
  { value: 'アトラクション', label: 'アトラクション', layer: 'equipment', description: '体験・乗り物・楽しむ場所（観賞中心は「展示」を使う）' },
  { value: '案内所',         label: '案内所',         layer: 'equipment', description: '総合インフォメーション・受付' },
  { value: '駐車場',         label: '駐車場',         layer: 'equipment', description: '駐車スペース' },
  { value: '喫煙所',         label: '喫煙所',         layer: 'equipment', description: '指定喫煙場所' },
  { value: 'ロッカー',       label: 'ロッカー',       layer: 'equipment', description: 'コインロッカー・荷物預け' },
  { value: '自販機',         label: '自販機',         layer: 'equipment', description: '飲料・軽食の自動販売機' },
  { value: '休憩所',         label: '休憩所',         layer: 'equipment', description: '屋根付きベンチ・休憩スペース' },
  { value: '給水',           label: '給水',           layer: 'equipment', description: '水飲み場・給水機' },
  { value: '移動手段',       label: '移動手段',       layer: 'equipment', description: '園内バス停・モノレール乗り場' },
  { value: '宿泊施設',       label: '宿泊施設',       layer: 'equipment', description: 'ホテル・コテージ・宿坊' },
  { value: '駅・乗り場',     label: '駅・乗り場',     layer: 'equipment', description: '鉄道駅・最寄り交通拠点' },

  // ---- 対象者系（audience）10 件 ----
  { value: '子供向け',       label: '子供向け',       layer: 'audience',  description: '未就学児〜小学生が楽しめる' },
  { value: 'ベビー連れ',     label: 'ベビー連れ',     layer: 'audience',  description: '乳児連れに配慮あり（授乳・オムツ・ベビーカー）' },
  { value: 'ファミリー向け', label: 'ファミリー向け', layer: 'audience',  description: '家族で楽しめる' },
  { value: '高齢者向け',     label: '高齢者向け',     layer: 'audience',  description: 'バリアフリー・座席多・休憩しやすい' },
  { value: '車椅子可',       label: '車椅子可',       layer: 'audience',  description: '車椅子で入場・利用可能' },
  { value: 'ペット可',       label: 'ペット可',       layer: 'audience',  description: '犬・猫等のペット同伴可' },
  { value: '団体向け',       label: '団体向け',       layer: 'audience',  description: '大人数・修学旅行・社員旅行向け' },
  { value: 'カップル向け',   label: 'カップル向け',   layer: 'audience',  description: 'デート・記念日向け' },
  { value: '女性専用',       label: '女性専用',       layer: 'audience',  description: '女性のみ利用可' },
  { value: '男性専用',       label: '男性専用',       layer: 'audience',  description: '男性のみ利用可' },

  // ---- 雰囲気系（atmosphere）15 件 ----
  { value: '静か',           label: '静か',           layer: 'atmosphere', description: '落ち着いた・喧騒から離れた' },
  { value: '賑やか',         label: '賑やか',         layer: 'atmosphere', description: '人気・活気がある・混雑' },
  { value: '景観良',         label: '景観良',         layer: 'atmosphere', description: '眺めが良い・展望がきく' },
  { value: '写真映え',       label: '写真映え',       layer: 'atmosphere', description: 'フォトスポット・SNS 映え' },
  { value: '屋内',           label: '屋内',           layer: 'atmosphere', description: '屋根あり・天候に左右されない' },
  { value: '屋外',           label: '屋外',           layer: 'atmosphere', description: '屋根なし・自然の中' },
  { value: '涼しい',         label: '涼しい',         layer: 'atmosphere', description: '夏でも快適・日陰' },
  { value: '暖かい',         label: '暖かい',         layer: 'atmosphere', description: '冬でも快適・暖房あり' },
  { value: '歴史的',         label: '歴史的',         layer: 'atmosphere', description: '文化財・由緒ある・伝統' },
  { value: '季節限定',       label: '季節限定',       layer: 'atmosphere', description: '期間限定・季節ものの催事' },
  { value: '季節の花',       label: '季節の花',       layer: 'atmosphere', description: '桜・紅葉・花壇など季節の植物' },
  { value: '体験型',         label: '体験型',         layer: 'atmosphere', description: '参加できる・触れる・作れる' },
  { value: '学べる',         label: '学べる',         layer: 'atmosphere', description: '教育的・学習要素あり' },
  { value: 'ふれあい',       label: 'ふれあい',       layer: 'atmosphere', description: '動物・人・物に直接触れられる' },
  { value: '絶景',           label: '絶景',           layer: 'atmosphere', description: '特に圧倒的な眺望' },

  // ---- ドメイン系（domain）— 神社・寺院 9 件 ----
  { value: '御朱印',         label: '御朱印',         layer: 'domain', domain: 'shrine', description: '御朱印授与所・受付' },
  { value: '祈願',           label: '祈願',           layer: 'domain', domain: 'shrine', description: '祈祷・お祓いの受付' },
  { value: '結婚式',         label: '結婚式',         layer: 'domain', domain: 'shrine', description: '神前式の挙式・参集殿' },
  { value: '武道',           label: '武道',           layer: 'domain', domain: 'shrine', description: '弓道場・道場・武道館' },
  { value: '境内見どころ',   label: '境内見どころ',   layer: 'domain', domain: 'shrine', description: '観光的に推奨される境内のスポット' },
  { value: '御守・授与品',   label: '御守・授与品',   layer: 'domain', domain: 'shrine', description: 'お守り・絵馬・おみくじの授与所' },
  { value: '御神木',         label: '御神木',         layer: 'domain', domain: 'shrine', description: '御神木・神聖な樹木' },
  { value: '庭園',           label: '庭園',           layer: 'domain', domain: 'shrine', description: '庭園・池・苑内の歩道' },
  { value: '茶室',           label: '茶室',           layer: 'domain', domain: 'shrine', description: '茶室・休憩処' },

  // ---- ドメイン系（domain）— 動物園 7 件 ----
  { value: '大型動物',       label: '大型動物',       layer: 'domain', domain: 'zoo', description: 'キリン・ゾウ・バイソンなど大きな動物' },
  { value: '肉食動物',       label: '肉食動物',       layer: 'domain', domain: 'zoo', description: 'トラ・オオカミ・ヤマネコなど猛獣系' },
  { value: '小動物',         label: '小動物',         layer: 'domain', domain: 'zoo', description: 'サル・タヌキ・小型哺乳類' },
  { value: '鳥',             label: '鳥',             layer: 'domain', domain: 'zoo', description: '鳥類全般（ワシ・コウノトリ・水鳥含む）' },
  { value: '爬虫類・両生類', label: '爬虫類・両生類', layer: 'domain', domain: 'zoo', description: '蛇・トカゲ・カエル等' },
  { value: '水生生物',       label: '水生生物',       layer: 'domain', domain: 'zoo', description: '水族系・水鳥・池の生き物' },
  { value: 'ふれあい体験',   label: 'ふれあい体験',   layer: 'domain', domain: 'zoo', description: '動物に直接触れられる・餌やり体験' },

  // ---- ドメイン系（domain）— テーマパーク・遊園地 7 件 ----
  { value: '絶叫系',                 label: '絶叫系',                 layer: 'domain', domain: 'theme-park', description: 'ジェットコースター・絶叫マシン' },
  { value: '子供向けアトラクション', label: '子供向けアトラクション', layer: 'domain', domain: 'theme-park', description: 'メリーゴーランド・キッズコースター等' },
  { value: '体験型アトラクション',   label: '体験型アトラクション',   layer: 'domain', domain: 'theme-park', description: '迷路・アスレチック・参加型' },
  { value: 'ホラー系',               label: 'ホラー系',               layer: 'domain', domain: 'theme-park', description: 'お化け屋敷・ホラーアトラクション' },
  { value: 'ショー・パレード',       label: 'ショー・パレード',       layer: 'domain', domain: 'theme-park', description: 'キャラクターショー・ナイトパレード' },
  { value: 'ドッグラン',             label: 'ドッグラン',             layer: 'domain', domain: 'theme-park', description: '犬を放せるエリア' },
  { value: 'フォトスポット',         label: 'フォトスポット',         layer: 'domain', domain: 'theme-park', description: '撮影用に整備された景観・装飾' },
];

/**
 * Firestore から読み出した KnowledgeDoc を正規化。
 * areaId が未設定または空の文書は GLOBAL_AREA_ID に補完する。
 */
export function normalizeKnowledgeDoc(data: unknown): KnowledgeDoc {
  const raw = data as Partial<KnowledgeDoc>;
  return {
    id: raw.id ?? '',
    title: raw.title ?? '',
    gcsPath: raw.gcsPath ?? '',
    areaId: raw.areaId && raw.areaId.length > 0 ? raw.areaId : GLOBAL_AREA_ID,
    syncStatus: raw.syncStatus ?? 'pending',
    ...(raw.syncedAt !== undefined ? { syncedAt: raw.syncedAt } : {}),
    ...(raw.syncError !== undefined ? { syncError: raw.syncError } : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

/**
 * ラベルの入力を正規化する。trim → 空除外 → 登場順を維持した重複除去。
 * 配列でない値は空配列にし、文字列以外の要素は捨てる。
 * 読み取り（normalizeSpot）と書き込み（スポットの API）で同じ規則を使い、保存値と読み取り値の意味を揃える。
 */
export function normalizeLabelInputs(list: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Firestore から読み出した spot ドキュメントを正規化。
 * 分類は `labels` だけを読む。
 */
export function normalizeSpot(data: unknown): Spot {
  const raw = data as Partial<Spot>;
  const labels = normalizeLabelInputs(raw.labels);
  // url / imagePath は任意。空文字や不正値は undefined に揃え、Firestore 上に
  // 空文字を残さない（normalizeArea の fallback 系と同じ方針）。
  const url = normalizeSpotUrl(raw.url);
  const imagePath =
    typeof raw.imagePath === 'string' && raw.imagePath.trim().length > 0
      ? raw.imagePath.trim()
      : undefined;
  // 明示上書き（'show'/'hide'）のみ永続化。'inherit'/未設定は undefined に揃える。
  const labelVisibility =
    raw.labelVisibility === 'show' || raw.labelVisibility === 'hide'
      ? raw.labelVisibility
      : undefined;
  return {
    id: raw.id ?? '',
    areaId: raw.areaId ?? '',
    name: raw.name ?? '',
    labels,
    description: raw.description ?? '',
    position: raw.position ?? { x: 0, y: 0 },
    ...(url ? { url } : {}),
    ...(imagePath ? { imagePath } : {}),
    ...(labelVisibility ? { labelVisibility } : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

/**
 * ピンの施設名ラベルを表示するかの最終解決。
 * スポット個別設定（'show'/'hide'）が最優先、未設定ならエリア既定に従う。
 * 既定（area 未指定 / spotLabelDefault が 'hide' 以外）は表示＝現状挙動を維持。
 * 来館者画面・管理画面の双方から共用する（描画専用、AI 入力には無関係）。
 */
export function isSpotLabelShown(
  spot: Pick<Spot, 'labelVisibility'>,
  area: Pick<Area, 'spotLabelDefault'> | null | undefined
): boolean {
  if (spot.labelVisibility === 'show') return true;
  if (spot.labelVisibility === 'hide') return false;
  return area?.spotLabelDefault !== 'hide';
}
