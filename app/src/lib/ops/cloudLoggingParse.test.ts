import { describe, expect, it } from 'vitest';
import {
  buildBaseFilter,
  buildCountFilter,
  buildErrorFilter,
  buildNoHitFilter,
  buildRecentFilter,
  escapeFilterValue,
  NO_PIN_FIELD,
  parseEntry,
  parseErrorEntry,
} from './cloudLoggingParse';

const SINCE = new Date('2026-10-07T00:00:00.000Z');
const BASE = 'resource.type="cloud_run_revision" AND resource.labels.service_name="svc"';

// Cloud Logging に保存された後の jsonPayload の形。空の配列は項目ごと落ち、null は項目として残る
// （本番の chat.answer_generated で確かめた動き）。アプリが書く形ではなく、この形でフィルタとの
// かみ合わせを確かめる。
// 通常のピンが 0 本で、該当なしのときのピンを立てた回答（保存後は checkedSpotIds が無い）
const STORED_NO_HIT_WITH_FALLBACK = {
  event: 'chat.answer_generated',
  areaId: 'area_1',
  userMessage: 'q',
  fallbackSpotIdUsed: 's9',
};
// 通常のピンが 0 本で、該当なしのときのピンも無い回答
const STORED_NO_HIT_WITHOUT_FALLBACK = {
  event: 'chat.answer_generated',
  areaId: 'area_1',
  userMessage: 'q',
  fallbackSpotIdUsed: null,
};
// ピンがある回答（fallbackSpotIdUsed は null でも「項目がある」と扱われる）
const STORED_HIT = {
  event: 'chat.answer_generated',
  areaId: 'area_1',
  userMessage: 'q',
  checkedSpotIds: ['s1'],
  fallbackSpotIdUsed: null,
};

describe('parseEntry', () => {
  it('jsonPayload から UI で使うフィールドだけを取り出す', () => {
    const entry = parseEntry({
      insertId: 'id-1',
      timestamp: '2026-10-14T01:02:03.000Z',
      severity: 'INFO',
      jsonPayload: {
        event: 'chat.answer_generated',
        areaId: 'area_1',
        userMessage: 'トイレはどこ',
        estimatedCostJpy: 0.12,
        checkedSpotIds: ['s1', 's2'],
        fallbackSpotIdUsed: 's9',
        unrelated: 'x',
      },
    });
    expect(entry).toEqual({
      insertId: 'id-1',
      timestamp: new Date('2026-10-14T01:02:03.000Z'),
      severity: 'INFO',
      event: 'chat.answer_generated',
      areaId: 'area_1',
      userMessage: 'トイレはどこ',
      estimatedCostJpy: 0.12,
      checkedSpotIds: ['s1', 's2'],
      fallbackSpotIdUsed: 's9',
    });
  });

  it('fallbackSpotIdUsed: null は null のまま、欠落はキーごと無し、文字列以外（数値）も無し', () => {
    expect(parseEntry({ jsonPayload: { fallbackSpotIdUsed: null } })).toHaveProperty('fallbackSpotIdUsed', null);
    expect(parseEntry({ jsonPayload: {} })).not.toHaveProperty('fallbackSpotIdUsed');
    expect(parseEntry({ jsonPayload: { fallbackSpotIdUsed: 3 } })).not.toHaveProperty('fallbackSpotIdUsed');
    expect(parseEntry({ jsonPayload: { fallbackSpotIdUsed: 's1' } })).toHaveProperty('fallbackSpotIdUsed', 's1');
  });

  it('保存された該当なしの形：checkedSpotIds は付かず、fallbackSpotIdUsed は文字列のまま', () => {
    const entry = parseEntry({ jsonPayload: STORED_NO_HIT_WITH_FALLBACK });
    expect(entry).not.toHaveProperty('checkedSpotIds');
    expect(entry.fallbackSpotIdUsed).toBe('s9');
  });

  it('保存された該当なしの形：fallbackSpotIdUsed が null なら null のまま、checkedSpotIds は付かない', () => {
    const entry = parseEntry({ jsonPayload: STORED_NO_HIT_WITHOUT_FALLBACK });
    expect(entry).not.toHaveProperty('checkedSpotIds');
    expect(entry.fallbackSpotIdUsed).toBeNull();
  });

  it('checkedSpotIds は文字列以外の要素を除き、配列でなければ無し', () => {
    expect(parseEntry({ jsonPayload: { checkedSpotIds: ['a', 1, null, 'b'] } }).checkedSpotIds).toEqual(['a', 'b']);
    expect(parseEntry({ jsonPayload: { checkedSpotIds: [] } }).checkedSpotIds).toEqual([]);
    expect(parseEntry({ jsonPayload: { checkedSpotIds: 'a' } })).not.toHaveProperty('checkedSpotIds');
  });

  it.each(['place', 'info', 'other', 'unknown'])('questionKind を読む: %s', (questionKind) => {
    expect(parseEntry({ jsonPayload: { questionKind } })).toHaveProperty('questionKind', questionKind);
  });

  it('questionKind の項目が無い記録には、項目を付けない', () => {
    expect(parseEntry({ jsonPayload: {} })).not.toHaveProperty('questionKind');
    expect(parseEntry({ jsonPayload: STORED_NO_HIT_WITH_FALLBACK })).not.toHaveProperty('questionKind');
    expect(parseEntry({ insertId: 'x' })).not.toHaveProperty('questionKind');
  });

  it.each(['map', 'Info', ' place ', '', 1, null, {}, ['info']])(
    'questionKind の知らない値・型違いは unknown: %j',
    (questionKind) => {
      expect(parseEntry({ jsonPayload: { questionKind } })).toHaveProperty('questionKind', 'unknown');
    },
  );

  it('型が合わないフィールドは落とし、timestamp・insertId・severity・event の欠落は既定値にする', () => {
    const entry = parseEntry({
      jsonPayload: { event: 1, areaId: 2, userMessage: {}, estimatedCostJpy: '0.1' },
    });
    expect(entry).toEqual({ insertId: '', timestamp: new Date(0), severity: '', event: '' });
  });

  it('jsonPayload が無くても落ちない', () => {
    expect(parseEntry({ insertId: 'x' })).toEqual({
      insertId: 'x',
      timestamp: new Date(0),
      severity: '',
      event: '',
    });
  });
});

describe('parseErrorEntry', () => {
  it('error を優先して errorMessage にする', () => {
    const entry = parseErrorEntry({
      jsonPayload: { event: 'chat.failed', error: 'boom', rawText: 'raw' },
    });
    expect(entry.event).toBe('chat.failed');
    expect(entry.errorMessage).toBe('boom');
  });

  it('error が文字列でなければ rawText を使う', () => {
    expect(
      parseErrorEntry({ jsonPayload: { event: 'chat.answer_parse_failed', error: 1, rawText: 'raw' } })
        .errorMessage,
    ).toBe('raw');
  });

  it('どちらも無ければ errorMessage を持たない', () => {
    expect(parseErrorEntry({ jsonPayload: { event: 'chat.failed' } })).not.toHaveProperty('errorMessage');
  });
});

describe('escapeFilterValue / buildBaseFilter', () => {
  it('" と \\ の前に \\ を置く', () => {
    expect(escapeFilterValue('a"b\\c')).toBe('a\\"b\\\\c');
    expect(escapeFilterValue('kokodoko')).toBe('kokodoko');
  });

  it('サービス名をエスケープして埋め込む（文字列リテラルを抜け出せない）', () => {
    expect(buildBaseFilter('x" OR resource.type="gce_instance')).toBe(
      'resource.type="cloud_run_revision" AND resource.labels.service_name="x\\" OR resource.type=\\"gce_instance"',
    );
  });
});

describe('フィルタの組み立て', () => {
  it('recent: chat.answer_generated だけ（期間なし）', () => {
    expect(buildRecentFilter('svc')).toBe(`${BASE} AND jsonPayload.event="chat.answer_generated"`);
  });

  it('noHit: ピンの項目が無いことを NOT :* で選び、since を ISO で付ける', () => {
    expect(buildNoHitFilter('svc', SINCE)).toBe(
      `${BASE} AND jsonPayload.event="chat.answer_generated" AND NOT jsonPayload.checkedSpotIds:* AND timestamp>="2026-10-07T00:00:00.000Z"`,
    );
  });

  it('noHit: 空の配列は保存されないので ="" を使わない', () => {
    expect(buildNoHitFilter('svc', SINCE)).not.toContain('checkedSpotIds=""');
  });

  it('noHit: fallbackSpotIdUsed を条件に使わない（null も「ある」と扱われ、ピンを立てた回答も外れるため）', () => {
    expect(buildNoHitFilter('svc', SINCE)).not.toContain('fallbackSpotIdUsed');
  });

  it('noHit: 選ぶ項目は、保存された該当なしの見本に無く、ピンのある見本にはある', () => {
    // フィルタが `NOT <項目>:*` で選ぶ項目名を、見本の形（保存後）と突き合わせる。
    const field = NO_PIN_FIELD.replace('jsonPayload.', '');
    expect(buildNoHitFilter('svc', SINCE)).toContain(`NOT ${NO_PIN_FIELD}:*`);
    expect(STORED_NO_HIT_WITH_FALLBACK).not.toHaveProperty(field);
    expect(STORED_NO_HIT_WITHOUT_FALLBACK).not.toHaveProperty(field);
    expect(STORED_HIT).toHaveProperty(field);
  });

  it('error: 4 種を f="v" OR ... の形で括弧に入れる（field=("v1" OR "v2") の形は使わない）', () => {
    const filter = buildErrorFilter('svc', SINCE);
    expect(filter).toBe(
      `${BASE} AND (jsonPayload.event="chat.max_tokens_truncated" OR jsonPayload.event="chat.answer_parse_failed" OR jsonPayload.event="chat.stage1_parse_failed" OR jsonPayload.event="chat.failed") AND timestamp>="2026-10-07T00:00:00.000Z"`,
    );
    expect(filter).not.toMatch(/=\(/);
  });

  it('count: chat.answer_generated と since', () => {
    expect(buildCountFilter('svc', SINCE)).toBe(
      `${BASE} AND jsonPayload.event="chat.answer_generated" AND timestamp>="2026-10-07T00:00:00.000Z"`,
    );
  });
});
