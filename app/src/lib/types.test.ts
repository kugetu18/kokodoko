import { describe, expect, it } from 'vitest';
import {
  isSpotLabelShown,
  normalizeArea,
  normalizeLabelInputs,
  normalizeKnowledgeDoc,
  normalizeSpot,
  normalizeSpotUrl,
  SPOT_CATEGORIES,
} from '@/lib/types';

describe('normalizeArea', () => {
  it('空オブジェクトでは既定値（id/name 空文字、spotsRevision/createdAt 0）を返す', () => {
    expect(normalizeArea({})).toEqual({ id: '', name: '', spotsRevision: 0, createdAt: 0 });
  });

  it('fallbackMessage の前後空白を trim する', () => {
    expect(normalizeArea({ fallbackMessage: '  カウンターへ  ' }).fallbackMessage).toBe('カウンターへ');
  });

  it('fallbackMessage が空白のみのときキー自体を持たない', () => {
    expect(normalizeArea({ fallbackMessage: '   ' })).not.toHaveProperty('fallbackMessage');
  });

  it('fallbackSpotId の前後空白を trim する', () => {
    expect(normalizeArea({ fallbackSpotId: ' spot_1 ' }).fallbackSpotId).toBe('spot_1');
  });

  it('fallbackSpotId が空文字のときキー自体を持たない', () => {
    expect(normalizeArea({ fallbackSpotId: '' })).not.toHaveProperty('fallbackSpotId');
  });

  it('既知のドメインはそのまま採用する', () => {
    expect(normalizeArea({ domain: 'zoo' }).domain).toBe('zoo');
  });

  it("既知のドメイン 'shrine' はそのまま採用する", () => {
    expect(normalizeArea({ domain: 'shrine' }).domain).toBe('shrine');
  });

  it("既知のドメイン 'theme-park' はそのまま採用する", () => {
    expect(normalizeArea({ domain: 'theme-park' }).domain).toBe('theme-park');
  });

  it('未知のドメインは落とす', () => {
    expect(normalizeArea({ domain: 'museum' })).not.toHaveProperty('domain');
  });

  it("spotLabelDefault は 'hide' のみ保持する", () => {
    expect(normalizeArea({ spotLabelDefault: 'hide' }).spotLabelDefault).toBe('hide');
  });

  it("spotLabelDefault が 'show' のときキーを持たない", () => {
    expect(normalizeArea({ spotLabelDefault: 'show' })).not.toHaveProperty('spotLabelDefault');
  });

  it('spotsRevision の小数は切り捨てる', () => {
    expect(normalizeArea({ spotsRevision: 3.9 }).spotsRevision).toBe(3);
  });

  it('spotsRevision が負数のとき 0 にする', () => {
    expect(normalizeArea({ spotsRevision: -1 }).spotsRevision).toBe(0);
  });

  it('spotsRevision が NaN のとき 0 にする', () => {
    expect(normalizeArea({ spotsRevision: Number.NaN }).spotsRevision).toBe(0);
  });

  it('spotsRevision が Infinity のとき 0 にする（>= 0 では弾けず Number.isFinite で落ちる）', () => {
    expect(normalizeArea({ spotsRevision: Number.POSITIVE_INFINITY }).spotsRevision).toBe(0);
  });

  it('mapAspectRatio が数値のとき保持する', () => {
    expect(normalizeArea({ mapAspectRatio: 1.5 }).mapAspectRatio).toBe(1.5);
  });

  it('mapAspectRatio が文字列のときキーを持たない', () => {
    expect(normalizeArea({ mapAspectRatio: '1.5' })).not.toHaveProperty('mapAspectRatio');
  });
});

describe('normalizeSpotUrl', () => {
  it('https URL をそのまま返す', () => {
    expect(normalizeSpotUrl('https://example.com/a')).toBe('https://example.com/a');
  });

  it('http URL を許可する', () => {
    expect(normalizeSpotUrl('http://example.com')).toBe('http://example.com');
  });

  it('スキームの大文字小文字を区別しない', () => {
    expect(normalizeSpotUrl('HTTPS://example.com')).toBe('HTTPS://example.com');
  });

  it('前後の空白を trim する', () => {
    expect(normalizeSpotUrl('  https://example.com  ')).toBe('https://example.com');
  });

  it('javascript: スキームを弾く', () => {
    expect(normalizeSpotUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('data: スキームを弾く', () => {
    expect(normalizeSpotUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
  });

  it('スキームなしの文字列を弾く', () => {
    expect(normalizeSpotUrl('example.com')).toBeUndefined();
  });

  it('空白のみの文字列を弾く', () => {
    expect(normalizeSpotUrl('   ')).toBeUndefined();
  });

  it('文字列以外の入力を弾く', () => {
    expect(normalizeSpotUrl(123)).toBeUndefined();
  });
});

describe('normalizeLabelInputs', () => {
  it('trim → 空除外 → 重複除去を、登場順を保って行う', () => {
    expect(normalizeLabelInputs([' 授乳室 ', '授乳室', '', '  ', 'トイレ', 'トイレ'])).toEqual(['授乳室', 'トイレ']);
  });

  it('文字列以外の要素を除去する', () => {
    expect(normalizeLabelInputs(['a', 1, null, undefined, {}, 'b'])).toEqual(['a', 'b']);
  });

  it('空配列は空配列', () => {
    expect(normalizeLabelInputs([])).toEqual([]);
  });

  it.each([['a'], [undefined], [null], [{ 0: 'a' }], [1]])('配列でない値 %j は空配列にする', (value) => {
    expect(normalizeLabelInputs(value)).toEqual([]);
  });
});

describe('normalizeSpot', () => {
  it('旧フィールド（categories / tags / category）は読まず、labels だけを採用する', () => {
    const spot = normalizeSpot({ labels: ['a'], categories: ['c'], tags: ['t'], category: 'x' });
    expect(spot.labels).toEqual(['a']);
    expect(normalizeSpot({ categories: ['c'], tags: ['t'] }).labels).toEqual([]);
    expect(Object.keys(spot)).not.toEqual(expect.arrayContaining(['categories', 'tags', 'category']));
  });

  it('空オブジェクトでは既定値を返す', () => {
    expect(normalizeSpot({})).toEqual({
      id: '',
      areaId: '',
      name: '',
      labels: [],
      description: '',
      position: { x: 0, y: 0 },
      createdAt: 0,
    });
  });

  it('labels の前後空白を trim する', () => {
    expect(normalizeSpot({ labels: ['  トイレ  '] }).labels).toEqual(['トイレ']);
  });

  it('labels の空要素・空白のみの要素を除去する', () => {
    expect(normalizeSpot({ labels: ['a', '', '   ', 'b'] }).labels).toEqual(['a', 'b']);
  });

  it('labels の重複を登場順を保って除去する', () => {
    expect(normalizeSpot({ labels: ['b', 'a', 'b', 'a'] }).labels).toEqual(['b', 'a']);
  });

  it('trim 後に同一になる labels は重複として除去する', () => {
    expect(normalizeSpot({ labels: ['a', ' a '] }).labels).toEqual(['a']);
  });

  it('labels の文字列以外の要素を除去する', () => {
    expect(normalizeSpot({ labels: ['a', 1, null, 'b'] }).labels).toEqual(['a', 'b']);
  });

  it('labels が配列でないとき空配列にする', () => {
    expect(normalizeSpot({ labels: 'a' }).labels).toEqual([]);
  });

  it('http(s) の url を採用する', () => {
    expect(normalizeSpot({ url: ' https://example.com ' }).url).toBe('https://example.com');
  });

  it('不正な url のときキーを持たない', () => {
    expect(normalizeSpot({ url: 'javascript:alert(1)' })).not.toHaveProperty('url');
  });

  it('imagePath の前後空白を trim する', () => {
    expect(normalizeSpot({ imagePath: ' spots/a.png ' }).imagePath).toBe('spots/a.png');
  });

  it('imagePath が空白のみのときキーを持たない', () => {
    expect(normalizeSpot({ imagePath: '  ' })).not.toHaveProperty('imagePath');
  });

  it("labelVisibility の 'show' を保持する", () => {
    expect(normalizeSpot({ labelVisibility: 'show' }).labelVisibility).toBe('show');
  });

  it("labelVisibility の 'hide' を保持する", () => {
    expect(normalizeSpot({ labelVisibility: 'hide' }).labelVisibility).toBe('hide');
  });

  it("labelVisibility が 'inherit' のときキーを持たない", () => {
    expect(normalizeSpot({ labelVisibility: 'inherit' })).not.toHaveProperty('labelVisibility');
  });

  it('labelVisibility が未知の値のときキーを持たない', () => {
    expect(normalizeSpot({ labelVisibility: 'foo' })).not.toHaveProperty('labelVisibility');
  });

  it('position が与えられればそのまま保持する', () => {
    expect(normalizeSpot({ position: { x: 0.2, y: 0.8 } }).position).toEqual({ x: 0.2, y: 0.8 });
  });
});

describe('normalizeKnowledgeDoc', () => {
  it('areaId が無いとき _global を補完する', () => {
    expect(normalizeKnowledgeDoc({ id: 'd1' }).areaId).toBe('_global');
  });

  it('areaId が空文字のとき _global を補完する', () => {
    expect(normalizeKnowledgeDoc({ areaId: '' }).areaId).toBe('_global');
  });

  it('areaId が指定されていればそのまま保持する', () => {
    expect(normalizeKnowledgeDoc({ areaId: 'area_1' }).areaId).toBe('area_1');
  });

  it("syncStatus が無いとき 'pending' にする", () => {
    expect(normalizeKnowledgeDoc({}).syncStatus).toBe('pending');
  });

  it('syncStatus が指定されていればそのまま保持する', () => {
    expect(normalizeKnowledgeDoc({ syncStatus: 'synced' }).syncStatus).toBe('synced');
  });

  it('createdAt が数値のとき保持する', () => {
    expect(normalizeKnowledgeDoc({ createdAt: 1700000000000 }).createdAt).toBe(1700000000000);
  });

  it('syncedAt / syncError は指定されたときのみキーを持つ', () => {
    const doc = normalizeKnowledgeDoc({ syncedAt: 100, syncError: 'boom' });
    expect(doc).toMatchObject({ syncedAt: 100, syncError: 'boom' });
  });

  it('syncedAt / syncError が無いときキーを持たない', () => {
    const doc = normalizeKnowledgeDoc({});
    expect(doc).not.toHaveProperty('syncedAt');
    expect(doc).not.toHaveProperty('syncError');
  });
});

describe('isSpotLabelShown', () => {
  it("スポットが 'show' ならエリアが 'hide' でも表示する", () => {
    expect(isSpotLabelShown({ labelVisibility: 'show' }, { spotLabelDefault: 'hide' })).toBe(true);
  });

  it("スポットが 'hide' ならエリア既定に関わらず非表示にする", () => {
    expect(isSpotLabelShown({ labelVisibility: 'hide' }, { spotLabelDefault: undefined })).toBe(false);
  });

  it("スポットが 'inherit' でエリアが 'hide' なら非表示にする", () => {
    expect(isSpotLabelShown({ labelVisibility: 'inherit' }, { spotLabelDefault: 'hide' })).toBe(false);
  });

  it('スポット未設定でエリアが hide のとき非表示にする', () => {
    expect(isSpotLabelShown({}, { spotLabelDefault: 'hide' })).toBe(false);
  });

  it("スポット未設定でエリアが 'show' なら表示する", () => {
    expect(isSpotLabelShown({}, { spotLabelDefault: 'show' })).toBe(true);
  });

  it('エリアが null のとき表示する', () => {
    expect(isSpotLabelShown({}, null)).toBe(true);
  });

  it('エリアが undefined のとき表示する', () => {
    expect(isSpotLabelShown({}, undefined)).toBe(true);
  });
});

describe('SPOT_CATEGORIES', () => {
  it('多目的トイレが設備の層にあり、value と label が同じで、トイレの直後に並ぶ', () => {
    const idx = SPOT_CATEGORIES.findIndex((c) => c.value === '多目的トイレ');
    expect(idx).toBeGreaterThan(0);
    expect(SPOT_CATEGORIES[idx]).toMatchObject({
      value: '多目的トイレ',
      label: '多目的トイレ',
      layer: 'equipment',
      description: '車椅子・オストメイト・介助に対応したトイレ',
    });
    expect(SPOT_CATEGORIES[idx - 1].value).toBe('トイレ');
  });

  it('おむつ替えが設備の層にあり、授乳室の直後に並ぶ', () => {
    const idx = SPOT_CATEGORIES.findIndex((c) => c.value === 'おむつ替え');
    expect(idx).toBeGreaterThan(0);
    expect(SPOT_CATEGORIES[idx]).toMatchObject({
      value: 'おむつ替え',
      label: 'おむつ替え',
      layer: 'equipment',
      description: 'おむつ替えの台・ベビーシート（トイレなど、授乳室以外の場所にあるものも）',
    });
    expect(SPOT_CATEGORIES[idx - 1].value).toBe('授乳室');
  });

  it('value が重複しない', () => {
    const values = SPOT_CATEGORIES.map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
  });
});
