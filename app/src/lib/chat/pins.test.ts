import { describe, expect, it } from 'vitest';
import { filterValidSpotIds, isFallbackAnswer, pinsAfterReplacement, splitFallbackFromSpotIds } from './pins';
import { DEFAULT_FALLBACK_MESSAGE } from './prompts';

const m = (...ids: string[]) => ids.map((id) => ({ id, name: id }));

describe('filterValidSpotIds', () => {
  const valid = new Set(['a', 'b', 'c']);

  it('実在しない ID を除去する', () => {
    expect(filterValidSpotIds(m('a', 'x', 'b'), valid, undefined)).toEqual(['a', 'b']);
  });

  it('重複を除去し、最初の出現位置と AI の出力順を保つ', () => {
    expect(filterValidSpotIds(m('c', 'a', 'c', 'b', 'a'), valid, undefined)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('fallbackSpotId は実在 ID 集合に無くても許容する', () => {
    expect(filterValidSpotIds(m('a', 'info'), valid, 'info')).toEqual(['a', 'info']);
  });

  it('fallbackSpotId が未設定なら、集合外の ID は捨てられる', () => {
    expect(filterValidSpotIds(m('a', 'info'), valid, undefined)).toEqual(['a']);
  });

  it('候補が空なら空配列', () => {
    expect(filterValidSpotIds([], valid, 'info')).toEqual([]);
  });
});

describe('isFallbackAnswer', () => {
  const MESSAGE = 'インフォメーションセンターでお尋ねください。';

  it('設定文言そのままなら該当なし', () => {
    expect(isFallbackAnswer(MESSAGE, MESSAGE)).toBe(true);
  });

  it('前後の空白・改行・全角空白の違いは無視する', () => {
    expect(isFallbackAnswer(`  インフォメーション\u3000センターで\nお尋ねください。 `, MESSAGE)).toBe(true);
  });

  it('前後に文を付け足しても、末尾の句点が違っても該当なし', () => {
    expect(
      isFallbackAnswer('申し訳ありません。インフォメーションセンターでお尋ねください！ありがとうございます。', MESSAGE)
    ).toBe(true);
  });

  it('設定文言を含まない回答は該当なしでない', () => {
    expect(isFallbackAnswer('コインロッカーは正門の案内棟にあります。', MESSAGE)).toBe(false);
  });

  it('設定文言が無いときは既定の文言と比べる', () => {
    expect(isFallbackAnswer(DEFAULT_FALLBACK_MESSAGE, undefined)).toBe(true);
    expect(isFallbackAnswer(MESSAGE, undefined)).toBe(false);
  });

  it('訳された設定文言は一致しない（日本語以外の回答の限界）', () => {
    expect(isFallbackAnswer('Please ask at the information center.', MESSAGE)).toBe(false);
  });
});

describe('splitFallbackFromSpotIds', () => {
  const MESSAGE = '案内窓口でお尋ねください';
  // Stage1 が選んでいない、回答は設定文言（該当なしの典型）
  const noMatch = { stage1SpotIds: [], answerText: MESSAGE, fallbackMessage: MESSAGE };

  it('fallbackSpotId を spotIds から分離する（他の順序は保つ）', () => {
    expect(splitFallbackFromSpotIds(['a', 'info', 'b'], 'info', noMatch)).toEqual({
      spotIds: ['a', 'b'],
      fallbackSpotId: 'info',
    });
  });

  it('fallbackSpotId が含まれなければ spotIds のみ（キー自体を持たない）', () => {
    const r = splitFallbackFromSpotIds(['a', 'b'], 'info', noMatch);
    expect(r).toEqual({ spotIds: ['a', 'b'] });
    expect('fallbackSpotId' in r).toBe(false);
  });

  it('fallbackSpotId が未設定なら何も分離しない（文言だけの設定）', () => {
    expect(splitFallbackFromSpotIds(['a', 'info'], undefined, noMatch)).toEqual({
      spotIds: ['a', 'info'],
    });
  });

  it('Stage1 が選ばず該当なしの文で答えたとき（ATM・Wi-Fi の例）は該当なしのピン', () => {
    expect(splitFallbackFromSpotIds(['info'], 'info', noMatch)).toEqual({
      spotIds: [],
      fallbackSpotId: 'info',
    });
  });

  it('Stage1 が選び、場所として答えたとき（コインロッカーの例）は通常のピン', () => {
    const r = splitFallbackFromSpotIds(['info'], 'info', {
      stage1SpotIds: ['info'],
      answerText: 'コインロッカーは正門の案内棟にあります。',
      fallbackMessage: MESSAGE,
    });
    expect(r).toEqual({ spotIds: ['info'] });
    expect('fallbackSpotId' in r).toBe(false);
  });

  it('Stage1 が選んでも、回答が該当なしの文なら該当なしのピン', () => {
    expect(
      splitFallbackFromSpotIds(['info'], 'info', {
        stage1SpotIds: ['info'],
        answerText: `申し訳ありません。${MESSAGE}。`,
        fallbackMessage: MESSAGE,
      })
    ).toEqual({ spotIds: [], fallbackSpotId: 'info' });
  });

  it('通常のピンと並んで場所として答えたときは、Stage2 の出力順のまま残す（①②③と揃う）', () => {
    expect(
      splitFallbackFromSpotIds(['t1', 'info', 't2'], 'info', {
        stage1SpotIds: ['t2', 'info', 't1'],
        answerText: '①1F トイレ、②正門の案内棟、③2F トイレにあります。',
        fallbackMessage: MESSAGE,
      })
    ).toEqual({ spotIds: ['t1', 'info', 't2'] });
  });

  it('Stage1 が選んでいなければ、回答の文に関係なく該当なしのピン', () => {
    expect(
      splitFallbackFromSpotIds(['t1', 'info'], 'info', {
        stage1SpotIds: ['t1'],
        answerText: '①トイレ、②案内棟にあります。',
        fallbackMessage: MESSAGE,
      })
    ).toEqual({ spotIds: ['t1'], fallbackSpotId: 'info' });
  });

  it('設定文言が無い（スポットだけの設定）ときは既定の文言で該当なしを判定する', () => {
    const base = { stage1SpotIds: ['info'], fallbackMessage: undefined };
    expect(
      splitFallbackFromSpotIds(['info'], 'info', { ...base, answerText: DEFAULT_FALLBACK_MESSAGE })
    ).toEqual({ spotIds: [], fallbackSpotId: 'info' });
    expect(
      splitFallbackFromSpotIds(['info'], 'info', { ...base, answerText: '案内棟にあります。' })
    ).toEqual({ spotIds: ['info'] });
  });
});

describe('pinsAfterReplacement', () => {
  it('ほかのピンが無いときだけ案内窓口のピンを出す', () => {
    expect(pinsAfterReplacement([], 'fb')).toEqual({ spotIds: [], fallbackSpotId: 'fb' });
    expect(pinsAfterReplacement(['a'], 'fb')).toEqual({ spotIds: ['a'] });
    // 案内窓口のスポットを場所として答えたときは、通常のピンのまま
    expect(pinsAfterReplacement(['fb'], 'fb')).toEqual({ spotIds: ['fb'] });
  });

  it('案内窓口の登録が無いエリアでは、ピンを足さない', () => {
    expect(pinsAfterReplacement([], undefined)).toEqual({ spotIds: [] });
    expect(pinsAfterReplacement([], '')).toEqual({ spotIds: [] });
  });
});
