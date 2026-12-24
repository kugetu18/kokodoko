import { describe, expect, it } from 'vitest';
import type { AnchorPoint, Area, KnowledgeDoc, Spot } from '@/lib/types';
import type { KnowledgeIndexRecord } from '@/lib/search/types';
import { createMemoryRepositories } from './memory';
import { NotFoundError } from './types';

const area = (id: string, createdAt: number, extra: Partial<Area> = {}): Area => ({
  id,
  name: `エリア ${id}`,
  createdAt,
  ...extra,
});

const spot = (id: string, areaId: string, createdAt: number, extra: Partial<Spot> = {}): Spot => ({
  id,
  areaId,
  name: `スポット ${id}`,
  labels: [],
  description: '',
  position: { x: 0.1, y: 0.2 },
  createdAt,
  ...extra,
});

const anchor = (id: string, areaId: string, createdAt: number): AnchorPoint => ({
  id,
  areaId,
  label: `アンカー ${id}`,
  position: { x: 0.3, y: 0.4 },
  createdAt,
});

const knowledge = (
  id: string,
  areaId: string,
  createdAt: number,
  extra: Partial<KnowledgeDoc> = {},
): KnowledgeDoc => ({
  id,
  title: `ナレッジ ${id}`,
  gcsPath: `knowledge/${areaId}/${id}.txt`,
  areaId,
  syncStatus: 'pending',
  createdAt,
  ...extra,
});

describe('並び順', () => {
  it('Area / Spot / AnchorPoint は createdAt 昇順、同値なら id 昇順', async () => {
    const repos = createMemoryRepositories({
      areas: [area('b', 5), area('c', 1), area('a', 5)],
      spots: [spot('s3', 'x', 9), spot('s1', 'x', 9), spot('s2', 'x', 2)],
      anchorPoints: [anchor('n2', 'x', 4), anchor('n1', 'x', 4), anchor('n0', 'x', 8)],
    });
    expect((await repos.areas.list()).map((a) => a.id)).toEqual(['c', 'a', 'b']);
    expect((await repos.spots.list()).map((s) => s.id)).toEqual(['s2', 's1', 's3']);
    expect((await repos.anchorPoints.list()).map((a) => a.id)).toEqual(['n1', 'n2', 'n0']);
  });

  it('KnowledgeDoc は createdAt 降順、同値なら id 昇順', async () => {
    const repos = createMemoryRepositories({
      knowledgeDocs: [
        knowledge('k2', '_global', 5),
        knowledge('k1', '_global', 5),
        knowledge('k3', '_global', 9),
        knowledge('k0', '_global', 1),
      ],
    });
    expect((await repos.knowledgeDocs.list()).map((k) => k.id)).toEqual(['k3', 'k1', 'k2', 'k0']);
  });

  it('createdAt を持たないレコードは 0 として先頭に並ぶ（orderBy で除外されない）', async () => {
    const repos = createMemoryRepositories({
      areas: [area('a', 3)],
      // 欠損データを直接投入する（型に反するのでキャスト）
      knowledgeDocs: [],
    });
    await repos.areas.save({ id: 'old', name: 'old' } as unknown as Area);
    expect((await repos.areas.list()).map((a) => a.id)).toEqual(['old', 'a']);
  });

  it('list({ areaId }) は該当エリアだけを返し、areaId 未指定なら全件', async () => {
    const repos = createMemoryRepositories({
      spots: [spot('s1', 'a1', 1), spot('s2', 'a2', 2), spot('s3', 'a1', 3)],
      anchorPoints: [anchor('n1', 'a1', 1), anchor('n2', 'a2', 2)],
      knowledgeDocs: [knowledge('k1', 'a1', 1), knowledge('k2', '_global', 2)],
    });
    expect((await repos.spots.list({ areaId: 'a1' })).map((s) => s.id)).toEqual(['s1', 's3']);
    expect((await repos.spots.list({})).map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect((await repos.anchorPoints.list({ areaId: 'a2' })).map((a) => a.id)).toEqual(['n2']);
    expect((await repos.knowledgeDocs.list({ areaId: '_global' })).map((k) => k.id)).toEqual(['k2']);
  });
});

describe('get / save / normalize', () => {
  it('存在しなければ null', async () => {
    const repos = createMemoryRepositories();
    expect(await repos.areas.get('nope')).toBeNull();
    expect(await repos.spots.get('nope')).toBeNull();
    expect(await repos.anchorPoints.get('nope')).toBeNull();
    expect(await repos.knowledgeDocs.get('nope')).toBeNull();
  });

  it('save は同じ id を丸ごと置き換える', async () => {
    const repos = createMemoryRepositories({
      spots: [spot('s1', 'a1', 1, { url: 'https://example.com', labels: ['x'] })],
    });
    await repos.spots.save(spot('s1', 'a1', 2, { name: '新しい' }));
    const got = await repos.spots.get('s1');
    expect(got?.name).toBe('新しい');
    expect(got?.url).toBeUndefined();
    expect(got?.labels).toEqual([]);
    expect(await repos.spots.list()).toHaveLength(1);
  });

  it('読み出しは normalize 済み（Area は spotsRevision: 0 が付く、空白の fallback は落ちる）', async () => {
    const repos = createMemoryRepositories({
      areas: [area('a1', 1, { fallbackMessage: '   ', fallbackSpotId: ' sp ' })],
    });
    const got = await repos.areas.get('a1');
    expect(got?.spotsRevision).toBe(0);
    expect(got?.fallbackMessage).toBeUndefined();
    expect(got?.fallbackSpotId).toBe('sp');
    expect((await repos.areas.list())[0].spotsRevision).toBe(0);
  });

  it('KnowledgeDoc は areaId の欠けたレガシーレコードを _global に補完して返す', async () => {
    const repos = createMemoryRepositories({
      knowledgeDocs: [{ id: 'k1', title: 't', gcsPath: 'p', createdAt: 1 }],
    });
    expect((await repos.knowledgeDocs.get('k1'))?.areaId).toBe('_global');
  });

  it('save は undefined のキーを保存しない', async () => {
    const repos = createMemoryRepositories();
    await repos.areas.save(area('a1', 1, { mapImagePath: undefined }));
    const raw = repos.dump().areas.a1;
    expect(raw.name).toBe('エリア a1');
    expect('mapImagePath' in raw).toBe(false);
  });

  it('dump は 4 コレクションの生レコードの複製を返す（書き換えても保存値に影響しない）', async () => {
    const repos = createMemoryRepositories({
      areas: [area('a1', 1)],
      spots: [spot('s1', 'a1', 1, { labels: ['a'] })],
      knowledgeDocs: [knowledge('k1', 'a1', 1)],
    });
    const dumped = repos.dump();
    expect(Object.keys(dumped.areas)).toEqual(['a1']);
    expect(Object.keys(dumped.spots)).toEqual(['s1']);
    expect(dumped.anchorPoints).toEqual({});
    expect(Object.keys(dumped.knowledgeDocs)).toEqual(['k1']);
    (dumped.spots.s1.labels as string[]).push('mutated');
    delete dumped.areas.a1.name;
    expect(repos.dump().spots.s1.labels).toEqual(['a']);
    expect(repos.dump().areas.a1.name).toBe('エリア a1');
  });

  it('返り値を書き換えても保存値に影響しない', async () => {
    const repos = createMemoryRepositories({ spots: [spot('s1', 'a1', 1, { labels: ['a'] })] });
    const first = await repos.spots.get('s1');
    first!.labels.push('mutated');
    first!.position.x = 0.99;
    const second = await repos.spots.get('s1');
    expect(second?.labels).toEqual(['a']);
    expect(second?.position.x).toBe(0.1);
  });

  it('seed の元オブジェクトを書き換えても保存値に影響しない', async () => {
    const seedSpot = spot('s1', 'a1', 1);
    const repos = createMemoryRepositories({ spots: [seedSpot] });
    seedSpot.name = 'mutated';
    expect((await repos.spots.get('s1'))?.name).toBe('スポット s1');
  });
});

describe('update（null = フィールド削除）', () => {
  it('Area: null で削除、省略で据え置き、値で上書き。更新後の値を返す', async () => {
    const repos = createMemoryRepositories({
      areas: [
        area('a1', 1, {
          mapImagePath: 'areas/a1.png',
          mapAspectRatio: 1.5,
          fallbackMessage: 'msg',
          fallbackSpotId: 'sp',
          domain: 'zoo',
          spotLabelDefault: 'hide',
        }),
      ],
    });
    const updated = await repos.areas.update('a1', {
      name: '改名',
      fallbackMessage: null,
      fallbackSpotId: null,
      domain: null,
      spotLabelDefault: null,
      mapAspectRatio: undefined,
    });
    expect(updated.name).toBe('改名');
    expect(updated.fallbackMessage).toBeUndefined();
    expect(updated.fallbackSpotId).toBeUndefined();
    expect(updated.domain).toBeUndefined();
    expect(updated.spotLabelDefault).toBeUndefined();
    expect(updated.mapImagePath).toBe('areas/a1.png');
    expect(updated.mapAspectRatio).toBe(1.5);
    expect(await repos.areas.get('a1')).toEqual(updated);
    // normalize を通さない生レコードで、キーが本当に消えていることを確認する
    const raw = repos.dump().areas.a1;
    for (const key of ['fallbackMessage', 'fallbackSpotId', 'domain', 'spotLabelDefault']) {
      expect(key in raw).toBe(false);
    }
    expect(raw.name).toBe('改名');
    expect(raw.mapImagePath).toBe('areas/a1.png');
    expect(raw.mapAspectRatio).toBe(1.5);
  });

  it('Spot: url / imagePath / labelVisibility を null で削除する', async () => {
    const repos = createMemoryRepositories({
      spots: [
        spot('s1', 'a1', 1, {
          url: 'https://example.com',
          imagePath: 'spots/s1.png',
          labelVisibility: 'hide',
        }),
      ],
    });
    const updated = await repos.spots.update('s1', {
      url: null,
      imagePath: null,
      labelVisibility: null,
      labels: ['新ラベル'],
    });
    expect(updated.url).toBeUndefined();
    expect(updated.imagePath).toBeUndefined();
    expect(updated.labelVisibility).toBeUndefined();
    expect(updated.labels).toEqual(['新ラベル']);
    const raw = repos.dump().spots.s1;
    for (const key of ['url', 'imagePath', 'labelVisibility']) {
      expect(key in raw).toBe(false);
    }
    expect(raw.labels).toEqual(['新ラベル']);
  });

  it('KnowledgeDoc: syncedAt / syncError を null で削除する', async () => {
    const repos = createMemoryRepositories({
      knowledgeDocs: [knowledge('k1', 'a1', 1, { syncStatus: 'failed', syncedAt: 5, syncError: 'e' })],
    });
    const updated = await repos.knowledgeDocs.update('k1', {
      syncStatus: 'synced',
      syncedAt: null,
      syncError: null,
    });
    expect(updated.syncStatus).toBe('synced');
    expect('syncedAt' in updated).toBe(false);
    expect('syncError' in updated).toBe(false);
  });

  it('KnowledgeDoc: 同期済みの反映（merge 相当）は他のフィールドを保つ', async () => {
    const repos = createMemoryRepositories({ knowledgeDocs: [knowledge('k1', 'a1', 1)] });
    const updated = await repos.knowledgeDocs.update('k1', { syncStatus: 'synced', syncedAt: 99 });
    expect(updated).toMatchObject({ id: 'k1', title: 'ナレッジ k1', syncStatus: 'synced', syncedAt: 99 });
  });

  it('空の Patch は何も変えず現在値を返す', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1', 1)] });
    expect((await repos.areas.update('a1', {})).name).toBe('エリア a1');
  });
});

describe('NotFoundError', () => {
  it('存在しない id への update は NotFoundError（entity / id を持つ）', async () => {
    const repos = createMemoryRepositories();
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => repos.areas.update('x', { name: 'n' }), 'area'],
      [() => repos.spots.update('x', { name: 'n' }), 'spot'],
      [() => repos.knowledgeDocs.update('x', { title: 't' }), 'knowledgeDoc'],
      [() => repos.areas.incrementSpotsRevision('x'), 'area'],
    ];
    for (const [fn, entity] of cases) {
      const err = await fn().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(NotFoundError);
      expect(err).toMatchObject({ entity, id: 'x' });
    }
  });

  it('delete は存在しなくても例外にしない', async () => {
    const repos = createMemoryRepositories();
    await expect(repos.spots.delete('x')).resolves.toBeUndefined();
    await expect(repos.anchorPoints.delete('x')).resolves.toBeUndefined();
    await expect(repos.knowledgeDocs.delete('x')).resolves.toBeUndefined();
  });

  it('delete したら get は null になる', async () => {
    const repos = createMemoryRepositories({
      spots: [spot('s1', 'a1', 1)],
      anchorPoints: [anchor('n1', 'a1', 1)],
      knowledgeDocs: [knowledge('k1', 'a1', 1)],
    });
    await repos.spots.delete('s1');
    await repos.anchorPoints.delete('n1');
    await repos.knowledgeDocs.delete('k1');
    expect(await repos.spots.get('s1')).toBeNull();
    expect(await repos.anchorPoints.get('n1')).toBeNull();
    expect(await repos.knowledgeDocs.get('k1')).toBeNull();
  });
});

describe('incrementSpotsRevision', () => {
  it('+1 ずつ増える（未設定は 0 から）', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1', 1), area('a2', 1, { spotsRevision: 4 })] });
    await repos.areas.incrementSpotsRevision('a1');
    await repos.areas.incrementSpotsRevision('a1');
    await repos.areas.incrementSpotsRevision('a2');
    expect((await repos.areas.get('a1'))?.spotsRevision).toBe(2);
    expect((await repos.areas.get('a2'))?.spotsRevision).toBe(5);
  });
});

describe('deleteCascade', () => {
  const seed = () =>
    createMemoryRepositories({
      areas: [area('a1', 1), area('a2', 2)],
      spots: [spot('s1', 'a1', 1), spot('s2', 'a1', 2), spot('s3', 'a2', 3)],
      anchorPoints: [anchor('n1', 'a1', 1), anchor('n2', 'a2', 2)],
      knowledgeDocs: [knowledge('k1', 'a1', 1)],
    });

  it('エリアと配下の spots / anchorPoints を消し、件数を返す', async () => {
    const repos = seed();
    expect(await repos.areas.deleteCascade('a1')).toEqual({ spots: 2, anchorPoints: 1 });
    expect(await repos.areas.get('a1')).toBeNull();
    expect(await repos.spots.list({ areaId: 'a1' })).toEqual([]);
    expect(await repos.anchorPoints.list({ areaId: 'a1' })).toEqual([]);
  });

  it('他エリアのデータは消さない', async () => {
    const repos = seed();
    await repos.areas.deleteCascade('a1');
    expect((await repos.areas.list()).map((a) => a.id)).toEqual(['a2']);
    expect((await repos.spots.list()).map((s) => s.id)).toEqual(['s3']);
    expect((await repos.anchorPoints.list()).map((a) => a.id)).toEqual(['n2']);
  });

  it('knowledgeDocs は対象外（現状の挙動どおり消さない）', async () => {
    const repos = seed();
    await repos.areas.deleteCascade('a1');
    expect((await repos.knowledgeDocs.list()).map((k) => k.id)).toEqual(['k1']);
  });

  it('エリアが存在しなくても例外にしない（0 件）', async () => {
    const repos = seed();
    expect(await repos.areas.deleteCascade('nope')).toEqual({ spots: 0, anchorPoints: 0 });
    expect(await repos.areas.list()).toHaveLength(2);
  });
});

describe('KnowledgeDoc の areaId の補完', () => {
  it('areaId が欠けた生レコードは、読み出し時に _global へ補完される', async () => {
    const repos = createMemoryRepositories({
      knowledgeDocs: [
        { id: 'no-area', title: 't', gcsPath: 'p', createdAt: 1 },
        knowledge('k1', 'a1', 2),
      ],
    });
    expect((await repos.knowledgeDocs.get('no-area'))?.areaId).toBe('_global');
    expect((await repos.knowledgeDocs.get('k1'))?.areaId).toBe('a1');
    // 保存されている生の形は書き換えない
    expect('areaId' in repos.dump().knowledgeDocs['no-area']).toBe(false);
  });
});

const indexRecord = (
  docId: string,
  areaId: string,
  extra: Partial<KnowledgeIndexRecord> = {},
): KnowledgeIndexRecord => ({
  docId,
  areaId,
  sourceKey: `knowledge/${areaId}/${docId}.txt`,
  text: `本文 ${docId}`,
  contentHash: `hash-${docId}`,
  updatedAt: 1,
  ...extra,
});

describe('knowledgeIndex', () => {
  it('save → get / listAll の往復（embedding あり・なし）', async () => {
    const repos = createMemoryRepositories();
    const withVec = indexRecord('d1', 'a1', { embedding: { model: 'm', dims: 2, vector: [0.1, 0.2] } });
    const without = indexRecord('d2', 'a1');
    await repos.knowledgeIndex.save(withVec);
    await repos.knowledgeIndex.save(without);
    expect(await repos.knowledgeIndex.get('d1')).toEqual(withVec);
    const got = await repos.knowledgeIndex.get('d2');
    expect(got).toEqual(without);
    expect('embedding' in (got ?? {})).toBe(false);
    expect(await repos.knowledgeIndex.get('none')).toBeNull();
    expect((await repos.knowledgeIndex.listAll()).map((r) => r.docId).sort()).toEqual(['d1', 'd2']);
  });

  it('embedding: undefined で保存しても、キーとして残らない', async () => {
    const repos = createMemoryRepositories();
    await repos.knowledgeIndex.save(indexRecord('d1', 'a1', { embedding: undefined }));
    expect('embedding' in ((await repos.knowledgeIndex.get('d1')) ?? {})).toBe(false);
  });

  it('save は置き換え（merge しない）', async () => {
    const repos = createMemoryRepositories({
      knowledgeIndex: [indexRecord('d1', 'a1', { embedding: { model: 'm', dims: 1, vector: [1] } })],
    });
    await repos.knowledgeIndex.save(indexRecord('d1', 'a1', { text: '新' }));
    const got = await repos.knowledgeIndex.get('d1');
    expect(got?.text).toBe('新');
    expect(got?.embedding).toBeUndefined();
  });

  it('listByAreas は指定エリアだけ返し、空配列なら空', async () => {
    const repos = createMemoryRepositories({
      knowledgeIndex: [indexRecord('d1', 'a1'), indexRecord('d2', 'a2'), indexRecord('d3', '_global')],
    });
    const got = await repos.knowledgeIndex.listByAreas(['a1', '_global']);
    expect(got.map((r) => r.docId).sort()).toEqual(['d1', 'd3']);
    expect(await repos.knowledgeIndex.listByAreas([])).toEqual([]);
  });

  it('findBySourceKeys は sourceKey 一致だけ返す（件数が多くても）', async () => {
    const many = Array.from({ length: 70 }, (_, i) => indexRecord(`d${i}`, 'a1'));
    const repos = createMemoryRepositories({ knowledgeIndex: many });
    const keys = many.map((r) => r.sourceKey);
    expect(await repos.knowledgeIndex.findBySourceKeys(keys)).toHaveLength(70);
    expect((await repos.knowledgeIndex.findBySourceKeys([keys[3], 'nope'])).map((r) => r.docId)).toEqual(['d3']);
    expect(await repos.knowledgeIndex.findBySourceKeys([])).toEqual([]);
  });

  it('delete は対象だけ消し、無い id は成功', async () => {
    const repos = createMemoryRepositories({ knowledgeIndex: [indexRecord('d1', 'a1'), indexRecord('d2', 'a1')] });
    await repos.knowledgeIndex.delete('d1');
    await repos.knowledgeIndex.delete('missing');
    expect((await repos.knowledgeIndex.listAll()).map((r) => r.docId)).toEqual(['d2']);
  });

  it('getRevisions は未登録を 0、bumpRevision は +1', async () => {
    const repos = createMemoryRepositories();
    expect(await repos.knowledgeIndex.getRevisions(['a1', '_global'])).toEqual({ a1: 0, _global: 0 });
    await repos.knowledgeIndex.bumpRevision('a1');
    await repos.knowledgeIndex.bumpRevision('a1');
    expect(await repos.knowledgeIndex.getRevisions(['a1', '_global'])).toEqual({ a1: 2, _global: 0 });
    expect(await repos.knowledgeIndex.getRevisions([])).toEqual({});
  });

  it('返り値を書き換えても保存値に影響しない', async () => {
    const repos = createMemoryRepositories({
      knowledgeIndex: [indexRecord('d1', 'a1', { embedding: { model: 'm', dims: 1, vector: [1] } })],
    });
    const got = await repos.knowledgeIndex.listAll();
    got[0].text = 'mutated';
    got[0].embedding?.vector.push(9);
    const again = await repos.knowledgeIndex.get('d1');
    expect(again?.text).toBe('本文 d1');
    expect(again?.embedding?.vector).toEqual([1]);
  });
});

// チャットの切り替えの文書の memory 実装だけの性質（初期データの扱い）。
describe('chatControl', () => {
  it('初期データは複製して持つ（渡した後に書き換えても保存値は変わらない）', async () => {
    // 初期データを渡してから、元のオブジェクトを書き換える。
    const seed: Record<string, unknown> = { enabledUntil: 10, usageCount: 1 };
    const repos = createMemoryRepositories({ chatControl: seed });
    seed.usageCount = 99;
    expect(await repos.chatControl.get()).toEqual({ enabledUntil: 10, usageCount: 1 });
  });

  it('初期データを省略すると文書なし', async () => {
    expect(await createMemoryRepositories().chatControl.get()).toBeNull();
  });

  it('来館者の文書の初期データも複製して持ち、dumpVisitorUsage は複製を返す', () => {
    // 初期データを渡してから、元のオブジェクトと dump の戻り値を書き換える。
    const doc: Record<string, unknown> = { usageDate: '2026-12-11', usageCount: 1 };
    const repos = createMemoryRepositories({ visitorUsage: { v1: doc } });
    doc.usageCount = 99;
    const dumped = repos.dumpVisitorUsage();
    dumped.v1.usageCount = 98;
    expect(repos.dumpVisitorUsage()).toEqual({ v1: { usageDate: '2026-12-11', usageCount: 1 } });
    expect(createMemoryRepositories().dumpVisitorUsage()).toEqual({});
  });
});

// 足した定番のラベルの文書の memory 実装だけの性質（初期データの扱い）。
describe('labelCatalog', () => {
  it('初期データは複製して持ち（渡した後に書き換えても保存値は変わらない）、省略すると文書なし', async () => {
    const seed = { items: [{ id: 'a' }], updatedAt: 1 };
    const repos = createMemoryRepositories({ labelCatalog: seed });
    seed.items[0].id = '書き換え';
    expect(await repos.labelCatalog.get()).toEqual({ items: [{ id: 'a' }], updatedAt: 1 });
    expect(await createMemoryRepositories().labelCatalog.get()).toBeNull();
  });
});

describe('id の無いレコード', () => {
  const MESSAGE = 'memory repository: record has no id';

  it.each([
    ['id が無いレコード', { name: 'エリア', createdAt: 1 } as unknown as Area],
    ['id が空文字のレコード', area('', 1)],
    ['id が数値のレコード', { ...area('a1', 1), id: 1 } as unknown as Area],
  ])('%sの初期データは例外', (_label, record) => {
    expect(() => createMemoryRepositories({ areas: [record] })).toThrow(MESSAGE);
  });

  it('id が空のレコードは save でも例外にし、何も保存しない', async () => {
    const repos = createMemoryRepositories();
    await expect(repos.areas.save(area('', 1))).rejects.toThrow(MESSAGE);
    expect(await repos.areas.list()).toEqual([]);
  });
});
