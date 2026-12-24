import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest, type RawAddedLabelsRecord } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { AddedLabel } from '@/lib/labelCatalog';
import { POST } from '../route';
import { DELETE, PATCH } from './route';

// 要求を受けた「今」として、時計をこの時刻に止める。
const NOW = Date.parse('2026-12-24T03:00:00.000Z');

// 保存済みのラベル。施設タイプ別でないもの・施設タイプ別のもの・コードにも同じ語（トイレ）があるもの。
const PLAIN: AddedLabel = { id: 'plain', value: '甲', layer: 'equipment', description: '元の説明', createdAt: 1 };
const ZOO: AddedLabel = { id: 'zoo', value: '乙', layer: 'domain', domain: 'zoo', createdAt: 2 };
const IN_CODE: AddedLabel = { id: 'in_code', value: 'トイレ', layer: 'equipment', createdAt: 3 };
const DOC = { items: [PLAIN, ZOO, IN_CODE], updatedAt: 3 };

/** PATCH を呼ぶ。本文は、文字列ならそのまま、それ以外は JSON にして送る。 */
function patch(labelId: string, body: unknown) {
  const request = new NextRequest(`http://localhost/api/admin/label-catalog/${encodeURIComponent(labelId)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return PATCH(request, { params: Promise.resolve({ labelId }) });
}

/** DELETE を呼ぶ（本文なし）。 */
function remove(labelId: string) {
  const request = new NextRequest(`http://localhost/api/admin/label-catalog/${encodeURIComponent(labelId)}`, {
    method: 'DELETE',
  });
  return DELETE(request, { params: Promise.resolve({ labelId }) });
}

/** 初期の文書を入れた memory の保存先を、入口に差し込む。 */
function setup(labelCatalog: RawAddedLabelsRecord = DOC) {
  const repos = createMemoryRepositories({ labelCatalog });
  __setRepositoriesForTest(repos);
  return repos.labelCatalog;
}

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

// 直す：PATCH の決まりの各行と、断ったときに何も書かないこと。
describe('PATCH /api/admin/label-catalog/[labelId]', () => {
  // 通る要求。直した後の 1 個の全体を比べるので、消えるはずの項目が残っていないことも確かめられる。
  it.each<[string, AddedLabel, object, AddedLabel]>([
    ['ほかのタブへ移す', PLAIN, { layer: 'audience' }, { ...PLAIN, layer: 'audience' }],
    ['説明だけを直す（前後の空白は除く）', PLAIN, { description: ' 新しい説明 ' }, { ...PLAIN, description: '新しい説明' }],
    ['説明が空文字なら消す', PLAIN, { description: '' }, { id: 'plain', value: '甲', layer: 'equipment', createdAt: 1 }],
    ['説明が null なら消す', PLAIN, { description: null }, { id: 'plain', value: '甲', layer: 'equipment', createdAt: 1 }],
    [
      '施設タイプ別からほかのタブへ移すと、施設タイプは自動で消える',
      ZOO,
      { layer: 'atmosphere' },
      { id: 'zoo', value: '乙', layer: 'atmosphere', createdAt: 2 },
    ],
    [
      'ほかのタブから施設タイプ別へ、施設タイプを付けて移す',
      PLAIN,
      { layer: 'domain', domain: 'shrine' },
      { ...PLAIN, layer: 'domain', domain: 'shrine' },
    ],
    ['施設タイプだけを直す', ZOO, { domain: 'theme-park' }, { ...ZOO, domain: 'theme-park' }],
    ['知らない項目は無視する', PLAIN, { layer: 'audience', id: 'x', createdAt: 9 }, { ...PLAIN, layer: 'audience' }],
  ])('%s', async (_label, target, body, expected) => {
    const repo = setup();
    const res = await patch(target.id, body);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: true, label: expected });
    // 対象だけが、同じ位置のまま変わる。
    expect(await repo.get()).toEqual({
      items: DOC.items.map((item) => (item.id === target.id ? expected : item)),
      updatedAt: NOW,
    });
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'INFO',
        event: 'admin.label_catalog.updated',
        action: 'update',
        labelId: target.id,
        label: target.value,
        layer: expected.layer,
        // コードに入った分は数えない。
        addedCount: 2,
      }),
    ]);
  });

  // 断る要求。どれも何も書かない。
  it.each<[string, string, unknown, string]>([
    ['ほかのタブから施設タイプ別へ、施設タイプなしで移す', 'plain', { layer: 'domain' }, '施設タイプを選んで'],
    ['施設タイプ別でない完成形に施設タイプを付ける', 'plain', { domain: 'zoo' }, '施設タイプ別'],
    ['ほかのタブへ移しながら施設タイプも付ける', 'zoo', { layer: 'equipment', domain: 'zoo' }, '施設タイプ別'],
    ['施設タイプ別のまま施設タイプを空にする', 'zoo', { domain: null }, '施設タイプを選んで'],
    ['空の要求', 'plain', {}, '更新項目がありません'],
    ['知らない項目だけの要求', 'plain', { id: 'x', createdAt: 9 }, '更新項目がありません'],
    ['JSON でない本文', 'plain', '{layer', 'JSON'],
    ['オブジェクトでない本文', 'plain', '["layer"]', 'JSON'],
    ['文字列でないタブ', 'plain', { layer: 1 }, 'タブ'],
    ['決まっていない施設タイプ', 'zoo', { domain: 'museum' }, '施設タイプ'],
    ['文字列でない説明', 'plain', { description: 1 }, '説明'],
    ['名前の変更', 'plain', { value: '丙', layer: 'audience' }, '名前は変えられません'],
    ['コードに入った分を直す', 'in_code', { layer: 'audience' }, '消すことだけ'],
  ])('%s のは 400 で、何も書かない', async (_label, labelId, body, message) => {
    const repo = setup();
    const res = await patch(labelId, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining(message) });
    expect(await repo.get()).toEqual(DOC);
    expect(logs).toEqual([]);
  });

  it('項目が無いときは 404。ただし本文の誤りがあれば、そちらが先で 400', async () => {
    const repo = setup();
    const missing = await patch('none', { layer: 'audience' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ success: false, error: expect.stringContaining('見つかりません') });
    expect((await patch('none', { layer: 1 })).status).toBe(400);
    expect((await patch('none', '{layer')).status).toBe(400);
    expect(await repo.get()).toEqual(DOC);
  });
});

// 消す：コードに入った分も消せること。
describe('DELETE /api/admin/label-catalog/[labelId]', () => {
  it.each([
    ['足した分', PLAIN, 1],
    ['コードに入った分', IN_CODE, 2],
  ])('%sを消し、ほかの項目は残る', async (_label, target, addedCount) => {
    const repo = setup();
    const res = await remove(target.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: true });
    expect(await repo.get()).toEqual({ items: DOC.items.filter((item) => item !== target), updatedAt: NOW });
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'admin.label_catalog.updated',
        action: 'delete',
        labelId: target.id,
        label: target.value,
        layer: target.layer,
        addedCount,
      }),
    ]);
    // もう一度消すと、もう無い。
    expect((await remove(target.id)).status).toBe(404);
  });
});

// 直す・消すに共通の扱い。
describe.each<[string, 'update' | 'delete', (labelId: string) => Promise<Response>]>([
  ['PATCH', 'update', (labelId) => patch(labelId, { layer: 'audience' })],
  ['DELETE', 'delete', remove],
])('%s /api/admin/label-catalog/[labelId]: 番号と保存の失敗', (_method, action, call) => {
  it.each(['a/b', '..', '_x', '', 'x'.repeat(65)])('番号の形が合わない %j は、保存先に触れずに 404', async (labelId) => {
    const transact = vi.spyOn(setup(), 'transact');
    const res = await call(labelId);
    expect(res.status).toBe(404);
    // 応答は、その項目が無いときと同じ。
    expect(await res.json()).toEqual(await (await call('none')).json());
    expect(transact).toHaveBeenCalledTimes(1);
  });

  it('保存に失敗したら 500 で、内部の文言は返さずログにだけ出す', async () => {
    vi.spyOn(setup(), 'transact').mockRejectedValue(new Error('firestore down'));
    const res = await call('plain');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: expect.not.stringContaining('firestore') });
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        event: 'admin.label_catalog.update_failed',
        action,
        error: 'firestore down',
      }),
    ]);
  });

  it('崩れた項目があれば、変更を止めたことを伝えて 500。一覧は変わらない', async () => {
    const broken = { items: [PLAIN, { id: 'b' }], updatedAt: 1 };
    const repo = setup(broken);
    const res = await call('plain');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining('変更を止めました') });
    expect(await repo.get()).toEqual(broken);
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.label_catalog.update_failed', action, reason: 'invalid_item' }),
    ]);
  });
});

// サーバーが決めた番号が、そのまま直す・消すの番号として通ること。
it('足したときの応答の番号で、直して消せる', async () => {
  const repo = setup({ items: [], updatedAt: 1 });
  const added = await POST(
    new NextRequest('http://localhost/api/admin/label-catalog', {
      method: 'POST',
      body: JSON.stringify({ value: '丙', layer: 'equipment' }),
    }),
  );
  const { label } = await added.json();
  const patched = await patch(label.id, { layer: 'audience' });
  expect(await patched.json()).toEqual({ success: true, label: { ...label, layer: 'audience' } });
  expect((await remove(label.id)).status).toBe(200);
  expect(await repo.get()).toEqual({ items: [], updatedAt: NOW });
});
