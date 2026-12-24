import { describe, expect, it } from 'vitest';
import { MAX_ADDED_LABELS, MAX_LABEL_CHARS, MAX_LABEL_DESCRIPTION_CHARS } from '@/lib/adminLimits';
import {
  LABEL_DOMAIN_NAMES,
  LABEL_DOMAINS,
  LABEL_LAYERS,
  addLabel,
  checkLabelPatch,
  checkNewLabel,
  countAddedLabels,
  createLabelIndex,
  isSpotLabelDomain,
  isSpotLabelLayer,
  labelKey,
  mergeLabelCatalog,
  parseLabelItemsForDisplay,
  parseLabelItemsForWrite,
  removeLabel,
  updateLabel,
  type AddedLabel,
} from '@/lib/labelCatalog';
import { SPOT_CATEGORIES, type SpotLabelDefinition } from '@/lib/types';

/** 足したラベル 1 個を作る。既定は設備のタブ。 */
function makeLabel(id: string, value: string, extra: Partial<AddedLabel> = {}): AddedLabel {
  return { id, value, layer: 'equipment', createdAt: 1, ...extra };
}

/** 互いに違う語を count 個作る。 */
function makeLabels(count: number): AddedLabel[] {
  return Array.from({ length: count }, (_, i) => makeLabel(`label_${i}`, `足した語${i}`));
}

/** 直す内容を本文の検査から通して当てる（API が呼ぶ順番と同じ）。 */
function patchLabel(items: readonly AddedLabel[], labelId: string, body: Record<string, unknown>) {
  const checked = checkLabelPatch(body);
  return checked.ok ? updateLabel(items, labelId, checked.value) : checked;
}

/** 入力の誤りとして断られたときの結果。文言は、違いを確かめたい所だけ指定する。 */
const invalidInput = (error: unknown = expect.any(String)) => ({ ok: false, reason: 'invalid_input', error });

// コードの一覧の代わりに使う、小さな一覧。
const CODE_LABELS: SpotLabelDefinition[] = [
  { value: 'ATM', label: 'ATM', layer: 'equipment', description: 'コードの説明' },
  { value: '静か', label: '静か', layer: 'atmosphere' },
  { value: '鳥', label: '鳥', layer: 'domain', domain: 'zoo' },
];

describe('タブと施設タイプの定義', () => {
  it('コードの一覧で使っているタブと施設タイプを、すべて含む', () => {
    const layers = SPOT_CATEGORIES.map((c) => c.layer);
    const domains = SPOT_CATEGORIES.flatMap((c) => c.domain ?? []);
    expect(layers.every(isSpotLabelLayer)).toBe(true);
    expect(domains.every(isSpotLabelDomain)).toBe(true);
    expect(LABEL_LAYERS.map((l) => l.label)).toEqual(['設備', '対象者', '雰囲気', '施設タイプ別']);
  });

  it('施設タイプの名前を、値から引ける', () => {
    expect(LABEL_DOMAIN_NAMES).toEqual({
      shrine: '神社・寺院',
      zoo: '動物園',
      'theme-park': 'テーマパーク・遊園地',
    });
    expect(LABEL_DOMAINS.map((d) => d.key)).toEqual(['shrine', 'zoo', 'theme-park']);
  });

  it.each([['toString'], ['設備'], [''], [null], [undefined], [1]])('決まった値でない %j は通さない', (value) => {
    expect(isSpotLabelLayer(value)).toBe(false);
    expect(isSpotLabelDomain(value)).toBe(false);
  });
});

describe('labelKey', () => {
  it.each([
    ['全角と半角', 'ＡＴＭ', 'ATM'],
    ['大文字と小文字', 'atm', 'ATM'],
    ['全角の小文字', 'ａｔｍ', 'ATM'],
    ['前後の空白（全角を含む）', '　 ATM \n', 'ATM'],
    ['半角カナと全角カナ', 'ﾄｲﾚ', 'トイレ'],
    ['半角カナの濁点', 'ﾍﾞﾋﾞｰ', 'ベビー'],
  ])('%s だけが違う語は、同じキーになる', (_name, a, b) => {
    expect(labelKey(a)).toBe(labelKey(b));
  });

  it.each([
    ['ひらがなとカタカナ', 'といれ', 'トイレ'],
    ['言い換え', 'お手洗い', 'トイレ'],
    ['間の空白', 'V R', 'VR'],
    ['一部だけ同じ語', '多目的トイレ', 'トイレ'],
  ])('%s は、別のキーのまま', (_name, a, b) => {
    expect(labelKey(a)).not.toBe(labelKey(b));
  });

  it('コードの一覧のキーは、どれも重ならない', () => {
    expect(new Set(SPOT_CATEGORIES.map((c) => labelKey(c.value))).size).toBe(SPOT_CATEGORIES.length);
  });
});

describe('createLabelIndex', () => {
  const index = createLabelIndex(CODE_LABELS);

  it('書き方だけが違う語でも、定番として定義と順番を引ける', () => {
    expect(index.has('ＡＴＭ')).toBe(true);
    expect(index.find(' atm ')).toBe(CODE_LABELS[0]);
    expect(index.orderOf('ａｔｍ')).toBe(0);
    expect(index.orderOf('鳥')).toBe(2);
  });

  it('定番に無い語は、無いものとして返し、順番は末尾になる', () => {
    expect(index.has('夜の写真映え')).toBe(false);
    expect(index.find('夜の写真映え')).toBeUndefined();
    expect(index.orderOf('夜の写真映え')).toBe(Infinity);
  });

  it('同じ語が 2 つある一覧では、先の 1 個を使う', () => {
    const doubled = createLabelIndex([...CODE_LABELS, { value: 'atm', label: 'atm', layer: 'audience' }]);
    expect(doubled.find('atm')).toBe(CODE_LABELS[0]);
    expect(doubled.orderOf('atm')).toBe(0);
  });

  it('コードの一覧の順番は、配列の順番と同じ', () => {
    const codeIndex = createLabelIndex(SPOT_CATEGORIES);
    expect(SPOT_CATEGORIES.map((c) => codeIndex.orderOf(c.value))).toEqual(SPOT_CATEGORIES.map((_, i) => i));
  });
});

describe('mergeLabelCatalog', () => {
  it('足した分が 0 個のとき、コードの一覧と中身も並びも同じ', () => {
    expect(mergeLabelCatalog([])).toStrictEqual({
      catalog: [...SPOT_CATEGORIES],
      added: [],
      duplicated: [],
      inCode: [],
    });
  });

  it('タブの順に並べ、それぞれのタブの中はコードの分の後ろに足した順で置く', () => {
    const items = [
      makeLabel('a', '竜', { layer: 'domain', domain: 'shrine' }),
      makeLabel('b', '充電', { createdAt: 9 }),
      makeLabel('c', '一人向け', { layer: 'audience' }),
      makeLabel('d', 'Wi-Fi', { createdAt: 3 }),
      makeLabel('e', '夜景', { layer: 'atmosphere' }),
    ];
    const { catalog, added } = mergeLabelCatalog(items, CODE_LABELS);
    expect(catalog.map((c) => c.value)).toEqual([
      'ATM', '充電', 'Wi-Fi', // 設備
      '一人向け', // 対象者
      '静か', '夜景', // 雰囲気
      '鳥', '竜', // 施設タイプ別
    ]);
    expect(added).toEqual(items);
  });

  it('足した分の表示名は保存する文字列と同じで、無い項目はキーごと持たない', () => {
    const { catalog } = mergeLabelCatalog(
      [
        makeLabel('a', 'ＶＲ'),
        makeLabel('b', '竜', { layer: 'domain', domain: 'shrine', description: '竜の彫り物' }),
      ],
      [],
    );
    expect(catalog).toStrictEqual([
      { value: 'ＶＲ', label: 'ＶＲ', layer: 'equipment' },
      { value: '竜', label: '竜', layer: 'domain', domain: 'shrine', description: '竜の彫り物' },
    ]);
  });

  it('コードと同じ語は、書き方だけが違っても「コードに入った分」に分け、コードの方を使う', () => {
    const same = makeLabel('a', 'ATM', { layer: 'audience', description: '古い説明' });
    const variant = makeLabel('b', 'ａｔｍ');
    const other = makeLabel('c', '充電');
    const merged = mergeLabelCatalog([same, variant, other], CODE_LABELS);
    expect(merged.inCode).toEqual([same, variant]);
    expect(merged.added).toEqual([other]);
    expect(merged.duplicated).toEqual([]);
    expect(merged.catalog.filter((c) => labelKey(c.value) === 'atm')).toEqual([CODE_LABELS[0]]);
  });

  it('コードからその語を外すと、足したときの内容で定番に戻る', () => {
    const item = makeLabel('a', 'ＡＴＭ', { layer: 'audience', description: '古い説明' });
    expect(mergeLabelCatalog([item], CODE_LABELS).added).toEqual([]);
    const merged = mergeLabelCatalog([item], CODE_LABELS.slice(1));
    expect(merged.inCode).toEqual([]);
    expect(merged.catalog[0]).toStrictEqual({
      value: 'ＡＴＭ',
      label: 'ＡＴＭ',
      layer: 'audience',
      description: '古い説明',
    });
  });

  it('足した分どうしが同じ語なら先の 1 個を使い、後の分は別に返す', () => {
    const first = makeLabel('a', 'ＶＲ', { createdAt: 5 });
    const second = makeLabel('b', 'vr', { layer: 'audience', createdAt: 2 });
    const merged = mergeLabelCatalog([first, second], CODE_LABELS);
    expect(merged.added).toEqual([first]);
    expect(merged.duplicated).toEqual([second]);
    expect(merged.catalog.map((c) => c.value)).toEqual(['ATM', 'ＶＲ', '静か', '鳥']);
  });
});

describe('countAddedLabels', () => {
  it('コードに入った分は数えず、足した分どうしで重なる分は数える', () => {
    const items = [makeLabel('a', 'ＡＴＭ'), makeLabel('b', 'VR'), makeLabel('c', 'vr')];
    expect(countAddedLabels(items, CODE_LABELS)).toBe(2);
    expect(countAddedLabels([makeLabel('a', 'トイレ')])).toBe(0);
  });
});

describe('保存した一覧の読み方', () => {
  const good = makeLabel('good', '充電', { description: '充電できる席' });
  const goodDomain = makeLabel('good2', '竜', { layer: 'domain', domain: 'shrine' });

  it.each([[null], [undefined]])('文書が無い（%j）とき、どちらの読み方でも 0 個', (raw) => {
    expect(parseLabelItemsForDisplay(raw)).toEqual({ ok: true, items: [], invalidItems: [] });
    expect(parseLabelItemsForWrite(raw)).toEqual({ ok: true, items: [] });
  });

  it('正しい一覧は、どちらの読み方でもそのまま読める', () => {
    const raw = { items: [good, goodDomain], updatedAt: 1 };
    expect(parseLabelItemsForDisplay(raw)).toStrictEqual({ ok: true, items: [good, goodDomain], invalidItems: [] });
    expect(parseLabelItemsForWrite(raw)).toStrictEqual({ ok: true, items: [good, goodDomain] });
  });

  it.each([[{}], [{ items: null }], [{ items: { 0: good } }], [{ items: 'x' }], [[good]], ['x']])(
    'items が配列でない（%j）とき、0 個ではなく失敗にする',
    (raw) => {
      expect(parseLabelItemsForDisplay(raw)).toEqual({ ok: false, reason: 'items_not_array' });
      expect(parseLabelItemsForWrite(raw)).toEqual({ ok: false, reason: 'items_not_array' });
    },
  );

  // 1 個だけが崩れた一覧。理由と、読めた id を確かめる。
  const { id: _id, ...withoutId } = good;
  const { value: _value, ...withoutValue } = good;
  const { layer: _layer, ...withoutLayer } = good;
  const { createdAt: _createdAt, ...withoutCreatedAt } = good;
  it.each([
    ['オブジェクトでない', 'x', { problem: 'not_object' }],
    ['null', null, { problem: 'not_object' }],
    ['配列', [good], { problem: 'not_object' }],
    ['id が無い', withoutId, { problem: 'id' }],
    ['id の型が違う', { ...good, id: 1 }, { problem: 'id' }],
    ['id が空', { ...good, id: '' }, { id: '', problem: 'id' }],
    ['value が無い', withoutValue, { id: 'good', problem: 'value' }],
    ['value の型が違う', { ...good, value: 1 }, { id: 'good', problem: 'value' }],
    ['value が空白だけ', { ...good, value: '　' }, { id: 'good', problem: 'value' }],
    ['layer が無い', withoutLayer, { id: 'good', problem: 'layer' }],
    ['layer が決まった値でない', { ...good, layer: '設備' }, { id: 'good', problem: 'layer' }],
    ['domain が決まった値でない', { ...goodDomain, domain: 'aquarium' }, { id: 'good2', problem: 'domain' }],
    ['施設タイプ別なのに domain が無い', { ...good, layer: 'domain' }, { id: 'good', problem: 'domain' }],
    ['ほかのタブなのに domain がある', { ...good, domain: 'zoo' }, { id: 'good', problem: 'domain' }],
    ['description の型が違う', { ...good, description: 1 }, { id: 'good', problem: 'description' }],
    ['createdAt が無い', withoutCreatedAt, { id: 'good', problem: 'created_at' }],
    ['createdAt の型が違う', { ...good, createdAt: '1' }, { id: 'good', problem: 'created_at' }],
    ['createdAt が数でない', { ...good, createdAt: NaN }, { id: 'good', problem: 'created_at' }],
  ])('%s とき、表示では読み飛ばし、書き込みでは失敗にする', (_name, broken, expected) => {
    const before = makeLabel('before', '前');
    const after = makeLabel('after', '後');
    const raw = { items: [before, broken, after] };
    const invalidItems = [{ index: 1, ...expected }];
    expect(parseLabelItemsForDisplay(raw)).toStrictEqual({ ok: true, items: [before, after], invalidItems });
    expect(parseLabelItemsForWrite(raw)).toStrictEqual({ ok: false, reason: 'invalid_item', invalidItems });
  });

  it('id が重なるとき、表示では先の 1 個を残し、書き込みでは失敗にする', () => {
    const later = makeLabel('good', '別の語');
    const invalidItems = [{ index: 1, id: 'good', problem: 'duplicate_id' }];
    expect(parseLabelItemsForDisplay({ items: [good, later] })).toEqual({ ok: true, items: [good], invalidItems });
    expect(parseLabelItemsForWrite({ items: [good, later] })).toEqual({
      ok: false,
      reason: 'invalid_item',
      invalidItems,
    });
  });

  it('文字数の上限を超える項目と、同じ語が重なる項目は、崩れた扱いにしない', () => {
    const items = [
      makeLabel('a', 'あ'.repeat(MAX_LABEL_CHARS + 1), { description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS + 1) }),
      makeLabel('b', 'ＶＲ'),
      makeLabel('c', 'vr'),
    ];
    expect(parseLabelItemsForWrite({ items })).toEqual({ ok: true, items });
  });
});

describe('checkNewLabel', () => {
  it('名前と説明の前後の空白だけを除き、文字は入力したまま返す', () => {
    expect(checkNewLabel({ value: ' ＶＲ ', layer: 'equipment', description: ' ゴーグル ' })).toStrictEqual({
      ok: true,
      value: { value: 'ＶＲ', layer: 'equipment', description: 'ゴーグル' },
    });
  });

  it('施設タイプ別は、施設タイプも返す', () => {
    expect(checkNewLabel({ value: '竜', layer: 'domain', domain: 'shrine' })).toStrictEqual({
      ok: true,
      value: { value: '竜', layer: 'domain', domain: 'shrine' },
    });
  });

  it.each([[undefined], [null], [''], ['  ']])('説明が %j のとき、説明の無いラベルにする', (description) => {
    expect(checkNewLabel({ value: 'VR', layer: 'equipment', domain: null, description, id: 'x' })).toStrictEqual({
      ok: true,
      value: { value: 'VR', layer: 'equipment' },
    });
  });

  it('名前と説明は、上限ちょうどまで通す', () => {
    const body = {
      value: ` ${'あ'.repeat(MAX_LABEL_CHARS)} `,
      layer: 'equipment',
      description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS),
    };
    expect(checkNewLabel(body).ok).toBe(true);
  });

  it.each([
    ['名前が無い', { value: undefined }, '名前を入力してください'],
    ['名前が空白だけ', { value: '　 ' }, '名前を入力してください'],
    ['名前が文字列でない', { value: 1 }, '名前は文字列で指定してください'],
    ['名前が長い', { value: 'あ'.repeat(MAX_LABEL_CHARS + 1) }, '名前は 30 文字以内にしてください'],
    ['名前に改行がある', { value: 'V\nR' }, '名前に改行や制御文字は使えません'],
    ['名前に制御文字がある', { value: 'V\u0000R' }, '名前に改行や制御文字は使えません'],
    ['名前に行の区切りの文字がある', { value: 'V\u2028R' }, '名前に改行や制御文字は使えません'],
    ['タブが無い', { layer: undefined }, expect.stringContaining('タブは')],
    ['タブが決まった値でない', { layer: 'other' }, expect.stringContaining('タブは')],
    ['施設タイプが決まった値でない', { layer: 'domain', domain: 'aquarium' }, expect.stringContaining('施設タイプは')],
    ['施設タイプ別なのに施設タイプが無い', { layer: 'domain' }, expect.stringContaining('施設タイプを選んで')],
    ['ほかのタブなのに施設タイプがある', { domain: 'zoo' }, expect.stringContaining('にだけ付けられます')],
    ['説明が文字列でない', { description: 1 }, '説明は文字列で指定してください'],
    ['説明が長い', { description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS + 1) }, '説明は 100 文字以内にしてください'],
  ])('%s とき断る', (_name, override, error) => {
    expect(checkNewLabel({ value: 'VR', layer: 'equipment', ...override })).toEqual(invalidInput(error));
  });
});

describe('addLabel', () => {
  it('末尾に足した一覧を返し、渡した一覧は変えない', () => {
    const items = [makeLabel('a', '充電')];
    const label = makeLabel('b', 'VR');
    expect(addLabel(items, label)).toEqual({ ok: true, items: [...items, label], label });
    expect(items).toHaveLength(1);
  });

  it.each([
    ['コードの分', 'ａｔｍ', '「ATM」は、すでに定番にあります'],
    ['足した分', 'vr', '「ＶＲ」は、すでに定番にあります'],
  ])('%s と同じ語は、書き方だけが違っても断り、すでにある語を示す', (_name, value, error) => {
    const items = [makeLabel('a', 'ＶＲ')];
    expect(addLabel(items, makeLabel('b', value))).toEqual({ ok: false, reason: 'duplicate', error });
  });

  it('上限ちょうどまで足せて、1 つ超えると断る', () => {
    const items = makeLabels(MAX_ADDED_LABELS - 1);
    const added = addLabel(items, makeLabel('last', 'VR'));
    expect(added.ok && added.items).toHaveLength(MAX_ADDED_LABELS);
    expect(addLabel(makeLabels(MAX_ADDED_LABELS), makeLabel('over', 'VR'))).toEqual({
      ok: false,
      reason: 'limit',
      error: '足せる定番のラベルは 100 個までです',
    });
  });

  it('コードに入った分は、上限に数えない', () => {
    const items = [...makeLabels(MAX_ADDED_LABELS - 1), makeLabel('in_code', 'トイレ')];
    expect(addLabel(items, makeLabel('last', 'VR')).ok).toBe(true);
  });
});

describe('checkLabelPatch と updateLabel', () => {
  const plain = makeLabel('plain', 'VR', { description: '元の説明' });
  const domainLabel = makeLabel('dom', '竜', { layer: 'domain', domain: 'shrine', description: '元の説明' });
  const items = [plain, domainLabel];

  it.each([
    ['タブだけ', 'plain', { layer: 'audience' }, { ...plain, layer: 'audience' }],
    ['説明だけ', 'plain', { description: ' 新しい説明 ' }, { ...plain, description: '新しい説明' }],
    ['施設タイプだけ', 'dom', { domain: 'zoo' }, { ...domainLabel, domain: 'zoo' }],
    ['施設タイプ別のまま、タブも指定', 'dom', { layer: 'domain' }, domainLabel],
    ['ほかのタブから施設タイプ別へ', 'plain', { layer: 'domain', domain: 'zoo' }, { ...plain, layer: 'domain', domain: 'zoo' }],
    ['施設タイプ別でない項目に施設タイプの null', 'plain', { domain: null }, plain],
    ['知らない項目が混ざる', 'plain', { layer: 'audience', id: 'x', createdAt: 9 }, { ...plain, layer: 'audience' }],
  ])('%s を直せる', (_name, id, body, expected) => {
    expect(patchLabel(items, id, body)).toStrictEqual({
      ok: true,
      items: items.map((item) => (item.id === id ? expected : item)),
      label: expected,
    });
  });

  it.each([[{ layer: 'equipment' }], [{ layer: 'equipment', domain: null }]])(
    '施設タイプ別からほかのタブへ移すと（%j）、施設タイプをキーごと消す',
    (body) => {
      const result = patchLabel(items, 'dom', body);
      expect(result.ok && result.label).toStrictEqual(makeLabel('dom', '竜', { description: '元の説明' }));
    },
  );

  it.each([[''], ['  '], [null]])('説明が %j のとき、説明をキーごと消す', (description) => {
    const result = patchLabel(items, 'plain', { description });
    expect(result.ok && result.label).toStrictEqual(makeLabel('plain', 'VR'));
  });

  it.each([
    ['ほかのタブから施設タイプ別へ、施設タイプなし', 'plain', { layer: 'domain' }],
    ['ほかのタブから施設タイプ別へ、施設タイプが null', 'plain', { layer: 'domain', domain: null }],
    ['施設タイプ別でない項目に施設タイプだけ', 'plain', { domain: 'zoo' }],
    ['ほかのタブへ移すのに施設タイプがある', 'dom', { layer: 'equipment', domain: 'zoo' }],
    ['施設タイプ別のまま、施設タイプが null', 'dom', { domain: null }],
  ])('%s のとき、完成形の組が合わないので断る', (_name, id, body) => {
    expect(patchLabel(items, id, body)).toEqual(invalidInput(expect.stringContaining('施設タイプ')));
  });

  it.each([
    ['空の本文', {}, '更新項目がありません'],
    ['知らない項目だけ', { id: 'x', createdAt: 9 }, '更新項目がありません'],
    ['名前がある', { value: 'VR', layer: 'audience' }, expect.stringContaining('名前は変えられません')],
    ['名前が null', { value: null }, expect.stringContaining('名前は変えられません')],
    ['タブが決まった値でない', { layer: 'other' }, expect.stringContaining('タブは')],
    ['タブが null', { layer: null }, expect.stringContaining('タブは')],
    ['施設タイプの型が違う', { domain: 1 }, expect.stringContaining('施設タイプは')],
    ['説明の型が違う', { description: 1 }, '説明は文字列で指定してください'],
    ['説明が長い', { description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS + 1) }, '説明は 100 文字以内にしてください'],
  ])('%s とき、一覧を見る前に断る', (_name, body, error) => {
    expect(checkLabelPatch(body)).toEqual(invalidInput(error));
  });

  it('その id の項目が無いとき、ほかの誤りと区別できる', () => {
    expect(patchLabel(items, 'none', { layer: 'audience' })).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('コードに入った分は直せず、消すことだけできると伝える', () => {
    const inCode = makeLabel('a', 'ａｔｍ');
    expect(patchLabel([inCode], 'a', { layer: 'audience' })).toEqual({
      ok: false,
      reason: 'in_code',
      error: expect.stringContaining('消すことだけできます'),
    });
  });

  it('前からある長い説明が残る完成形は断り、短くすれば通す。長い名前は直すのを妨げない', () => {
    const long = makeLabel('a', 'あ'.repeat(MAX_LABEL_CHARS + 1), {
      description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS + 1),
    });
    expect(patchLabel([long], 'a', { layer: 'audience' })).toEqual(invalidInput('説明は 100 文字以内にしてください'));
    expect(patchLabel([long], 'a', { layer: 'audience', description: '短い' }).ok).toBe(true);
  });

  it('足した分どうしで重なる項目も直せる', () => {
    const doubled = [makeLabel('a', 'ＶＲ'), makeLabel('b', 'vr')];
    const result = patchLabel(doubled, 'b', { layer: 'audience' });
    expect(result.ok && result.items).toEqual([doubled[0], { ...doubled[1], layer: 'audience' }]);
  });
});

describe('removeLabel', () => {
  it('その 1 個だけを消し、消した項目を返す。コードに入った分も消せる', () => {
    const items = [makeLabel('a', 'VR'), makeLabel('b', 'トイレ')];
    expect(removeLabel(items, 'b')).toEqual({ ok: true, items: [items[0]], label: items[1] });
  });

  it('その id の項目が無いとき、見つからないと返す', () => {
    expect(removeLabel([], 'a')).toMatchObject({ ok: false, reason: 'not_found' });
  });
});
