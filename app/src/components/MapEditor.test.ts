import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLightweightSpots, buildStage2UserText, toHydratedSpot } from '@/lib/chat/prompts';
import type { Spot } from '@/lib/types';

// スポットの編集欄は、押して開く状態の中にあり静的な描画では出ないので、ソースの文字列で確かめる
const source = readFileSync(join(__dirname, 'MapEditor.tsx'), 'utf8');
// 「説明」欄の注記（見出しの label から入力欄の textarea まで）
const noteStart = source.indexOf('>説明</label>');
const descriptionNote = source.slice(noteStart, source.indexOf('<textarea', noteStart));

const spot: Spot = {
  id: 's1',
  areaId: 'a1',
  name: 'カフェ',
  labels: ['カフェ'],
  description: '朝 8 時から開いている静かな店',
  position: { x: 0.2, y: 0.4 },
  createdAt: 0,
};

describe('スポットの説明欄の注記', () => {
  // 注記が述べる事実が、実際の AI への入力の作り方と合っていること
  describe('注記の根拠（AI への入力）', () => {
    it('場所を探す段階（候補を選ぶ入力）に説明文は入らない', () => {
      const [light] = buildLightweightSpots([spot], undefined);
      expect(Object.keys(light).sort()).toEqual(['id', 'labels', 'name']);
      expect(JSON.stringify(light)).not.toContain(spot.description);
    });

    it('答えの文を作る段階に説明文が入る', () => {
      const text = buildStage2UserText([toHydratedSpot(spot, undefined)], [], false, 'カフェはどこ？', 'ja');
      expect(text).toContain(spot.description);
    });
  });

  it('答えの文の材料として使い、場所を探すときには使われないと書いてある', () => {
    expect(descriptionNote).toContain('答えの文を作るときの材料として使います');
    expect(descriptionNote).toContain('場所を探すとき（候補に挙げるとき）には使われない');
    expect(descriptionNote).toContain('名前かラベルに入れてください');
  });

  // 説明文が案内するスポットを決める手がかりになるという、実際とは違う書き方が残っていない
  it('案内するスポットを決める手がかりになるとは書かない', () => {
    expect(descriptionNote).not.toContain('どれを案内するかを決める');
    expect(descriptionNote).not.toContain('手がかり');
    expect(descriptionNote).not.toContain('ニュアンス');
  });
});
