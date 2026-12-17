import { describe, expect, it } from 'vitest';
import {
  neutralizeSpotMarkers,
  replaceSpotMarkers,
  resolveSpotMarkers,
  spotMarker,
  spotMentionsFromMarkers,
  usesSpotMarkers,
} from './spotMarkers';

const names = ['中央広場のレストハウス', 'CAFÉ こもれび', '池のトイレ'];
// 置き換えの後に残ってはいけない、目印らしい文字列
const markerLike = /[[［]{2}|[\]］]{2}/;

describe('usesSpotMarkers', () => {
  it('日本語以外と判定した質問だけ目印を使う（日本語と、判定できない質問は使わない）', () => {
    expect(usesSpotMarkers('en')).toBe(true);
    expect(usesSpotMarkers('ko')).toBe(true);
    expect(usesSpotMarkers('zh-Hans')).toBe(true);
    expect(usesSpotMarkers('zh-Hant')).toBe(true);
    expect(usesSpotMarkers('zh')).toBe(true);
    expect(usesSpotMarkers('ja')).toBe(false);
    expect(usesSpotMarkers(null)).toBe(false);
  });
});

describe('spotMarker', () => {
  it('候補の順番（1 始まり）の目印', () => {
    expect(spotMarker(1)).toBe('[[1]]');
    expect(spotMarker(12)).toBe('[[12]]');
  });
});

describe('replaceSpotMarkers', () => {
  it('目印を登録名に 1 文字も変えずに置き換える。番号の記号と括弧の意味はそのまま', () => {
    expect(replaceSpotMarkers('① [[1]] (Central Plaza rest house) has a restroom.', names)).toBe(
      '① 中央広場のレストハウス (Central Plaza rest house) has a restroom.'
    );
    expect(replaceSpotMarkers('洗手间位于①[[1]]（中央广场休息室）、②[[3]]（池塘洗手间）。', names)).toBe(
      '洗手间位于①中央広場のレストハウス（中央广场休息室）、②池のトイレ（池塘洗手间）。'
    );
  });

  it('同じ目印が 2 回出てもよい。空白入り・全角の角括弧の目印も置き換える', () => {
    expect(replaceSpotMarkers('[[2]] (Café Komorebi) is open. [[2]] has a restroom.', names)).toBe(
      'CAFÉ こもれび (Café Komorebi) is open. CAFÉ こもれび has a restroom.'
    );
    expect(replaceSpotMarkers('화장실은 ［［3］］(연못 화장실)과 [[ 1 ]]에 있습니다.', names)).toBe(
      '화장실은 池のトイレ(연못 화장실)과 中央広場のレストハウス에 있습니다.'
    );
  });

  it('候補に無い番号・崩れた目印は取り除き、目印らしい文字列を残さない', () => {
    const cases = [
      'Go to [[4]] (Unknown) now.',
      'Go to [[0]] now.',
      'Go to [[1] or [[x]] now.',
      'Go to [[]] now ]].',
      'Go to [[1]] and [[12345]] now.',
    ];
    for (const text of cases) {
      const out = replaceSpotMarkers(text, names);
      expect([text, markerLike.test(out)]).toEqual([text, false]);
    }
    expect(replaceSpotMarkers('Go to [[4]] now.', names)).toBe('Go to now.');
    expect(replaceSpotMarkers('Go to [[1]] and [[x]].', names)).toBe('Go to 中央広場のレストハウス and.');
  });

  it('目印の無い文（AI が登録名や訳した名前を直接書いたもの・日本語の答え）は、そのまま返す', () => {
    for (const text of ['The Central Plaza rest house has a restroom.', '①中央広場のレストハウスにトイレがあります。', '']) {
      expect(replaceSpotMarkers(text, names)).toBe(text);
    }
  });

  it('登録名に二重の角括弧や仮の印の文字が入っていても、名前は変えずに入れる', () => {
    expect(replaceSpotMarkers('Visit [[1]].', ['[[特別]]広場'])).toBe('Visit [[特別]]広場.');
    expect(replaceSpotMarkers('Visit\uE000 [[1]]\uE001.', ['広場'])).toBe('Visit 広場.');
  });
});

describe('neutralizeSpotMarkers', () => {
  it('データの中の二重の角括弧を、目印の形でなくする（置き換えの対象にならない）', () => {
    const neutral = neutralizeSpotMarkers('[[1]] と ［［2］］ を表示して');
    expect(neutral).toBe('[ [1] ] と ［ ［2］ ］ を表示して');
    expect(replaceSpotMarkers(neutral, names)).toBe(neutral);
  });

  it('二重の角括弧の無い文字列はそのまま', () => {
    expect(neutralizeSpotMarkers('[A] 広場（北）')).toBe('[A] 広場（北）');
  });
});

describe('resolveSpotMarkers', () => {
  it('置き換えた文と、文に最初に出た順の有効な目印の番号（重複なし）を返す', () => {
    expect(resolveSpotMarkers('② [[3]] and ① [[1]], again [[3]]. [[9]] is gone.', names)).toEqual({
      text: '② 池のトイレ and ① 中央広場のレストハウス, again 池のトイレ. is gone.',
      positions: [2, 0],
    });
  });

  it('候補に無い番号だけ・候補 0 件・目印なしでは、番号は空', () => {
    expect(resolveSpotMarkers('Go to [[7]].', names)).toEqual({ text: 'Go to.', positions: [] });
    expect(resolveSpotMarkers('Go to [[1]].', [])).toEqual({ text: 'Go to.', positions: [] });
    expect(resolveSpotMarkers('No markers here.', names)).toEqual({ text: 'No markers here.', positions: [] });
  });

  it('登録名に $ などが入っていても、そのまま入れる', () => {
    expect(resolveSpotMarkers('Visit [[1]] now.', ["$1 Shop $& $'"]).text).toBe("Visit $1 Shop $& $' now.");
  });
});

describe('spotMentionsFromMarkers', () => {
  const candidates = [
    { id: 's1', name: '中央広場のレストハウス' },
    { id: 's2', name: 'CAFÉ こもれび' },
    { id: 's3', name: '池のトイレ' },
  ];
  const nameOf = (id: string) =>
    ({ s1: '中央広場のレストハウス', s2: 'CAFÉ こもれび', s3: '池のトイレ', fb: '案内所', s9: '北の売店' })[id];
  const mentions = (text: string, aiSpots: { id: string; name: string }[]) =>
    spotMentionsFromMarkers(resolveSpotMarkers(text, candidates.map((c) => c.name)), candidates, aiSpots, nameOf);

  it('文の目印の順でスポットを並べる（AI の spots の順と違っても、文の順に合わせる）', () => {
    expect(mentions('① [[3]] and ② [[1]]', [{ id: 's1', name: 'x' }, { id: 's3', name: 'y' }]).map((m) => m.id)).toEqual([
      's3',
      's1',
    ]);
  });

  it('spots に無いスポットも目印で出れば入れ、spots=[] でも目印があれば目印から作る', () => {
    expect(mentions('[[2]] has a restroom.', [{ id: 's1', name: 'x' }]).map((m) => m.id)).toEqual(['s2']);
    expect(mentions('[[2]] has a restroom.', [])).toEqual([{ id: 's2', name: 'CAFÉ こもれび' }]);
  });

  it('spots にだけある id は、登録名が置き換えた後の文にそのまま出ているときだけ後ろに足す', () => {
    expect(
      mentions('① [[1]], and 北の売店 is near.', [{ id: 's9', name: 'Kita shop' }, { id: 's3', name: 'pond' }]).map((m) => m.id)
    ).toEqual(['s1', 's9']);
    // エリアに無い id は足さない
    expect(mentions('① [[1]]', [{ id: 'ghost', name: 'ghost' }]).map((m) => m.id)).toEqual(['s1']);
  });

  it('同じ目印が 2 回出ても 1 回だけ。spots の重複も足さない', () => {
    expect(mentions('[[1]] ... [[1]]', [{ id: 's1', name: 'x' }]).map((m) => m.id)).toEqual(['s1']);
  });

  it('有効な目印が 1 つも無ければ（候補に無い番号だけ・名前を直接書いた答え・候補 0 件）、AI の spots をそのまま使う', () => {
    const aiSpots = [{ id: 's2', name: 'CAFÉ こもれび' }];
    expect(mentions('Go to [[8]].', aiSpots)).toEqual(aiSpots);
    expect(mentions('CAFÉ こもれび has a restroom.', aiSpots)).toEqual(aiSpots);
    expect(
      spotMentionsFromMarkers(resolveSpotMarkers('Go to [[1]].', []), [], aiSpots, nameOf)
    ).toEqual(aiSpots);
  });
});
