import { describe, expect, it } from 'vitest';
import { labelKey } from '@/lib/labelCatalog';
import { countSpotsByLabelKey } from '@/lib/labelUsage';

describe('countSpotsByLabelKey', () => {
  it('スポットが無ければ、どの語も数を持たない', () => {
    expect(countSpotsByLabelKey([]).size).toBe(0);
  });

  it('書き方だけが違う語をまとめ、付いているスポットの数を数える', () => {
    const counts = countSpotsByLabelKey([{ labels: ['ＶＲ', '静か'] }, { labels: ['vr'] }, { labels: [] }]);
    expect(counts.get(labelKey('VR'))).toBe(2);
    expect(counts.get(labelKey('静か'))).toBe(1);
    expect(counts.get(labelKey('トイレ'))).toBeUndefined();
  });

  it('1 つのスポットに 2 つの書き方が付いていても、1 か所と数える', () => {
    expect(countSpotsByLabelKey([{ labels: ['VR', 'ＶＲ'] }]).get(labelKey('VR'))).toBe(1);
  });
});
