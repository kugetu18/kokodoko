import { describe, expect, it } from 'vitest';
import { contentHash, normalize, tokenize } from './text';

describe('normalize', () => {
  it('NFKC で全角英数字と半角カナをそろえ、小文字にする', () => {
    expect(normalize('ＡＴＭは２階')).toBe('atmは2階');
    expect(normalize('ﾄｲﾚ')).toBe('トイレ');
  });

  it('連続する空白（改行・全角空白を含む）を 1 つにし、前後を落とす', () => {
    expect(normalize('  駐車場\n\n料金　　案内 \n')).toBe('駐車場 料金 案内');
  });
});

describe('tokenize', () => {
  it('安定した内容語を含む（分割の細部は ICU の版で変わりうるので完全一致にしない）', () => {
    const parking = tokenize('駐車場の料金はいくらですか');
    expect(parking).toContain('料金');
    expect(parking.join('')).toContain('駐車');
    const closing = tokenize('閉館時間は何時までですか');
    expect(closing).toContain('閉館');
    expect(closing).toContain('時間');
  });

  it('1 文字のひらがなと固定の機能語を外す', () => {
    const tokens = tokenize('駐車場の料金はいくらですか');
    for (const stop of ['の', 'は', 'か', 'です', 'いくら']) expect(tokens).not.toContain(stop);
    const more = tokenize('お手洗いはどこにありますか。教えてください');
    for (const stop of ['お', 'は', 'に', 'どこ', 'ありま', 'すか']) expect(more).not.toContain(stop);
    expect(more).toContain('手洗い');
  });

  // Segmenter は「ください」を必ず くだ|さい に割る（教えてください → 教え|て|くだ|さい）。
  it('「教えてください」の断片（くだ・さい）を外す', () => {
    const tokens = tokenize('小学生の料金を教えてください');
    expect(tokens).not.toContain('くだ');
    expect(tokens).not.toContain('さい');
    expect(tokens).toContain('料金');
  });

  it('定型の断片（でしょうか → で|しょう|か、ありません → ありま|せん）を外す', () => {
    const tokens = tokenize('駐車場は空いているでしょうか。売店はありませんか');
    for (const stop of ['で', 'しょう', 'か', 'ありま', 'せん']) expect(tokens).not.toContain(stop);
    expect(tokens).toContain('売店');
  });

  it('「さいたま市」は さい で崩さない', () => {
    expect(tokenize('さいたま市の施設')).toContain('さいたま');
  });

  // 動詞・形容詞の断片（こと・あり など）は機能語として外さない（ひらがなの固有名詞を崩さない）。
  it.each([
    ['ことり館', ['こと', '館']],
    ['あり地獄', ['あり', '地獄']],
  ])('ひらがなの固有名詞の語を残す（%s）', (text, expected) => {
    const tokens = tokenize(text);
    for (const t of expected) expect(tokens).toContain(t);
  });

  it('1 文字の漢字と数字は残す', () => {
    const tokens = tokenize('ＡＴＭは２階です');
    expect(tokens).toContain('atm');
    expect(tokens).toContain('2');
    expect(tokens).toContain('階');
  });

  it('記号と空白だけなら空', () => {
    expect(tokenize('  。、！？ ')).toEqual([]);
    expect(tokenize('')).toEqual([]);
  });

  it('半角カナの質問と全角の本文で同じ語になる', () => {
    expect(tokenize('ﾄｲﾚはどこ')).toContain('トイレ');
  });
});

describe('contentHash', () => {
  it('sha256 の hex（64 文字）で、同じ入力なら同じ値', () => {
    const h = contentHash('トイレ\n\n1 階');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash('トイレ\n\n1 階')).toBe(h);
    expect(contentHash('トイレ\n\n2 階')).not.toBe(h);
  });

  it('既知の値と一致する', () => {
    expect(contentHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
