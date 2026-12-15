import { describe, expect, it } from 'vitest';
import {
  buildBaseFilter,
  buildCountFilter,
  buildErrorFilter,
  buildNoHitFilter,
  buildRecentFilter,
  escapeFilterValue,
  parseEntry,
  parseErrorEntry,
} from './cloudLoggingParse';

const SINCE = new Date('2026-10-07T00:00:00.000Z');
const BASE = 'resource.type="cloud_run_revision" AND resource.labels.service_name="svc"';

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

  it('checkedSpotIds は文字列以外の要素を除き、配列でなければ無し', () => {
    expect(parseEntry({ jsonPayload: { checkedSpotIds: ['a', 1, null, 'b'] } }).checkedSpotIds).toEqual(['a', 'b']);
    expect(parseEntry({ jsonPayload: { checkedSpotIds: [] } }).checkedSpotIds).toEqual([]);
    expect(parseEntry({ jsonPayload: { checkedSpotIds: 'a' } })).not.toHaveProperty('checkedSpotIds');
  });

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

  it('noHit: 空配列は ="" で、fallback 未使用は NOT :* で表し、since を ISO で付ける', () => {
    expect(buildNoHitFilter('svc', SINCE)).toBe(
      `${BASE} AND jsonPayload.event="chat.answer_generated" AND jsonPayload.checkedSpotIds="" AND NOT jsonPayload.fallbackSpotIdUsed:* AND timestamp>="2026-10-07T00:00:00.000Z"`,
    );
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
