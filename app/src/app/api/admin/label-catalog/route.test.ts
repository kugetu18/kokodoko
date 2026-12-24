import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ADDED_LABELS, MAX_LABEL_CHARS, MAX_LABEL_DESCRIPTION_CHARS } from '@/lib/adminLimits';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest, type RawAddedLabelsRecord } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { POST } from './route';

// 要求を受けた「今」として、時計をこの時刻に止める。
const NOW = Date.parse('2026-12-24T03:00:00.000Z');

/** 本文の文字列をそのまま付けた POST の要求を作る（JSON でない本文の試験にも使う）。 */
function postRaw(rawBody: string): NextRequest {
  return new NextRequest('http://localhost/api/admin/label-catalog', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody,
  });
}

/** 値を JSON にして付けた POST の要求を作る。 */
const post = (body: unknown): NextRequest => postRaw(JSON.stringify(body));

/** 初期の文書を入れた memory の保存先を、入口に差し込む。 */
function setup(labelCatalog?: RawAddedLabelsRecord) {
  const repos = createMemoryRepositories({ labelCatalog });
  __setRepositoriesForTest(repos);
  return repos.labelCatalog;
}

/** 保存済みのラベル 1 個。 */
const stored = (id: string, value: string) => ({ id, value, layer: 'equipment', createdAt: 1 });
/** n 個の、互いに違う語のラベルを持つ文書。 */
const docOfMany = (n: number) => ({
  items: Array.from({ length: n }, (_, i) => stored(`label_${i}`, `足した語${i}`)),
  updatedAt: 1,
});

// ログの出力先を差し替えて中身を集める。時計を止める。
let logs: Array<Record<string, unknown>>;
beforeEach(() => {
  logs = captureLogs();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

// 差し込んだ保存先と時計を元に戻す。
afterEach(() => {
  __setRepositoriesForTest(null);
  vi.useRealTimers();
});

// 正しい要求：保存される値と、応答・ログ。
describe('POST /api/admin/label-catalog: 足す', () => {
  it('足したラベルを番号つきで返し、保存してログに残す', async () => {
    const repo = setup();
    const res = await POST(post({ value: ' ＶＲ体験 ', layer: 'domain', domain: 'zoo', description: ' 説明 ' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    // 前後の空白だけを除き、文字は入力したまま。
    const label = {
      id: expect.stringMatching(/^label_[a-z0-9]+$/),
      value: 'ＶＲ体験',
      layer: 'domain',
      domain: 'zoo',
      description: '説明',
      createdAt: NOW,
    };
    const body = await res.json();
    expect(body).toEqual({ success: true, label });
    expect(await repo.get()).toEqual({ items: [body.label], updatedAt: NOW });
    // ログの項目は、これだけ（管理者のメールアドレスなどは入れない）。
    expect(logs).toEqual([
      {
        severity: 'INFO',
        message: 'admin.label_catalog.updated',
        event: 'admin.label_catalog.updated',
        action: 'add',
        labelId: body.label.id,
        label: 'ＶＲ体験',
        layer: 'domain',
        addedCount: 1,
      },
    ]);
  });

  it('任意の項目と知らない項目：null と空の説明は無いのと同じで、番号や日時は本文から受け取らない', async () => {
    const repo = setup();
    const res = await POST(
      post({ value: '甲', layer: 'audience', domain: null, description: ' ', id: 'mine', createdAt: 5, extra: 1 }),
    );
    expect(res.status).toBe(200);
    const { label } = await res.json();
    expect(label).toEqual({ id: expect.not.stringMatching(/^mine$/), value: '甲', layer: 'audience', createdAt: NOW });
    expect((await repo.get())?.items).toEqual([label]);
  });

  it('名前と説明は、上限ちょうどまで足せる', async () => {
    setup();
    const res = await POST(
      post({
        value: 'あ'.repeat(MAX_LABEL_CHARS),
        layer: 'equipment',
        description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS),
      }),
    );
    expect(res.status).toBe(200);
  });

  it('個数は上限ちょうどまで足せて、次の 1 つは 400', async () => {
    const repo = setup(docOfMany(MAX_ADDED_LABELS - 1));
    expect((await POST(post({ value: '甲', layer: 'equipment' }))).status).toBe(200);
    const res = await POST(post({ value: '乙', layer: 'equipment' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining(`${MAX_ADDED_LABELS} 個`) });
    expect((await repo.get())?.items).toHaveLength(MAX_ADDED_LABELS);
  });

  it('コードに入った分は、上限の個数に数えない', async () => {
    // 「トイレ」はコードの一覧にもある語。それを含めて、ちょうど上限の個数がある。
    const doc = docOfMany(MAX_ADDED_LABELS - 1);
    setup({ ...doc, items: [...doc.items, stored('in_code', 'トイレ')] });
    expect((await POST(post({ value: '甲', layer: 'equipment' }))).status).toBe(200);
  });
});

// 不正な入力：何も書かずに 400。
describe('POST /api/admin/label-catalog: 不正な入力', () => {
  // 本文はそのまま送る文字列で書く（JSON として読めないものも含めるため）。
  it.each<[string, string, string]>([
    ['JSON でない本文', '{value', 'JSON'],
    ['空の本文', '', 'JSON'],
    ['null', 'null', 'JSON'],
    ['配列', '[]', 'JSON'],
    ['名前なし', '{"layer":"equipment"}', '名前を入力'],
    ['空白だけの名前', '{"value":"  ","layer":"equipment"}', '名前を入力'],
    ['文字列でない名前', '{"value":1,"layer":"equipment"}', '文字列'],
    ['長すぎる名前', JSON.stringify({ value: 'あ'.repeat(MAX_LABEL_CHARS + 1), layer: 'equipment' }), `${MAX_LABEL_CHARS} 文字`],
    ['改行を含む名前', '{"value":"甲\\n乙","layer":"equipment"}', '改行'],
    ['制御文字を含む名前', '{"value":"甲\\u0007乙","layer":"equipment"}', '制御文字'],
    ['タブなし', '{"value":"甲"}', 'タブ'],
    ['決まっていないタブ', '{"value":"甲","layer":"other"}', 'タブ'],
    ['施設タイプ別で施設タイプなし', '{"value":"甲","layer":"domain"}', '施設タイプを選んで'],
    ['決まっていない施設タイプ', '{"value":"甲","layer":"domain","domain":"museum"}', '施設タイプは'],
    ['ほかのタブに施設タイプ', '{"value":"甲","layer":"equipment","domain":"zoo"}', '施設タイプ別'],
    ['文字列でない説明', '{"value":"甲","layer":"equipment","description":1}', '説明'],
    [
      '長すぎる説明',
      JSON.stringify({ value: '甲', layer: 'equipment', description: 'い'.repeat(MAX_LABEL_DESCRIPTION_CHARS + 1) }),
      `${MAX_LABEL_DESCRIPTION_CHARS} 文字`,
    ],
  ])('%s は 400 で、何も書かない', async (_label, rawBody, message) => {
    const repo = setup();
    const res = await POST(postRaw(rawBody));
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining(message) });
    expect(await repo.get()).toBeNull();
    expect(logs).toEqual([]);
  });

  it.each([
    ['コードの分', 'ａｔｍ', '「ATM」'],
    ['足した分', 'VR', '「ｖｒ」'],
  ])('%sと同じ語（書き方だけが違う）は、すでにある語を示して 400', async (_label, value, existing) => {
    const before = { items: [stored('a', 'ｖｒ')], updatedAt: 1 };
    const repo = setup(before);
    const res = await POST(post({ value, layer: 'equipment' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining(existing) });
    expect(await repo.get()).toEqual(before);
  });
});

// 保存の失敗：500 で、内部の文言は返さずログにだけ出す。
describe('POST /api/admin/label-catalog: 保存の失敗', () => {
  it.each<[string, unknown]>([
    ['Error', new Error('firestore down')],
    ['Error 以外', 'plain failure'],
  ])('transact が投げたら 500（%s）', async (_label, thrown) => {
    vi.spyOn(setup(), 'transact').mockRejectedValue(thrown);
    const res = await POST(post({ value: '甲', layer: 'equipment' }));
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      success: false,
      error: '定番のラベルの変更を保存できませんでした。時間をおいてもう一度試してください。',
    });
    expect(logs).toEqual([
      {
        severity: 'ERROR',
        message: 'admin.label_catalog.update_failed',
        event: 'admin.label_catalog.update_failed',
        action: 'add',
        error: thrown instanceof Error ? thrown.message : thrown,
      },
    ]);
  });

  it.each<[string, RawAddedLabelsRecord, string]>([
    ['崩れた項目がある', { items: [stored('a', '甲'), { id: 'b' }], updatedAt: 1 }, 'invalid_item'],
    ['一覧が配列でない', { items: 'x', updatedAt: 1 }, 'items_not_array'],
  ])('%s ときは、変更を止めたことを伝えて 500。一覧は変わらず、理由をログに残す', async (_label, broken, reason) => {
    const repo = setup(broken);
    const res = await POST(post({ value: '丙', layer: 'equipment' }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: expect.stringContaining('保存されている一覧に読めない項目があるため、変更を止めました'),
    });
    // 崩れた所の詳しい中身は、応答に入れない。
    expect(body.error).not.toMatch(/items|invalid/);
    expect(await repo.get()).toEqual(broken);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'admin.label_catalog.update_failed', action: 'add', reason }),
    ]);
  });
});
