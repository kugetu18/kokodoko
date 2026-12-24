/**
 * 定番のラベルの一覧（コードに書いた分と、管理画面で足した分）の決まり。
 *
 * 同じ語とみなす決まり・合わせ方・保存した一覧の読み方・足すときと直すときの検査を、ここ 1 か所にだけ書く。
 * ここの関数はすべて同期の純粋な関数（ログを出さない・時刻や番号を作らない・渡された値を書き換えない）。
 * 保存先のトランザクションは競合のたびに処理を呼び直すため、純粋でないと結果がずれる。
 *
 * 画面（ブラウザ）からも読まれるため、next/server や保存先の部品などサーバー専用のものを import しない。
 */
import { MAX_ADDED_LABELS, MAX_LABEL_CHARS, MAX_LABEL_DESCRIPTION_CHARS } from '@/lib/adminLimits';
import {
  SPOT_CATEGORIES,
  type SpotLabelDefinition,
  type SpotLabelDomain,
  type SpotLabelLayer,
} from '@/lib/types';

// ---- タブと施設タイプ ----

/** タブの並び順と表示名。定番の一覧もこの順に並べる。 */
export const LABEL_LAYERS: ReadonlyArray<{ key: SpotLabelLayer; label: string }> = [
  { key: 'equipment', label: '設備' },
  { key: 'audience', label: '対象者' },
  { key: 'atmosphere', label: '雰囲気' },
  { key: 'domain', label: '施設タイプ別' },
];

/** 施設タイプの並び順と表示名（選択肢を並べるとき用）。 */
export const LABEL_DOMAINS: ReadonlyArray<{ key: SpotLabelDomain; label: string }> = [
  { key: 'shrine', label: '神社・寺院' },
  { key: 'zoo', label: '動物園' },
  { key: 'theme-park', label: 'テーマパーク・遊園地' },
];

/** 施設タイプ → 表示名（1 つの値の名前を引くとき用）。 */
export const LABEL_DOMAIN_NAMES = Object.fromEntries(
  LABEL_DOMAINS.map(({ key, label }) => [key, label]),
) as Readonly<Record<SpotLabelDomain, string>>;

/** 決まった 4 つのタブのどれかか。 */
export function isSpotLabelLayer(value: unknown): value is SpotLabelLayer {
  return LABEL_LAYERS.some(({ key }) => key === value);
}

/** 決まった 3 つの施設タイプのどれかか。 */
export function isSpotLabelDomain(value: unknown): value is SpotLabelDomain {
  return LABEL_DOMAINS.some(({ key }) => key === value);
}

// ---- 型 ----

/** 足すラベルの、管理者が入力する部分。無い項目はキーごと持たない（undefined を保存先に渡さないため）。 */
export interface NewLabel {
  /** 入力したままの文字（前後の空白だけを除く）。スポットに保存する文字列にも、表示にも使う。 */
  value: string;
  layer: SpotLabelLayer;
  /** 施設タイプ別（layer が 'domain'）のときだけ持つ。 */
  domain?: SpotLabelDomain;
  description?: string;
}

/** 管理画面で足したラベル 1 個（保存する形）。 */
export interface AddedLabel extends NewLabel {
  id: string;
  createdAt: number;
}

/** 足したラベルを保存する文書（1 つだけ）の正しい形。items は足した順。 */
export interface AddedLabelsDocument {
  items: AddedLabel[];
  updatedAt: number;
}

// ---- 同じ語とみなす決まり ----

/**
 * 比べる用のキー。前後の空白を除き、全角・半角などの幅の違いをそろえ（NFKC）、小文字にする。
 * 「ＡＴＭ」「atm」「ATM」は同じキーになる。比べるためだけに使い、保存と表示には入力したままの文字を使う。
 */
export function labelKey(text: string): string {
  return text.trim().normalize('NFKC').toLowerCase();
}

/** 定番の一覧を、付いている文字のまま引く補助。どの関数も中でキーにそろえるので、呼び出し側でキーを作らなくてよい。 */
export interface LabelIndex {
  /** 定番か（false なら自由ラベル）。 */
  has(label: string): boolean;
  /** 同じ語の定番の定義。無ければ undefined。 */
  find(label: string): SpotLabelDefinition | undefined;
  /** 定番の一覧の中の順番（0 から）。無ければ Infinity（並べ替えると末尾になる）。 */
  orderOf(label: string): number;
}

/**
 * 定番の一覧から、引く補助を作る。
 * 関数を持つため、サーバーの画面からブラウザの部品へは渡せない。部品には一覧（配列）を渡し、部品の中でこれを呼ぶ。
 */
export function createLabelIndex(catalog: readonly SpotLabelDefinition[]): LabelIndex {
  const byKey = new Map<string, { definition: SpotLabelDefinition; order: number }>();
  catalog.forEach((definition, order) => {
    const key = labelKey(definition.value);
    // 同じ語が 2 つあれば、先の 1 個を使う。
    if (!byKey.has(key)) byKey.set(key, { definition, order });
  });
  return {
    has: (label) => byKey.has(labelKey(label)),
    find: (label) => byKey.get(labelKey(label))?.definition,
    orderOf: (label) => byKey.get(labelKey(label))?.order ?? Infinity,
  };
}

// ---- コードの分と足した分を合わせる ----

/** 合わせた結果。どれも素の配列なので、サーバーの画面からブラウザの部品へそのまま渡せる。 */
export interface MergedLabelCatalog {
  /** 定番の一覧（コードの分と added）。スポットの編集や「自由」の判定に使う。 */
  catalog: SpotLabelDefinition[];
  /** 足した分のうち、定番として使っているもの。 */
  added: AddedLabel[];
  /**
   * 足した分のうち、先に足した別の 1 個と同じ語のもの。定番としては使わない。
   * 保存先を手で直したときだけ起こりうる。管理者が消せるように、定番の画面には出す。
   */
  duplicated: AddedLabel[];
  /** コードに入った分（足した後に、コードにも同じ語が入ったもの）。定番としてはコードの方を使い、できるのは消すことだけ。 */
  inCode: AddedLabel[];
}

/** 足したラベルを、定番の一覧の 1 個の形にする。表示名は、保存する文字列と同じにする。 */
function toDefinition({ value, layer, domain, description }: AddedLabel): SpotLabelDefinition {
  return {
    value,
    label: value,
    layer,
    ...(domain !== undefined ? { domain } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

/**
 * コードの分と足した分を合わせる。並びはタブの順で、それぞれのタブの中は「コードの分 → 足した分（足した順）」。
 * 足した分が 0 個なら、コードの分と同じ並びになる。
 */
export function mergeLabelCatalog(
  items: readonly AddedLabel[],
  codeLabels: readonly SpotLabelDefinition[] = SPOT_CATEGORIES,
): MergedLabelCatalog {
  const codeIndex = createLabelIndex(codeLabels);
  const added: AddedLabel[] = [];
  const duplicated: AddedLabel[] = [];
  const inCode: AddedLabel[] = [];

  // 足した分を、コードに入った分・先の 1 個と重なる分・使う分に分ける。
  const usedKeys = new Set<string>();
  for (const item of items) {
    const key = labelKey(item.value);
    if (codeIndex.has(item.value)) {
      inCode.push(item);
    } else if (usedKeys.has(key)) {
      duplicated.push(item);
    } else {
      usedKeys.add(key);
      added.push(item);
    }
  }

  // タブごとに、コードの分の後ろへ足した分を並べる。
  const catalog = LABEL_LAYERS.flatMap(({ key: layer }) => [
    ...codeLabels.filter((definition) => definition.layer === layer),
    ...added.filter((item) => item.layer === layer).map(toDefinition),
  ]);
  return { catalog, added, duplicated, inCode };
}

/** 上限（MAX_ADDED_LABELS）と比べる個数。コードに入った分は数えず、足した分どうしで重なっているものは数える。 */
export function countAddedLabels(
  items: readonly AddedLabel[],
  codeLabels: readonly SpotLabelDefinition[] = SPOT_CATEGORIES,
): number {
  const codeIndex = createLabelIndex(codeLabels);
  return items.filter((item) => !codeIndex.has(item.value)).length;
}

// ---- 保存した一覧の読み方 ----

/**
 * 形が崩れている理由。
 * not_object＝項目がオブジェクトでない。id・value・layer・domain・description・created_at＝その項目が無い・型や値がおかしい
 * （domain は、タブとの組が合わないときも含む）。duplicate_id＝前の項目と id が同じ。
 */
export type LabelItemProblem =
  | 'not_object'
  | 'id'
  | 'value'
  | 'layer'
  | 'domain'
  | 'description'
  | 'created_at'
  | 'duplicate_id';

/** 形の崩れた 1 個。保存先の画面で探して直せるように、配列の中の位置と、読めれば id を持つ。 */
export interface InvalidLabelItem {
  index: number;
  id?: string;
  problem: LabelItemProblem;
}

/** 表示のための読み取りの結果。ok なら、invalidItems の分だけを読み飛ばした残りが items に入る。 */
export type LabelItemsForDisplay =
  | { ok: true; items: AddedLabel[]; invalidItems: InvalidLabelItem[] }
  | { ok: false; reason: 'items_not_array' };

/** 書き込みのための読み取りの結果。ok でなければ、何も書いてはいけない。 */
export type LabelItemsForWrite =
  | { ok: true; items: AddedLabel[] }
  | { ok: false; reason: 'items_not_array' }
  | { ok: false; reason: 'invalid_item'; invalidItems: InvalidLabelItem[] };

/** null と配列を除くオブジェクトか。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 保存されている 1 個を確かめて読む。崩れていれば理由を返す。
 * 文字数の上限は見ない（後で上限を下げたときに、前からある項目が崩れた扱いになり、書き込みが全部止まるため）。
 */
function parseItem(raw: unknown): AddedLabel | LabelItemProblem {
  if (!isRecord(raw)) return 'not_object';
  const { id, value, layer, domain, description, createdAt } = raw;
  if (typeof id !== 'string' || id === '') return 'id';
  if (typeof value !== 'string' || value.trim() === '') return 'value';
  if (!isSpotLabelLayer(layer)) return 'layer';
  // 施設タイプは、施設タイプ別のときは必須で、ほかのタブでは持たない。
  if (domain !== undefined && !isSpotLabelDomain(domain)) return 'domain';
  if ((layer === 'domain') !== (domain !== undefined)) return 'domain';
  // 説明は無くてもよい。文字列でないものは、画面に出せず、読み飛ばして書き戻すと消えるので、崩れたとみなす。
  if (description !== undefined && typeof description !== 'string') return 'description';
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return 'created_at';
  return {
    id,
    value,
    layer,
    ...(domain !== undefined ? { domain } : {}),
    ...(description !== undefined ? { description } : {}),
    createdAt,
  };
}

/**
 * 表示のために読む。raw は保存先から読んだ生の文書で、文書が無ければ null（足した分は 0 個）。
 * 崩れた項目は読み飛ばして invalidItems に入れる（ログは呼び出し側が出す）。id が重なるときは、先の 1 個を残す。
 * items が配列でないときは ok: false。0 個とは違うので、呼び出し側は読み取りの失敗として扱う。
 */
export function parseLabelItemsForDisplay(raw: unknown): LabelItemsForDisplay {
  if (raw === null || raw === undefined) return { ok: true, items: [], invalidItems: [] };
  if (!isRecord(raw) || !Array.isArray(raw.items)) return { ok: false, reason: 'items_not_array' };

  const items: AddedLabel[] = [];
  const invalidItems: InvalidLabelItem[] = [];
  const seenIds = new Set<string>();
  raw.items.forEach((rawItem: unknown, index) => {
    const parsed = parseItem(rawItem);
    const problem = typeof parsed === 'string' ? parsed : 'duplicate_id';
    if (typeof parsed !== 'string' && !seenIds.has(parsed.id)) {
      seenIds.add(parsed.id);
      items.push(parsed);
      return;
    }
    const id = isRecord(rawItem) && typeof rawItem.id === 'string' ? rawItem.id : undefined;
    invalidItems.push({ index, ...(id !== undefined ? { id } : {}), problem });
  });
  return { ok: true, items, invalidItems };
}

/**
 * 書き込みのために読む。raw の意味は表示のための読み取りと同じ。
 * 1 個でも崩れていれば失敗を返す。読み飛ばした残りを書き戻すと、崩れた項目が黙って消えてしまうため。
 */
export function parseLabelItemsForWrite(raw: unknown): LabelItemsForWrite {
  const parsed = parseLabelItemsForDisplay(raw);
  if (!parsed.ok) return parsed;
  if (parsed.invalidItems.length > 0) {
    return { ok: false, reason: 'invalid_item', invalidItems: parsed.invalidItems };
  }
  return { ok: true, items: parsed.items };
}

// ---- 足す・直す・消すの検査 ----

/**
 * 断った理由。not_found だけが「その項目が無い」（404 にあたる）で、ほかはどれも入力の誤り（400 にあたる）。
 * invalid_input＝値や組み合わせの誤り、duplicate＝もうある語、limit＝個数の上限、in_code＝コードに入った分なので直せない。
 */
export type LabelRejectReason = 'invalid_input' | 'duplicate' | 'limit' | 'in_code' | 'not_found';

/** 断ったときの結果。error は管理者にそのまま見せてよい文言。 */
export interface LabelRejection {
  ok: false;
  reason: LabelRejectReason;
  error: string;
}

/** 入力の検査の結果。 */
export type LabelChecked<T> = { ok: true; value: T } | LabelRejection;

/** 一覧を変えた結果。items が次に保存する一覧の全体、label が足した・直した・消した 1 個。 */
export type LabelItemsChange = { ok: true; items: AddedLabel[]; label: AddedLabel } | LabelRejection;

/**
 * 直す内容。キーが無い項目は今のまま。
 * domain の null は「施設タイプを外す」、description の null は「説明を消す」。
 */
export interface LabelPatch {
  layer?: SpotLabelLayer;
  domain?: SpotLabelDomain | null;
  description?: string | null;
}

/** 改行・タブを含む制御文字と、行・段落の区切りの文字。名前には使えない。 */
const CONTROL_CHARS_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;

const INVALID_LAYER_MESSAGE = 'タブは、設備・対象者・雰囲気・施設タイプ別のどれかを選んでください';
const INVALID_DOMAIN_MESSAGE = '施設タイプは、神社・寺院、動物園、テーマパーク・遊園地のどれかを選んでください';

const reject = (reason: LabelRejectReason, error: string): LabelRejection => ({ ok: false, reason, error });

/** タブと施設タイプの組を確かめる。合っていれば null。 */
function checkLayerDomainPair(layer: SpotLabelLayer, domain: SpotLabelDomain | null | undefined): LabelRejection | null {
  const hasDomain = domain !== undefined && domain !== null;
  if (layer === 'domain' && !hasDomain) {
    return reject('invalid_input', '「施設タイプ別」のラベルには、施設タイプを選んでください');
  }
  if (layer !== 'domain' && hasDomain) {
    return reject('invalid_input', '施設タイプは、「施設タイプ別」のラベルにだけ付けられます');
  }
  return null;
}

/** 説明の長さを確かめる。上限以内なら null。 */
function checkDescriptionLength(description: string | null | undefined): LabelRejection | null {
  if (description === undefined || description === null) return null;
  if (description.length <= MAX_LABEL_DESCRIPTION_CHARS) return null;
  return reject('invalid_input', `説明は ${MAX_LABEL_DESCRIPTION_CHARS} 文字以内にしてください`);
}

/** 本文の施設タイプを読む。無ければ undefined、null はそのまま返す。 */
function readDomain(value: unknown): LabelChecked<SpotLabelDomain | null | undefined> {
  if (value === undefined || value === null || isSpotLabelDomain(value)) return { ok: true, value };
  return reject('invalid_input', INVALID_DOMAIN_MESSAGE);
}

/** 本文の説明を読む。無ければ undefined。null と、空白を除いて空になる文字列は、どちらも null（説明なし）。 */
function readDescription(value: unknown): LabelChecked<string | null | undefined> {
  if (value === undefined || value === null) return { ok: true, value };
  if (typeof value !== 'string') return reject('invalid_input', '説明は文字列で指定してください');
  const trimmed = value.trim();
  return checkDescriptionLength(trimmed) ?? { ok: true, value: trimmed === '' ? null : trimmed };
}

/**
 * 足すときの本文を確かめる。今ある一覧を見なくて済む検査だけを行う（重複と個数の上限は addLabel が見る）。
 * domain と description の null は、指定が無いのと同じに扱う。知らない項目は無視する。
 */
export function checkNewLabel(body: Record<string, unknown>): LabelChecked<NewLabel> {
  // 名前。長さは、スポットのラベルの検査と同じく、前後の空白を除いた文字の length で数える。
  if (body.value !== undefined && typeof body.value !== 'string') {
    return reject('invalid_input', '名前は文字列で指定してください');
  }
  const value = body.value?.trim() ?? '';
  if (value === '') return reject('invalid_input', '名前を入力してください');
  if (value.length > MAX_LABEL_CHARS) {
    return reject('invalid_input', `名前は ${MAX_LABEL_CHARS} 文字以内にしてください`);
  }
  if (CONTROL_CHARS_RE.test(value)) return reject('invalid_input', '名前に改行や制御文字は使えません');

  // タブと施設タイプ。
  const { layer } = body;
  if (!isSpotLabelLayer(layer)) return reject('invalid_input', INVALID_LAYER_MESSAGE);
  const domain = readDomain(body.domain);
  if (!domain.ok) return domain;
  const pairError = checkLayerDomainPair(layer, domain.value);
  if (pairError) return pairError;

  const description = readDescription(body.description);
  if (!description.ok) return description;

  return {
    ok: true,
    value: {
      value,
      layer,
      ...(domain.value ? { domain: domain.value } : {}),
      ...(description.value ? { description: description.value } : {}),
    },
  };
}

/**
 * 確かめ済みのラベルを、今の一覧の末尾に足す。同じ語がもうあるとき・個数の上限に達しているときは断る。
 * id と createdAt は、呼び出し側がトランザクションの前に 1 回だけ決めて渡す。
 */
export function addLabel(
  items: readonly AddedLabel[],
  label: AddedLabel,
  codeLabels: readonly SpotLabelDefinition[] = SPOT_CATEGORIES,
): LabelItemsChange {
  // 重複。書き方だけが違うこともあるので、すでにある方の文字を示す。
  const key = labelKey(label.value);
  const existing = [...codeLabels, ...items].find((other) => labelKey(other.value) === key);
  if (existing) return reject('duplicate', `「${existing.value}」は、すでに定番にあります`);

  if (countAddedLabels(items, codeLabels) >= MAX_ADDED_LABELS) {
    return reject('limit', `足せる定番のラベルは ${MAX_ADDED_LABELS} 個までです`);
  }
  return { ok: true, items: [...items, label], label };
}

/**
 * 直すときの本文を確かめる。今の値を見なくて済む検査だけを行う（タブと施設タイプの組は updateLabel が見る）。
 * 項目があるかより先に型の誤りを返せるように、一覧を読む前に呼ぶ。
 */
export function checkLabelPatch(body: Record<string, unknown>): LabelChecked<LabelPatch> {
  // 黙って無視すると名前が変わったと思わせるので、変えられないと伝える。
  if (body.value !== undefined) {
    return reject('invalid_input', '名前は変えられません。変えたいときは、消してから足し直してください');
  }
  if (body.layer !== undefined && !isSpotLabelLayer(body.layer)) return reject('invalid_input', INVALID_LAYER_MESSAGE);
  const domain = readDomain(body.domain);
  if (!domain.ok) return domain;
  const description = readDescription(body.description);
  if (!description.ok) return description;

  const patch: LabelPatch = {
    ...(body.layer !== undefined ? { layer: body.layer } : {}),
    ...(domain.value !== undefined ? { domain: domain.value } : {}),
    ...(description.value !== undefined ? { description: description.value } : {}),
  };
  // 知らない項目だけの本文も、ここで断る。
  if (Object.keys(patch).length === 0) return reject('invalid_input', '更新項目がありません');
  return { ok: true, value: patch };
}

/** その id の項目が無いときの結果。 */
const labelNotFound = () => reject('not_found', 'そのラベルは見つかりません。すでに消された可能性があります');

/**
 * 確かめ済みの内容で、今の一覧の 1 個を直す。今の値と合わせた完成形を確かめ、通ったときだけ次の一覧を返す。
 * 施設タイプ別からほかのタブへ移すと、施設タイプは自動で消える。
 */
export function updateLabel(
  items: readonly AddedLabel[],
  labelId: string,
  patch: LabelPatch,
  codeLabels: readonly SpotLabelDefinition[] = SPOT_CATEGORIES,
): LabelItemsChange {
  const current = items.find((item) => item.id === labelId);
  if (!current) return labelNotFound();
  if (createLabelIndex(codeLabels).has(current.value)) {
    return reject('in_code', `「${current.value}」はコードの定番に入ったため、直せません。消すことだけできます`);
  }

  // 完成形を作る。ほかのタブへ移すときは、要求に施設タイプの指定が無ければ、今の施設タイプを引き継がない。
  const layer = patch.layer ?? current.layer;
  const inheritedDomain = layer === 'domain' ? current.domain : undefined;
  const domain = patch.domain === undefined ? inheritedDomain : patch.domain;
  const description = patch.description === undefined ? current.description : patch.description;

  // 名前は変わらないので見ない（見ると、上限を下げた後に、長い名前の項目のタブや説明を直せなくなる）。
  const error = checkLayerDomainPair(layer, domain) ?? checkDescriptionLength(description);
  if (error) return error;

  const label: AddedLabel = {
    id: current.id,
    value: current.value,
    layer,
    ...(domain ? { domain } : {}),
    ...(description ? { description } : {}),
    createdAt: current.createdAt,
  };
  return { ok: true, items: items.map((item) => (item === current ? label : item)), label };
}

/** 今の一覧から 1 個を消す。コードに入った分も消せる。 */
export function removeLabel(items: readonly AddedLabel[], labelId: string): LabelItemsChange {
  const label = items.find((item) => item.id === labelId);
  if (!label) return labelNotFound();
  return { ok: true, items: items.filter((item) => item !== label), label };
}
