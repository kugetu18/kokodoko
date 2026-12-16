import { describe, expect, it } from 'vitest';
import {
  formatDateTime,
  noHitAreaHref,
  resolveAreaName,
  truncateUserMessage,
} from '@/components/admin/operations/lib';

describe('formatDateTime', () => {
  it('UTC を JST（+9 時間）に変換して MM/DD HH:mm で返す', () => {
    expect(formatDateTime(new Date('2026-05-26T03:04:00Z'))).toBe('05/26 12:04');
  });

  it('UTC の日付またぎで JST では翌日になる', () => {
    expect(formatDateTime(new Date('2026-05-26T15:30:00Z'))).toBe('05/27 00:30');
  });

  it('月末の日付またぎで翌月 1 日になる', () => {
    expect(formatDateTime(new Date('2026-05-31T20:00:00Z'))).toBe('06/01 05:00');
  });

  it('年末の日付またぎで翌年 1 月 1 日になる', () => {
    expect(formatDateTime(new Date('2026-12-31T16:00:00Z'))).toBe('01/01 01:00');
  });

  it('月・日・時・分を 2 桁に 0 埋めする', () => {
    expect(formatDateTime(new Date('2026-01-02T00:05:00Z'))).toBe('01/02 09:05');
  });

  it('JST 0 時は「00」で表示され「24」にならない', () => {
    expect(formatDateTime(new Date('2026-05-26T15:00:00Z'))).toBe('05/27 00:00');
  });

  it('JST 23:59 はそのまま 23:59 を返す', () => {
    expect(formatDateTime(new Date('2026-05-26T14:59:00Z'))).toBe('05/26 23:59');
  });
});

describe('truncateUserMessage', () => {
  it('60 文字ちょうどの文字列はそのまま返す', () => {
    const text = 'あ'.repeat(60);
    expect(truncateUserMessage(text)).toBe(text);
  });

  it('61 文字の文字列は先頭 60 文字に「…」を付けて返す', () => {
    expect(truncateUserMessage('あ'.repeat(61))).toBe(`${'あ'.repeat(60)}…`);
  });

  it('undefined は空文字を返す', () => {
    expect(truncateUserMessage(undefined)).toBe('');
  });

  it('空文字は空文字を返す', () => {
    expect(truncateUserMessage('')).toBe('');
  });
});

describe('resolveAreaName', () => {
  const areaNameMap = new Map([['area_1', '本殿エリア']]);

  it('マップに存在する areaId はエリア名を返す', () => {
    expect(resolveAreaName('area_1', areaNameMap)).toBe('本殿エリア');
  });

  it('マップに存在しない areaId は「不明」を返す', () => {
    expect(resolveAreaName('area_x', areaNameMap)).toBe('不明');
  });

  it('areaId が undefined のとき「不明」を返す', () => {
    expect(resolveAreaName(undefined, areaNameMap)).toBe('不明');
  });
});

describe('noHitAreaHref', () => {
  const names = new Map([['area_1', '動物園']]);

  it('エリアの一覧にある areaId は、編集画面のスポットの節への URL', () => {
    expect(noHitAreaHref('area_1', names)).toBe('/admin/areas/area_1#spots');
  });

  it('エリアの一覧に無い areaId は null', () => {
    expect(noHitAreaHref('ghost', names)).toBeNull();
  });

  it('areaId が無い・空文字なら null', () => {
    expect(noHitAreaHref(undefined, names)).toBeNull();
    expect(noHitAreaHref('', names)).toBeNull();
  });

  it('リンクを付けない条件は、エリア名が「不明」になる条件と一致する', () => {
    for (const id of ['area_1', 'ghost', undefined, '']) {
      expect(noHitAreaHref(id, names) === null).toBe(resolveAreaName(id, names) === '不明');
    }
  });
});
