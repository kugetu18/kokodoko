/**
 * データ保存の共通試験。
 *
 * 同じ試験群を、テスト用の実装（memory）と本番用の実装（Firestore。偽の DB を渡す）の両方に当てて、
 * memory が Firestore 実装と同じふるまいをすることを固定する。約束の範囲は data/types.ts と search/types.ts
 * のコメントが定めるもの（見つからないとき null、並び順、save は丸ごと置き換え、null による削除、
 * NotFoundError、deleteCascade の範囲、delete は冪等、戻り値の書き換えが保存値に
 * 影響しない）。
 *
 * 偽の DB で確かめられるのは「アダプタの変換」（null → 削除、NOT_FOUND → NotFoundError、並べ替え、絞り込み、
 * 連鎖削除の範囲など）で、本物の Firestore のふるまいそのものではない。
 *
 * 偽の DB のトランザクションは、本物の読み書きのトランザクションを次のように単純にしたもの（本物と違いうる）:
 *   - tx.get で読んだ文書を、確定か失敗まで「待たせる鍵」で押さえ、同じ文書の他のトランザクションを順番に並べる。
 *     本物は競合したとき片方を ABORTED にしてやり直させることがあるが、ここでは待たせるだけで、やり直しは起こさない
 *     （やり直しの試験は firestoreRepositories.test.ts で、わざと失敗させて行う）。
 *   - 書き込みは確定までためておき、確定でまとめて反映する。書いた後に読むと、本物と同じく失敗させる。
 *
 * 共通試験に入れないもの（実装間で既に差が分かっているため）:
 *   - KnowledgeIndexStore で embedding が undefined のときのキーの有無（search/testing の実装だけキーを残す）。
 *     そのためキーの有無を厳密に比べる照合（toStrictEqual や 'embedding' in）はしない。
 *   - 入れ子の undefined（memory は受け付け、Firestore は拒否する）。
 *   - deleteCascade の 500 件の上限（memory は再現しない）。
 *   - id に "/" を含む場合（Firestore はパスとして解釈する）。
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import type { KnowledgeIndexRecord, KnowledgeIndexStore } from '@/lib/search/types';
import { createMemoryKnowledgeIndexStore } from '@/lib/search/testing/memoryKnowledgeIndexStore';
import { MAX_ADDED_LABELS } from '@/lib/adminLimits';
import { tryAdmitChat } from '@/lib/chatControl/operations';
import type { AddedLabel } from '@/lib/labelCatalog';
import {
  addCatalogLabel,
  BrokenLabelCatalogError,
  removeCatalogLabel,
  updateCatalogLabel,
} from '@/lib/labelCatalogOperations';
import type { AnchorPoint, Area, KnowledgeDoc, Spot } from '@/lib/types';
import { createFirestoreRepositories } from './firestoreRepositories';
import { createMemoryRepositories } from './memory';
import {
  NotFoundError,
  type ChatControlRecord,
  type ChatControlRepository,
  type LabelCatalogRepository,
  type RawAddedLabelsRecord,
  type RawChatControlRecord,
  type RawVisitorUsageRecord,
  type VisitorUsageTarget,
  type Repositories,
} from './types';

// ---------------------------------------------------------------------------
// 共通の型と補助
// ---------------------------------------------------------------------------

// 生データの出入り口で扱うコレクション名と、保存されている生のレコードの形（正規化前なので型は緩い）。
type RawCollection = 'areas' | 'spots' | 'anchorPoints' | 'knowledgeDocs';
type RawRecord = Record<string, unknown>;

/** 試験ごとに新しい状態で作る、実装と生データの出入り口。 */
interface RepositoriesHarness {
  repos: Repositories;
  /** 保存されている生の形を返す（正規化前）。無ければ undefined。 */
  raw(collection: RawCollection, id: string): RawRecord | undefined;
  /** 正規化前の生データをそのまま置く。data.id は id と同じにする。 */
  putRaw(collection: RawCollection, id: string, data: RawRecord): Promise<void>;
}

/** reject された理由を返す。成功したときは undefined を返し、後続の expect が失敗する。 */
async function caught(promise: Promise<unknown>): Promise<unknown> {
  // reject されたときだけ catch に入り、その理由を返す。
  try {
    await promise;
  } catch (err) {
    return err;
  }
  // reject されなかった場合。呼び出し側の expect で失敗させる。
  return undefined;
}

/** 並び順の比較用に、レコードの id だけを取り出す。 */
const ids = (items: ReadonlyArray<{ id: string }>): string[] => items.map((i) => i.id);

/** 生データの存在を確かめたうえで、そのキー一覧を返す（キーが無いことの確認に使う）。 */
function keysOf(raw: RawRecord | undefined): string[] {
  // 生データが存在しなければ、キーの確認に進む前にここで失敗させる。
  expect(raw).toBeDefined();
  return Object.keys(raw ?? {});
}

/** 必須項目だけを持つエリア。任意項目は extra で足す（上書きもできる）。 */
const makeArea = (id: string, extra: Partial<Area> = {}): Area => ({
  id,
  name: `エリア ${id}`,
  createdAt: 100,
  ...extra,
});

/** 読み出し時の正規化で spotsRevision が 0 で補われた形。 */
const readArea = (area: Area): Area => ({ ...area, spotsRevision: area.spotsRevision ?? 0 });

/** 必須項目を持つスポット。url などの任意項目は extra で足す（上書きもできる）。 */
const makeSpot = (id: string, areaId: string, extra: Partial<Spot> = {}): Spot => ({
  id,
  areaId,
  name: `スポット ${id}`,
  labels: ['ラベル1', 'ラベル2'],
  description: `説明 ${id}`,
  position: { x: 0.25, y: 0.75 },
  createdAt: 100,
  ...extra,
});

/** 必須項目を持つ設置場所。extra で上書きできる。 */
const makeAnchor = (id: string, areaId: string, extra: Partial<AnchorPoint> = {}): AnchorPoint => ({
  id,
  areaId,
  label: `設置場所 ${id}`,
  position: { x: 0.5, y: 0.5 },
  createdAt: 100,
  ...extra,
});

/** 必須項目を持つ文書。既定は同期前（pending）で、gcsPath は areaId と id から決まる。 */
const makeDoc = (id: string, areaId: string, extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id,
  title: `文書 ${id}`,
  gcsPath: `knowledge/${areaId}/${id}.txt`,
  areaId,
  syncStatus: 'pending',
  createdAt: 100,
  ...extra,
});

/** 必須項目を持つ索引レコード。embedding は既定では付けず、sourceKey は文書の gcsPath と同じ形にする。 */
const makeIndexRecord = (
  docId: string,
  areaId: string,
  extra: Partial<KnowledgeIndexRecord> = {},
): KnowledgeIndexRecord => ({
  docId,
  areaId,
  sourceKey: `knowledge/${areaId}/${docId}.txt`,
  text: `本文 ${docId}`,
  contentHash: `hash-${docId}`,
  updatedAt: 10,
  ...extra,
});

// ---------------------------------------------------------------------------
// Repositories の共通試験
// ---------------------------------------------------------------------------

/** Repositories の 4 つのコレクションの共通試験を、setup が返す実装に対して登録する。 */
export function describeRepositoriesContract(label: string, setup: () => RepositoriesHarness): void {
  // 実装ごとに 1 つの describe を作る。label で memory と Firestore（偽の DB）を見分ける。
  describe(`Repositories の共通試験: ${label}`, () => {
    // 試験ごとに新しい状態を作る。
    let h: RepositoriesHarness;
    // setup は呼ぶたびに空の実装を返すので、前の試験の保存内容は引き継がれない。
    beforeEach(() => {
      h = setup();
    });

    // エリア。更新（null による削除を含む）、改訂番号の加算、配下を含む連鎖削除を確かめる。
    describe('areas', () => {
      it('見つからないときは null', async () => {
        // 存在しない id は例外にせず null を返す。
        expect(await h.repos.areas.get('none')).toBeNull();
      });

      it('save した値を get / list で読み戻せる（保存したフィールドはそのまま、spotsRevision は未設定なら 0）', async () => {
        // 任意項目をすべて持つエリアと、必須項目だけのエリアを用意する。
        const full = makeArea('a1', {
          mapImagePath: 'areas/a1.png',
          mapAspectRatio: 1.5,
          fallbackMessage: '受付へどうぞ',
          fallbackSpotId: 's1',
          domain: 'zoo',
          spotLabelDefault: 'hide',
          spotsRevision: 3,
        });
        const minimal = makeArea('a2');
        await h.repos.areas.save(full);
        await h.repos.areas.save(minimal);
        // 任意項目はそのまま戻り、最小のエリアは spotsRevision が 0 で補われる。
        expect(await h.repos.areas.get('a1')).toEqual(full);
        expect(await h.repos.areas.get('a2')).toEqual(readArea(minimal));
        // list は createdAt が同じ（100）なので id 昇順になり、a1 が先に並ぶ。
        expect(await h.repos.areas.list()).toEqual([full, readArea(minimal)]);
      });

      it('読み出しは正規化される（空白だけの文言・未知の domain・show の既定値は落ちる）', async () => {
        // 正規化の対象になる値（空白だけの文言、未知の domain、既定値と同じ show）を含む生データを置く。
        await h.putRaw('areas', 'a1', {
          id: 'a1',
          name: 'x',
          fallbackMessage: '   ',
          domain: 'unknown',
          spotLabelDefault: 'show',
          createdAt: 5,
        });
        // 読み出しではそれらが落ち、spotsRevision が 0 で補われる。
        const expected = { id: 'a1', name: 'x', spotsRevision: 0, createdAt: 5 };
        // get と list の両方で同じ結果になる。
        expect(await h.repos.areas.get('a1')).toEqual(expected);
        expect(await h.repos.areas.list()).toEqual([expected]);
      });

      it('list は createdAt 昇順で、同じ値なら id 昇順（保存順や id 順の逆でも並べ替える）', async () => {
        // 並べ替えが保存順や id 順に頼らないよう、createdAt も id も入り組んだ順で保存する。
        await h.repos.areas.save(makeArea('c', { createdAt: 30 }));
        await h.repos.areas.save(makeArea('a', { createdAt: 10 }));
        await h.repos.areas.save(makeArea('x2', { createdAt: 20 }));
        await h.repos.areas.save(makeArea('x1', { createdAt: 20 }));
        // createdAt の昇順で、同じ 20 の x1 / x2 は id 昇順。
        expect(ids(await h.repos.areas.list())).toEqual(['a', 'x1', 'x2', 'c']);
      });

      it('list は createdAt が無いものを 0 として並べる', async () => {
        // createdAt が無い b0 と、明示的に 0 の a0 を生データで置く。
        await h.repos.areas.save(makeArea('y', { createdAt: 5 }));
        await h.putRaw('areas', 'b0', { id: 'b0', name: 'b0' });
        await h.putRaw('areas', 'a0', { id: 'a0', name: 'a0', createdAt: 0 });
        // 未設定は 0 扱いで a0 と同じ値になり id 昇順。5 の y より前に来る。
        expect(ids(await h.repos.areas.list())).toEqual(['a0', 'b0', 'y']);
      });

      it('save は丸ごと置き換え（前の値にあって新しい値に無いフィールドは残らない）', async () => {
        // 任意項目を付けた状態で保存してから、それらを持たない値で保存し直す。
        await h.repos.areas.save(
          makeArea('a1', { mapImagePath: 'areas/a1.png', fallbackMessage: '旧', spotsRevision: 4 }),
        );
        await h.repos.areas.save(makeArea('a1', { name: '新' }));
        // 読み出した値に旧い項目が残らない（spotsRevision は未設定になり、読み出しで 0 に補われる）。
        expect(await h.repos.areas.get('a1')).toEqual({ id: 'a1', name: '新', spotsRevision: 0, createdAt: 100 });
        // 正規化を通さない生データで、旧い項目のキーが残っていないことを確かめる。
        const keys = keysOf(h.raw('areas', 'a1'));
        expect(keys).not.toContain('mapImagePath');
        expect(keys).not.toContain('fallbackMessage');
        expect(keys).not.toContain('spotsRevision');
      });

      it('save は値が undefined のキーを保存しない', async () => {
        // undefined を値に持つキーを含めて保存する。
        await h.repos.areas.save(makeArea('a1', { mapImagePath: undefined, domain: undefined }));
        // 生データには undefined だったキーが無く、値のあるキーは保存されている。
        const keys = keysOf(h.raw('areas', 'a1'));
        expect(keys).not.toContain('mapImagePath');
        expect(keys).not.toContain('domain');
        expect(keys).toContain('name');
      });

      it('update は null を渡したフィールドを消し、省略した（または undefined の）フィールドは据え置く', async () => {
        // 任意項目をすべて持つエリアを用意する。
        await h.repos.areas.save(
          makeArea('a1', {
            mapImagePath: 'areas/a1.png',
            mapAspectRatio: 2,
            fallbackMessage: '案内',
            fallbackSpotId: 's1',
            domain: 'shrine',
            spotLabelDefault: 'hide',
            spotsRevision: 2,
          }),
        );
        // null を渡した項目は削除、undefined の fallbackSpotId は指定なしとして据え置く。
        const updated = await h.repos.areas.update('a1', {
          mapImagePath: null,
          fallbackMessage: null,
          domain: null,
          spotLabelDefault: null,
          fallbackSpotId: undefined,
        });
        // 削除されなかった項目（mapAspectRatio / fallbackSpotId / spotsRevision）だけが残った形。
        const expected: Area = {
          id: 'a1',
          name: 'エリア a1',
          mapAspectRatio: 2,
          fallbackSpotId: 's1',
          spotsRevision: 2,
          createdAt: 100,
        };
        // 戻り値と、保存後に読み直した値の両方が期待値と一致する。
        expect(updated).toEqual(expected);
        expect(await h.repos.areas.get('a1')).toEqual(expected);
        // 生データでも、null を渡したキーが消え、undefined を渡したキーは残っている。
        const keys = keysOf(h.raw('areas', 'a1'));
        for (const removed of ['mapImagePath', 'fallbackMessage', 'domain', 'spotLabelDefault']) {
          expect(keys).not.toContain(removed);
        }
        expect(keys).toContain('fallbackSpotId');
      });

      it('update は指定した値で上書きして、更新後の値を返す', async () => {
        await h.repos.areas.save(makeArea('a1', { mapAspectRatio: 2 }));
        // 指定した項目だけを上書きする。
        const updated = await h.repos.areas.update('a1', { name: '新しい名前', mapAspectRatio: 0.5 });
        // 戻り値は更新後の全体で、読み直した値と一致する。
        expect(updated).toEqual(readArea(makeArea('a1', { name: '新しい名前', mapAspectRatio: 0.5 })));
        expect(await h.repos.areas.get('a1')).toEqual(updated);
      });

      it('update は空の変更内容でも、存在する対象なら現在の値を返す', async () => {
        await h.repos.areas.save(makeArea('a1', { fallbackMessage: '案内' }));
        // 空の変更内容でも例外にならず、保存済みの現在の値が返る。
        expect(await h.repos.areas.update('a1', {})).toEqual(
          readArea(makeArea('a1', { fallbackMessage: '案内' })),
        );
      });

      it('対象が無い update は NotFoundError（空の変更内容でも同じ。entity と id を持つ）', async () => {
        // 変更内容ありの update。
        const withPatch = await caught(h.repos.areas.update('none', { name: 'x' }));
        // NotFoundError で、どの対象が無かったか（entity と id）が分かる。
        expect(withPatch).toBeInstanceOf(NotFoundError);
        expect(withPatch).toMatchObject({ entity: 'area', id: 'none' });
        // 空の変更内容の update。変更が空だと書き込みを省く実装でも、対象が無ければ失敗しなければならない。
        const emptyPatch = await caught(h.repos.areas.update('none', {}));
        // 空の変更内容でも、同じ NotFoundError になる。
        expect(emptyPatch).toBeInstanceOf(NotFoundError);
        expect(emptyPatch).toMatchObject({ entity: 'area', id: 'none' });
        // 失敗した update が、対象を作ってしまっていない。
        expect(await h.repos.areas.get('none')).toBeNull();
      });

      it('incrementSpotsRevision は +1 する（未設定は 1 になり、他のフィールドは変わらない）', async () => {
        // spotsRevision が未設定の生データを置く（旧データ）。
        await h.putRaw('areas', 'a1', { id: 'a1', name: 'x', createdAt: 5 });
        // 未設定（旧データ）に対する 1 回目の加算。
        await h.repos.areas.incrementSpotsRevision('a1');
        // 未設定は 0 とみなして加算するので 1 になり、他のフィールドは変わらない。
        expect(await h.repos.areas.get('a1')).toEqual({ id: 'a1', name: 'x', spotsRevision: 1, createdAt: 5 });
        // さらに 2 回加算する。
        await h.repos.areas.incrementSpotsRevision('a1');
        await h.repos.areas.incrementSpotsRevision('a1');
        // 読み出した値と生データの両方が 3 になる。
        expect((await h.repos.areas.get('a1'))?.spotsRevision).toBe(3);
        expect(h.raw('areas', 'a1')?.spotsRevision).toBe(3);
      });

      it('incrementSpotsRevision は他のエリアの値を変えない', async () => {
        // 改訂番号の違う 2 つのエリアを用意する。
        await h.repos.areas.save(makeArea('a1', { spotsRevision: 1 }));
        await h.repos.areas.save(makeArea('a2', { spotsRevision: 7 }));
        await h.repos.areas.incrementSpotsRevision('a1');
        // 対象の a1 だけが 1 から 2 になり、a2 は 7 のまま。
        expect((await h.repos.areas.get('a1'))?.spotsRevision).toBe(2);
        expect((await h.repos.areas.get('a2'))?.spotsRevision).toBe(7);
      });

      it('対象が無い incrementSpotsRevision は NotFoundError（entity と id を持つ）で、対象を作らない', async () => {
        // 存在しないエリアを指定する。
        const err = await caught(h.repos.areas.incrementSpotsRevision('none'));
        // NotFoundError で失敗し、加算の途中でエリアを作ってしまわない。
        expect(err).toBeInstanceOf(NotFoundError);
        expect(err).toMatchObject({ entity: 'area', id: 'none' });
        expect(await h.repos.areas.get('none')).toBeNull();
      });

      it('戻り値を書き換えても保存されている値は変わらない（get / list / update）', async () => {
        await h.repos.areas.save(makeArea('a1', { fallbackMessage: '案内' }));
        // 取得経路ごと（get / list / update）に、戻り値のオブジェクトを書き換える。
        const got = await h.repos.areas.get('a1');
        // null のままだと書き換えが行われず試験の意味が無くなるので、先に存在を確かめる。
        expect(got).not.toBeNull();
        if (got) got.name = '書き換え';
        const listed = await h.repos.areas.list();
        listed[0].name = '書き換え';
        const updated = await h.repos.areas.update('a1', {});
        updated.name = '書き換え';
        // 書き換えは保存されている値にも、生データにも届かない。
        expect((await h.repos.areas.get('a1'))?.name).toBe('エリア a1');
        expect(h.raw('areas', 'a1')?.name).toBe('エリア a1');
      });

      it('save に渡した値を後から書き換えても保存されている値は変わらない', async () => {
        // 保存したあとで、渡した側のオブジェクトを書き換える。
        const input = makeArea('a1', { name: '元' });
        await h.repos.areas.save(input);
        input.name = '書き換え';
        // 保存されているのは、渡した時点の値のまま。
        expect((await h.repos.areas.get('a1'))?.name).toBe('元');
      });

      it('deleteCascade は対象エリアとその配下だけを消し、件数を返す。他のエリアと knowledgeDocs は消さない', async () => {
        // a1 と a2 のそれぞれに、スポット・設置場所・文書を用意する（k1 は a1 の文書）。
        await h.repos.areas.save(makeArea('a1'));
        await h.repos.areas.save(makeArea('a2'));
        await h.repos.spots.save(makeSpot('s1', 'a1'));
        await h.repos.spots.save(makeSpot('s2', 'a1'));
        await h.repos.spots.save(makeSpot('s3', 'a2'));
        await h.repos.anchorPoints.save(makeAnchor('n1', 'a1'));
        await h.repos.anchorPoints.save(makeAnchor('n2', 'a2'));
        await h.repos.anchorPoints.save(makeAnchor('n3', 'a2'));
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1'));
        await h.repos.knowledgeDocs.save(makeDoc('k2', 'a2'));

        // a1 配下のスポット 2 件と設置場所 1 件が消え、その件数が返る。
        expect(await h.repos.areas.deleteCascade('a1')).toEqual({ spots: 2, anchorPoints: 1 });

        // a1 とその配下は読み出せなくなる。
        expect(await h.repos.areas.get('a1')).toBeNull();
        expect(await h.repos.spots.list({ areaId: 'a1' })).toEqual([]);
        expect(await h.repos.anchorPoints.list({ areaId: 'a1' })).toEqual([]);
        // a2 のエリア・スポット・設置場所は残る。
        expect(ids(await h.repos.areas.list())).toEqual(['a2']);
        expect(ids(await h.repos.spots.list())).toEqual(['s3']);
        expect(ids(await h.repos.anchorPoints.list())).toEqual(['n2', 'n3']);
        // 消したエリアの areaId を持つ文書も含め、knowledgeDocs は対象外。
        expect(ids(await h.repos.knowledgeDocs.list())).toEqual(['k1', 'k2']);
      });

      it('deleteCascade は配下が無いエリアも消し、件数は 0', async () => {
        await h.repos.areas.save(makeArea('a1'));
        // 配下が無くても失敗せず、件数は 0。エリア自体は消える。
        expect(await h.repos.areas.deleteCascade('a1')).toEqual({ spots: 0, anchorPoints: 0 });
        expect(await h.repos.areas.get('a1')).toBeNull();
      });

      it('deleteCascade はエリアが無くても例外にせず、areaId が一致する配下だけを消す', async () => {
        // エリア本体は保存せず、配下だけを置く（エリアが既に無い状態を作る）。
        await h.repos.spots.save(makeSpot('s1', 'gone'));
        await h.repos.spots.save(makeSpot('s2', 'a2'));
        await h.repos.anchorPoints.save(makeAnchor('n1', 'gone'));
        // 本体が無くても、areaId が一致する配下だけが消えて件数が返る。
        expect(await h.repos.areas.deleteCascade('gone')).toEqual({ spots: 1, anchorPoints: 1 });
        // 一度も存在しなかった id でも例外にならず、件数は 0。
        expect(await h.repos.areas.deleteCascade('never-existed')).toEqual({ spots: 0, anchorPoints: 0 });
        // 別エリアのスポット s2 は残り、設置場所は全部消えている。
        expect(ids(await h.repos.spots.list())).toEqual(['s2']);
        expect(await h.repos.anchorPoints.list()).toEqual([]);
      });
    });

    // スポット。areaId での絞り込み、入れ子の値の複製を確かめる。
    describe('spots', () => {
      it('見つからないときは null', async () => {
        // 存在しない id は例外にせず null を返す。
        expect(await h.repos.spots.get('none')).toBeNull();
      });

      it('save した値を get で読み戻せる', async () => {
        // url・imagePath・labelVisibility を持つスポットを用意する。
        const full = makeSpot('s1', 'a1', {
          url: 'https://example.com/s1',
          imagePath: 'spots/s1.png',
          labelVisibility: 'hide',
        });
        await h.repos.spots.save(full);
        // 任意項目も含めて、保存した値がそのまま戻る。
        expect(await h.repos.spots.get('s1')).toEqual(full);
      });

      it('読み出しは正規化される（ラベルの前後空白・空・重複、inherit、不正な url）', async () => {
        // 正規化の対象になる値（前後に空白のあるラベル、空、重複、inherit、危険な url）を含む生データを置く。
        await h.putRaw('spots', 's1', {
          id: 's1',
          areaId: 'a1',
          name: 'x',
          labels: [' 売店 ', '売店', '', '休憩所'],
          description: 'd',
          position: { x: 0, y: 1 },
          url: 'javascript:alert(1)',
          labelVisibility: 'inherit',
          createdAt: 5,
        });
        // 読み出しではラベルが整形され（前後の空白・空・重複を除く）、inherit と javascript: の url が落ちる。
        const expected: Spot = {
          id: 's1',
          areaId: 'a1',
          name: 'x',
          labels: ['売店', '休憩所'],
          description: 'd',
          position: { x: 0, y: 1 },
          createdAt: 5,
        };
        // get と list の両方で同じ結果になる。
        expect(await h.repos.spots.get('s1')).toEqual(expected);
        expect(await h.repos.spots.list()).toEqual([expected]);
      });

      it('list は createdAt 昇順で、同じ値なら id 昇順', async () => {
        // 並べ替えが保存順や id 順に頼らないよう、createdAt も id も入り組んだ順で保存する。
        await h.repos.spots.save(makeSpot('c', 'a1', { createdAt: 30 }));
        await h.repos.spots.save(makeSpot('a', 'a1', { createdAt: 10 }));
        await h.repos.spots.save(makeSpot('x2', 'a1', { createdAt: 20 }));
        await h.repos.spots.save(makeSpot('x1', 'a1', { createdAt: 20 }));
        // 同じ 20 の x1 / x2 は id 昇順。
        expect(ids(await h.repos.spots.list())).toEqual(['a', 'x1', 'x2', 'c']);
      });

      it('list は createdAt が無いものを 0 として並べる', async () => {
        // createdAt が無い b0 と、明示的に 0 の a0 を生データで置く。
        await h.repos.spots.save(makeSpot('y', 'a1', { createdAt: 5 }));
        await h.putRaw('spots', 'b0', { id: 'b0', areaId: 'a1', name: 'b0' });
        await h.putRaw('spots', 'a0', { id: 'a0', areaId: 'a1', name: 'a0', createdAt: 0 });
        // 未設定は 0 扱いで a0 と同じ値になり id 昇順。5 の y より前に来る。
        expect(ids(await h.repos.spots.list())).toEqual(['a0', 'b0', 'y']);
      });

      it('list は areaId で絞り込める（絞り込み後も並び順は同じ。該当なしは空）', async () => {
        // 2 つのエリアにまたがって、createdAt が降順になる順で保存する。
        await h.repos.spots.save(makeSpot('s3', 'a1', { createdAt: 3 }));
        await h.repos.spots.save(makeSpot('s2', 'a2', { createdAt: 2 }));
        await h.repos.spots.save(makeSpot('s1', 'a1', { createdAt: 1 }));
        // 絞り込み後も createdAt 昇順で、他のエリアのスポットは含まれない。
        expect(ids(await h.repos.spots.list({ areaId: 'a1' }))).toEqual(['s1', 's3']);
        expect(ids(await h.repos.spots.list({ areaId: 'a2' }))).toEqual(['s2']);
        // 該当するスポットが無いエリアは空配列。
        expect(await h.repos.spots.list({ areaId: 'none' })).toEqual([]);
        // 空のフィルタと引数なしは、絞り込みなしで全件を返す。
        expect(ids(await h.repos.spots.list({}))).toEqual(['s1', 's2', 's3']);
        expect(ids(await h.repos.spots.list())).toEqual(['s1', 's2', 's3']);
      });

      it('save は丸ごと置き換え（前の値にあって新しい値に無いフィールドは残らない）', async () => {
        // 任意項目を付けた状態で保存してから、それらを持たない値で保存し直す。
        await h.repos.spots.save(
          makeSpot('s1', 'a1', { url: 'https://example.com', imagePath: 'spots/s1.png', labelVisibility: 'show' }),
        );
        await h.repos.spots.save(makeSpot('s1', 'a1', { name: '新' }));
        // 読み出した値に旧い項目が残らない。
        expect(await h.repos.spots.get('s1')).toEqual(makeSpot('s1', 'a1', { name: '新' }));
        // 正規化を通さない生データでも、置き換えで消えた項目のキーが無い。
        const keys = keysOf(h.raw('spots', 's1'));
        for (const removed of ['url', 'imagePath', 'labelVisibility']) {
          expect(keys).not.toContain(removed);
        }
      });

      it('save は値が undefined のキーを保存しない', async () => {
        // undefined を値に持つキーを含めて保存する。
        await h.repos.spots.save(makeSpot('s1', 'a1', { url: undefined, imagePath: undefined }));
        // 生データには undefined だったキーが無く、値のあるキーは保存されている。
        const keys = keysOf(h.raw('spots', 's1'));
        expect(keys).not.toContain('url');
        expect(keys).not.toContain('imagePath');
        expect(keys).toContain('labels');
      });

      it('update は null を渡したフィールドを消し、省略したフィールドは据え置く', async () => {
        // 任意項目をすべて持つスポットを用意する。
        await h.repos.spots.save(
          makeSpot('s1', 'a1', {
            url: 'https://example.com',
            imagePath: 'spots/s1.png',
            labelVisibility: 'hide',
          }),
        );
        // null を渡した項目だけを消す。name などは省略したので据え置かれる。
        const updated = await h.repos.spots.update('s1', {
          url: null,
          imagePath: null,
          labelVisibility: null,
        });
        // 戻り値も読み直した値も、任意項目を持たない元の形になる。
        expect(updated).toEqual(makeSpot('s1', 'a1'));
        expect(await h.repos.spots.get('s1')).toEqual(makeSpot('s1', 'a1'));
        // 生データでも、null を渡したキーが消えている。
        const keys = keysOf(h.raw('spots', 's1'));
        for (const removed of ['url', 'imagePath', 'labelVisibility']) {
          expect(keys).not.toContain(removed);
        }
      });

      it('update は指定した値で上書きし、省略したフィールドは据え置く（position は丸ごと置き換わる）', async () => {
        // url と labelVisibility を持つスポットを用意する。
        await h.repos.spots.save(makeSpot('s1', 'a1', { url: 'https://example.com', labelVisibility: 'show' }));
        // position は x / y の一部ではなく丸ごと渡す。imagePath の undefined は指定なしとして扱われる。
        const updated = await h.repos.spots.update('s1', {
          name: '新',
          labels: ['新ラベル'],
          description: '',
          position: { x: 0, y: 1 },
          labelVisibility: 'hide',
          imagePath: undefined,
        });
        // 指定した項目は上書きされ、省略した url は残る。
        const expected = makeSpot('s1', 'a1', {
          name: '新',
          labels: ['新ラベル'],
          description: '',
          position: { x: 0, y: 1 },
          url: 'https://example.com',
          labelVisibility: 'hide',
        });
        // 戻り値と読み直した値が一致する。
        expect(updated).toEqual(expected);
        expect(await h.repos.spots.get('s1')).toEqual(expected);
      });

      it('update は空の変更内容でも、存在する対象なら現在の値を返す', async () => {
        await h.repos.spots.save(makeSpot('s1', 'a1'));
        // 空の変更内容でも例外にならず、保存済みの現在の値が返る。
        expect(await h.repos.spots.update('s1', {})).toEqual(makeSpot('s1', 'a1'));
      });

      it('対象が無い update は NotFoundError（空の変更内容でも同じ。entity と id を持つ）', async () => {
        // 変更内容ありの update。
        const withPatch = await caught(h.repos.spots.update('none', { name: 'x' }));
        // NotFoundError で、どの対象が無かったか（entity と id）が分かる。
        expect(withPatch).toBeInstanceOf(NotFoundError);
        expect(withPatch).toMatchObject({ entity: 'spot', id: 'none' });
        // 空の変更内容の update。変更が空だと書き込みを省く実装でも、対象が無ければ失敗しなければならない。
        const emptyPatch = await caught(h.repos.spots.update('none', {}));
        // 空の変更内容でも、同じ NotFoundError になる。
        expect(emptyPatch).toBeInstanceOf(NotFoundError);
        expect(emptyPatch).toMatchObject({ entity: 'spot', id: 'none' });
        // 失敗した update が、対象を作ってしまっていない。
        expect(await h.repos.spots.get('none')).toBeNull();
      });

      it('delete は対象だけを消し、対象が無くても失敗しない', async () => {
        // 2 件保存して、s1 だけを削除する。
        await h.repos.spots.save(makeSpot('s1', 'a1'));
        await h.repos.spots.save(makeSpot('s2', 'a1'));
        // s1 を 2 回と、一度も保存していない id を削除しても、どれも失敗しない。
        await h.repos.spots.delete('s1');
        await h.repos.spots.delete('s1');
        await h.repos.spots.delete('never-existed');
        // s1 だけが消え、s2 は残る。
        expect(await h.repos.spots.get('s1')).toBeNull();
        expect(ids(await h.repos.spots.list())).toEqual(['s2']);
      });

      it('戻り値と save に渡した値を書き換えても、保存されている値は変わらない', async () => {
        // 保存したあとで、渡した側の入れ子の値（labels / position）を書き換える。
        const input = makeSpot('s1', 'a1');
        await h.repos.spots.save(input);
        input.labels.push('渡した側で追加');
        input.position.x = 0.99;
        const got = await h.repos.spots.get('s1');
        // 取得した値は、書き換え前の値のまま。
        expect(got).toEqual(makeSpot('s1', 'a1'));
        // 取得した値の入れ子の値を書き換える。
        got?.labels.push('戻り値で追加');
        if (got) got.position.y = 0.99;
        // list と update の戻り値の配列も書き換える。
        const listed = await h.repos.spots.list();
        listed[0].labels.length = 0;
        const updated = await h.repos.spots.update('s1', {});
        updated.labels.length = 0;
        // どの書き換えも保存されている値に届かない。
        expect(await h.repos.spots.get('s1')).toEqual(makeSpot('s1', 'a1'));
      });
    });

    // 設置場所。任意項目が無いので、並び順・絞り込み・置き換え・複製を確かめる。
    describe('anchorPoints', () => {
      it('見つからないときは null', async () => {
        // 存在しない id は例外にせず null を返す。
        expect(await h.repos.anchorPoints.get('none')).toBeNull();
      });

      it('save した値を get で読み戻せる', async () => {
        await h.repos.anchorPoints.save(makeAnchor('n1', 'a1'));
        // 任意項目が無いので、保存した値がそのまま戻る。
        expect(await h.repos.anchorPoints.get('n1')).toEqual(makeAnchor('n1', 'a1'));
      });

      it('list は createdAt 昇順で、同じ値なら id 昇順', async () => {
        // 並べ替えが保存順や id 順に頼らないよう、createdAt も id も入り組んだ順で保存する。
        await h.repos.anchorPoints.save(makeAnchor('c', 'a1', { createdAt: 30 }));
        await h.repos.anchorPoints.save(makeAnchor('a', 'a1', { createdAt: 10 }));
        await h.repos.anchorPoints.save(makeAnchor('x2', 'a1', { createdAt: 20 }));
        await h.repos.anchorPoints.save(makeAnchor('x1', 'a1', { createdAt: 20 }));
        // 同じ 20 の x1 / x2 は id 昇順。
        expect(ids(await h.repos.anchorPoints.list())).toEqual(['a', 'x1', 'x2', 'c']);
      });

      it('list は createdAt が無いものを 0 として並べる', async () => {
        // createdAt が無い b0 と、明示的に 0 の a0 を生データで置く。
        await h.repos.anchorPoints.save(makeAnchor('y', 'a1', { createdAt: 5 }));
        await h.putRaw('anchorPoints', 'b0', { id: 'b0', areaId: 'a1', label: 'b0' });
        await h.putRaw('anchorPoints', 'a0', { id: 'a0', areaId: 'a1', label: 'a0', createdAt: 0 });
        // 未設定は 0 扱いで a0 と同じ値になり id 昇順。5 の y より前に来る。
        expect(ids(await h.repos.anchorPoints.list())).toEqual(['a0', 'b0', 'y']);
      });

      it('list は areaId で絞り込める（該当なしは空）', async () => {
        // 2 つのエリアにまたがって、createdAt が降順になる順で保存する。
        await h.repos.anchorPoints.save(makeAnchor('n3', 'a1', { createdAt: 3 }));
        await h.repos.anchorPoints.save(makeAnchor('n2', 'a2', { createdAt: 2 }));
        await h.repos.anchorPoints.save(makeAnchor('n1', 'a1', { createdAt: 1 }));
        // 絞り込み後も createdAt 昇順で、他のエリアの設置場所は含まれない。
        expect(ids(await h.repos.anchorPoints.list({ areaId: 'a1' }))).toEqual(['n1', 'n3']);
        // 該当する設置場所が無いエリアは空配列。
        expect(await h.repos.anchorPoints.list({ areaId: 'none' })).toEqual([]);
        // 引数なしは、絞り込みなしで全件を返す。
        expect(ids(await h.repos.anchorPoints.list())).toEqual(['n1', 'n2', 'n3']);
      });

      it('save は丸ごと置き換え、値が undefined のキーは保存しない', async () => {
        // AnchorPoint の型に任意フィールドが無いので、旧い保存値に余計なキーがある状況を生データで作る。
        await h.putRaw('anchorPoints', 'n1', { id: 'n1', areaId: 'a1', label: '旧', extra: 'old', createdAt: 1 });
        // 新しい値には extra: undefined を持たせる（型には無いキーなので AnchorPoint に変換する）。
        const next = { ...makeAnchor('n1', 'a1', { label: '新' }), extra: undefined } as AnchorPoint;
        await h.repos.anchorPoints.save(next);
        // 読み出した値に旧い extra が残らず、生データにもそのキーが無い。label は保存されている。
        expect(await h.repos.anchorPoints.get('n1')).toEqual(makeAnchor('n1', 'a1', { label: '新' }));
        const keys = keysOf(h.raw('anchorPoints', 'n1'));
        expect(keys).not.toContain('extra');
        expect(keys).toContain('label');
      });

      it('delete は対象だけを消し、対象が無くても失敗しない', async () => {
        // 2 件保存して、n1 だけを削除する。
        await h.repos.anchorPoints.save(makeAnchor('n1', 'a1'));
        await h.repos.anchorPoints.save(makeAnchor('n2', 'a1'));
        // n1 を 2 回と、一度も保存していない id を削除しても、どれも失敗しない。
        await h.repos.anchorPoints.delete('n1');
        await h.repos.anchorPoints.delete('n1');
        await h.repos.anchorPoints.delete('never-existed');
        // n1 だけが消え、n2 は残る。
        expect(await h.repos.anchorPoints.get('n1')).toBeNull();
        expect(ids(await h.repos.anchorPoints.list())).toEqual(['n2']);
      });

      it('戻り値と save に渡した値を書き換えても、保存されている値は変わらない', async () => {
        const input = makeAnchor('n1', 'a1');
        // 保存したあとで、渡した側の position を書き換える。
        await h.repos.anchorPoints.save(input);
        input.position.x = 0.99;
        const got = await h.repos.anchorPoints.get('n1');
        // 取得した値は、書き換え前の値のまま。
        expect(got).toEqual(makeAnchor('n1', 'a1'));
        // 取得した値の position と、list の戻り値を書き換える。
        if (got) got.position.y = 0.99;
        const listed = await h.repos.anchorPoints.list();
        listed[0].label = '書き換え';
        // どの書き換えも保存されている値に届かない。
        expect(await h.repos.anchorPoints.get('n1')).toEqual(makeAnchor('n1', 'a1'));
      });
    });

    // 文書。createdAt 降順の並び、旧データの正規化を確かめる。
    describe('knowledgeDocs', () => {
      it('見つからないときは null', async () => {
        // 存在しない id は例外にせず null を返す。
        expect(await h.repos.knowledgeDocs.get('none')).toBeNull();
      });

      it('save した値を get で読み戻せる', async () => {
        // 同期の結果（syncedAt / syncError）を持つ文書を用意する。
        const full = makeDoc('k1', 'a1', { syncStatus: 'failed', syncedAt: 50, syncError: '失敗' });
        await h.repos.knowledgeDocs.save(full);
        // 同期の結果も含めて、保存した値がそのまま戻る。
        expect(await h.repos.knowledgeDocs.get('k1')).toEqual(full);
      });

      it('読み出しは正規化される（areaId が無い旧データは全エリア横断になり、状態は pending になる）', async () => {
        // areaId と syncStatus が無い旧データの生データを置く。
        await h.putRaw('knowledgeDocs', 'k1', { id: 'k1', title: '旧', gcsPath: 'knowledge/_global/k1.txt', createdAt: 5 });
        // 旧データは全エリア共通の GLOBAL_AREA_ID に、状態は pending に補われる。
        const expected: KnowledgeDoc = {
          id: 'k1',
          title: '旧',
          gcsPath: 'knowledge/_global/k1.txt',
          areaId: GLOBAL_AREA_ID,
          syncStatus: 'pending',
          createdAt: 5,
        };
        // get と list の両方で同じ結果になる。
        expect(await h.repos.knowledgeDocs.get('k1')).toEqual(expected);
        expect(await h.repos.knowledgeDocs.list()).toEqual([expected]);
      });

      it('list は createdAt 降順で、同じ値なら id 昇順', async () => {
        // 並べ替えが保存順や id 順に頼らないよう、createdAt も id も入り組んだ順で保存する。
        await h.repos.knowledgeDocs.save(makeDoc('a', 'a1', { createdAt: 10 }));
        await h.repos.knowledgeDocs.save(makeDoc('c', 'a1', { createdAt: 30 }));
        await h.repos.knowledgeDocs.save(makeDoc('x2', 'a1', { createdAt: 20 }));
        await h.repos.knowledgeDocs.save(makeDoc('x1', 'a1', { createdAt: 20 }));
        // 新しい文書が先（createdAt 降順）。同じ 20 の x1 / x2 は id 昇順。
        expect(ids(await h.repos.knowledgeDocs.list())).toEqual(['c', 'x1', 'x2', 'a']);
      });

      it('list は createdAt が無いものを 0 として並べる（降順なので末尾）', async () => {
        // createdAt が無い b0 と、明示的に 0 の a0 を生データで置く。
        await h.repos.knowledgeDocs.save(makeDoc('y', 'a1', { createdAt: 5 }));
        await h.putRaw('knowledgeDocs', 'b0', { id: 'b0', title: 'b0', gcsPath: 'p', areaId: 'a1' });
        await h.putRaw('knowledgeDocs', 'a0', { id: 'a0', title: 'a0', gcsPath: 'p', areaId: 'a1', createdAt: 0 });
        // 降順なので 5 の y が先で、0 扱いの a0 / b0 は末尾に id 昇順で並ぶ。
        expect(ids(await h.repos.knowledgeDocs.list())).toEqual(['y', 'a0', 'b0']);
      });

      it('list は areaId で絞り込める（絞り込み後も並び順は同じ。該当なしは空）', async () => {
        // 2 つのエリアにまたがって保存する。
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1', { createdAt: 1 }));
        await h.repos.knowledgeDocs.save(makeDoc('k2', 'a2', { createdAt: 2 }));
        await h.repos.knowledgeDocs.save(makeDoc('k3', 'a1', { createdAt: 3 }));
        // 絞り込み後も createdAt 降順で、他のエリアの文書は含まれない。
        expect(ids(await h.repos.knowledgeDocs.list({ areaId: 'a1' }))).toEqual(['k3', 'k1']);
        // 該当する文書が無いエリアは空配列。
        expect(await h.repos.knowledgeDocs.list({ areaId: 'none' })).toEqual([]);
        // 引数なしは、絞り込みなしで全件を返す。
        expect(ids(await h.repos.knowledgeDocs.list())).toEqual(['k3', 'k2', 'k1']);
      });

      it('save は丸ごと置き換え、値が undefined のキーは保存しない', async () => {
        // 同期の結果を持つ状態で保存してから、持たない値で保存し直す。
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1', { syncStatus: 'failed', syncedAt: 50, syncError: '旧' }));
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1', { syncedAt: undefined, syncError: undefined }));
        // 読み出した値に、前の同期の結果が残らない。
        expect(await h.repos.knowledgeDocs.get('k1')).toEqual(makeDoc('k1', 'a1'));
        // 正規化を通さない生データで、undefined だったキーが無く、title は保存されている。
        const keys = keysOf(h.raw('knowledgeDocs', 'k1'));
        expect(keys).not.toContain('syncedAt');
        expect(keys).not.toContain('syncError');
        expect(keys).toContain('title');
      });

      it('update は null を渡したフィールドを消し、省略したフィールドは据え置く', async () => {
        // 同期に失敗した状態（syncStatus / syncedAt / syncError）の文書を用意する。
        await h.repos.knowledgeDocs.save(
          makeDoc('k1', 'a1', { syncStatus: 'failed', syncedAt: 50, syncError: '失敗' }),
        );
        // syncStatus は上書き、syncedAt / syncError は null で削除、title は undefined なので据え置く。
        const updated = await h.repos.knowledgeDocs.update('k1', {
          syncStatus: 'pending',
          syncedAt: null,
          syncError: null,
          title: undefined,
        });
        // 戻り値と読み直した値が一致し、削除した項目を含まない。
        expect(updated).toEqual(makeDoc('k1', 'a1', { syncStatus: 'pending' }));
        expect(await h.repos.knowledgeDocs.get('k1')).toEqual(updated);
        // 生データでも、null を渡したキーが消えている。
        const keys = keysOf(h.raw('knowledgeDocs', 'k1'));
        expect(keys).not.toContain('syncedAt');
        expect(keys).not.toContain('syncError');
      });

      it('update は指定した値で上書きし、空の変更内容でも存在する対象なら現在の値を返す', async () => {
        // 保存済みの文書を用意する。
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1'));
        // 空の変更内容でも例外にならず、保存済みの現在の値が返る。
        expect(await h.repos.knowledgeDocs.update('k1', {})).toEqual(makeDoc('k1', 'a1'));
        // areaId を含む複数の項目を上書きする。
        const updated = await h.repos.knowledgeDocs.update('k1', {
          title: '新',
          gcsPath: 'knowledge/a2/k1.txt',
          areaId: 'a2',
          syncStatus: 'synced',
          syncedAt: 99,
        });
        // 指定した項目は更新され、省略した項目（createdAt など）は据え置かれる。
        expect(updated).toEqual(
          makeDoc('k1', 'a2', { title: '新', gcsPath: 'knowledge/a2/k1.txt', syncStatus: 'synced', syncedAt: 99 }),
        );
      });

      it('対象が無い update は NotFoundError（空の変更内容でも同じ。entity と id を持つ）', async () => {
        // 変更内容ありの update。
        const withPatch = await caught(h.repos.knowledgeDocs.update('none', { title: 'x' }));
        // NotFoundError で、どの対象が無かったか（entity と id）が分かる。
        expect(withPatch).toBeInstanceOf(NotFoundError);
        expect(withPatch).toMatchObject({ entity: 'knowledgeDoc', id: 'none' });
        // 空の変更内容の update。変更が空だと書き込みを省く実装でも、対象が無ければ失敗しなければならない。
        const emptyPatch = await caught(h.repos.knowledgeDocs.update('none', {}));
        // 空の変更内容でも、同じ NotFoundError になる。
        expect(emptyPatch).toBeInstanceOf(NotFoundError);
        expect(emptyPatch).toMatchObject({ entity: 'knowledgeDoc', id: 'none' });
        // 失敗した update が、対象を作ってしまっていない。
        expect(await h.repos.knowledgeDocs.get('none')).toBeNull();
      });

      it('delete は対象だけを消し、対象が無くても失敗しない', async () => {
        // 2 件保存して、k1 だけを削除する。
        await h.repos.knowledgeDocs.save(makeDoc('k1', 'a1'));
        await h.repos.knowledgeDocs.save(makeDoc('k2', 'a1'));
        // k1 を 2 回と、一度も保存していない id を削除しても、どれも失敗しない。
        await h.repos.knowledgeDocs.delete('k1');
        await h.repos.knowledgeDocs.delete('k1');
        await h.repos.knowledgeDocs.delete('never-existed');
        // k1 だけが消え、k2 は残る。
        expect(await h.repos.knowledgeDocs.get('k1')).toBeNull();
        expect(ids(await h.repos.knowledgeDocs.list())).toEqual(['k2']);
      });

      it('戻り値と save に渡した値を書き換えても、保存されている値は変わらない', async () => {
        const input = makeDoc('k1', 'a1');
        // 保存したあとで、渡した側の値を書き換える。
        await h.repos.knowledgeDocs.save(input);
        input.title = '渡した側で書き換え';
        const got = await h.repos.knowledgeDocs.get('k1');
        // 取得した値は、書き換え前の値のまま。
        expect(got).toEqual(makeDoc('k1', 'a1'));
        // 取得経路ごと（get / list / update）に、戻り値のオブジェクトを書き換える。
        if (got) got.title = '書き換え';
        const listed = await h.repos.knowledgeDocs.list();
        listed[0].title = '書き換え';
        const updated = await h.repos.knowledgeDocs.update('k1', {});
        updated.title = '書き換え';
        // どの書き換えも、保存されている値にも生データにも届かない。
        expect(await h.repos.knowledgeDocs.get('k1')).toEqual(makeDoc('k1', 'a1'));
        expect(h.raw('knowledgeDocs', 'k1')?.title).toBe('文書 k1');
      });
    });
  });
}

// ---------------------------------------------------------------------------
// KnowledgeIndexStore の共通試験
// ---------------------------------------------------------------------------

/** KnowledgeIndexStore の共通試験を、setup が返す実装に対して登録する。 */
export function describeKnowledgeIndexStoreContract(label: string, setup: () => KnowledgeIndexStore): void {
  // 実装ごとに 1 つの describe を作る。label で 3 つの実装を見分ける。
  describe(`KnowledgeIndexStore の共通試験: ${label}`, () => {
    // 試験ごとに新しい状態を作る。
    let store: KnowledgeIndexStore;
    // setup は呼ぶたびに空の実装を返すので、前の試験の保存内容は引き継がれない。
    beforeEach(() => {
      store = setup();
    });

    // 並び順は約束に無いので、docId で並べ替えてから比べる。
    const docIds = (records: KnowledgeIndexRecord[]): string[] => records.map((r) => r.docId).sort();

    it('見つからないときは null', async () => {
      // 存在しない docId は例外にせず null を返す。
      expect(await store.get('none')).toBeNull();
    });

    it('save した値を get / listAll で読み戻せる（embedding あり）', async () => {
      // ベクトル付きのレコードを保存する。
      const rec = makeIndexRecord('d1', 'a1', { embedding: { model: 'm', dims: 2, vector: [0.5, -1] } });
      await store.save(rec);
      // get と listAll の両方で、保存した値と一致する。
      expect(await store.get('d1')).toEqual(rec);
      expect(await store.listAll()).toEqual([rec]);
    });

    it('embedding なしのレコードも保存でき、読むと embedding は無い', async () => {
      // embedding を undefined にして保存する。
      await store.save(makeIndexRecord('d1', 'a1', { embedding: undefined }));
      const got = await store.get('d1');
      // embedding を持たないレコードとして読み出される。キーが残るかどうかは問わない。
      expect(got).toEqual(makeIndexRecord('d1', 'a1'));
      expect(got?.embedding).toBeUndefined();
    });

    it('save は置き換え（同じ docId の古い embedding やテキストは残らない）', async () => {
      // embedding 付きで保存してから、同じ docId を embedding なしの別の内容で保存し直す。
      await store.save(makeIndexRecord('d1', 'a1', { embedding: { model: 'm', dims: 1, vector: [1] } }));
      await store.save(makeIndexRecord('d1', 'a1', { text: '新' }));
      const got = await store.get('d1');
      // text は新しい値になり、前の embedding は残らず、レコードは 1 件のまま。
      expect(got?.text).toBe('新');
      expect(got?.embedding).toBeUndefined();
      expect(docIds(await store.listAll())).toEqual(['d1']);
    });

    it('listByAreas は指定したエリアのものだけを返し、空の配列は空を返す（重複した指定でも 1 件ずつ）', async () => {
      // a1・a2・全エリア共通に、1 件ずつ保存する。
      await store.save(makeIndexRecord('d1', 'a1'));
      await store.save(makeIndexRecord('d2', 'a2'));
      await store.save(makeIndexRecord('d3', GLOBAL_AREA_ID));
      // 指定した 2 つのエリアのレコードだけが返り、a2 は含まれない。
      expect(docIds(await store.listByAreas(['a1', GLOBAL_AREA_ID]))).toEqual(['d1', 'd3']);
      // 同じエリアを重複して指定しても、レコードは 1 件ずつ。
      expect(docIds(await store.listByAreas(['a1', 'a1']))).toEqual(['d1']);
      // 該当なしと空の指定は、どちらも空配列。
      expect(await store.listByAreas(['none'])).toEqual([]);
      expect(await store.listByAreas([])).toEqual([]);
    });

    it('listByAreas は件数が多い指定でも漏れなく返す（Firestore の in 句の上限を超える数）', async () => {
      // 指定の先頭と末尾にあたるエリアと、無関係なエリアのレコードを保存する。
      await store.save(makeIndexRecord('d1', 'area-0'));
      await store.save(makeIndexRecord('d2', 'area-44'));
      await store.save(makeIndexRecord('d3', 'other'));
      // 45 件の指定。偽の DB の in 句は 31 件以上だと失敗するので、実装が分割して問い合わせないと通らない。
      const areaIds = Array.from({ length: 45 }, (_, i) => `area-${i}`);
      // 先頭と末尾のエリアのレコードが両方返り、無関係な other は含まれない。
      expect(docIds(await store.listByAreas(areaIds))).toEqual(['d1', 'd2']);
    });

    it('findBySourceKeys は指定した sourceKey のものだけを返し、空の配列は空を返す', async () => {
      // sourceKey は makeIndexRecord が knowledge/<areaId>/<docId>.txt の形で付ける。
      await store.save(makeIndexRecord('d1', 'a1'));
      await store.save(makeIndexRecord('d2', 'a1'));
      // 指定したキーに一致する d2 だけが返る（none.txt は保存していない）。
      expect(docIds(await store.findBySourceKeys(['knowledge/a1/d2.txt', 'knowledge/a1/none.txt']))).toEqual(['d2']);
      // 同じキーを重複して指定しても、レコードは 1 件。
      expect(docIds(await store.findBySourceKeys(['knowledge/a1/d1.txt', 'knowledge/a1/d1.txt']))).toEqual(['d1']);
      // 空の指定は空配列。
      expect(await store.findBySourceKeys([])).toEqual([]);
    });

    it('findBySourceKeys は件数が多い指定でも漏れなく返す（Firestore の in 句の上限を超える数）', async () => {
      // in 句の上限（30 件）を超える 65 件を保存する。
      const records = Array.from({ length: 65 }, (_, i) => makeIndexRecord(`d${i}`, 'a1'));
      for (const r of records) await store.save(r);
      // 65 件の sourceKey に、保存していないキーを 1 件混ぜて指定する。
      const got = await store.findBySourceKeys([...records.map((r) => r.sourceKey), 'knowledge/a1/none.txt']);
      // 保存した 65 件がすべて返り、保存していないキーの分は増えない。
      expect(docIds(got)).toEqual(records.map((r) => r.docId).sort());
    });

    it('delete は対象だけを消し、対象が無くても失敗しない', async () => {
      // 2 件保存して、d1 だけを削除する。
      await store.save(makeIndexRecord('d1', 'a1'));
      await store.save(makeIndexRecord('d2', 'a1'));
      // d1 を 2 回と、一度も保存していない docId を削除しても、どれも失敗しない。
      await store.delete('d1');
      await store.delete('d1');
      await store.delete('never-existed');
      // d1 だけが消え、d2 は残る。
      expect(await store.get('d1')).toBeNull();
      expect(docIds(await store.listAll())).toEqual(['d2']);
    });

    it('getRevisions は未登録のスコープを 0 で返し、空の配列は空のレコードを返す', async () => {
      // 一度も加算していないスコープは 0 で返り、空の指定は空のオブジェクトを返す。
      expect(await store.getRevisions(['a1', GLOBAL_AREA_ID])).toEqual({ a1: 0, [GLOBAL_AREA_ID]: 0 });
      expect(await store.getRevisions([])).toEqual({});
    });

    it('bumpRevision は +1 する（未登録は 1 になり、他のスコープは動かない）', async () => {
      // a1 を 1 回加算する。
      await store.bumpRevision('a1');
      // 加算した a1 だけが 1 になり、a2 は 0 のまま。
      expect(await store.getRevisions(['a1', 'a2'])).toEqual({ a1: 1, a2: 0 });
      // a1 をさらに 2 回（合計 3 回）、a2 を 1 回加算する。
      await store.bumpRevision('a1');
      await store.bumpRevision('a1');
      await store.bumpRevision('a2');
      // 回数どおりに加算され、一度も加算していない全エリア共通のスコープは 0 のまま。
      expect(await store.getRevisions(['a1', 'a2', GLOBAL_AREA_ID])).toEqual({
        a1: 3,
        a2: 1,
        [GLOBAL_AREA_ID]: 0,
      });
    });

    it('改訂番号は索引レコードの保存・削除では変わらない', async () => {
      // 改訂番号を 1 にしてから、索引レコードの保存と削除を行う。
      await store.bumpRevision('a1');
      await store.save(makeIndexRecord('d1', 'a1'));
      await store.delete('d1');
      // 保存と削除を挟んでも、改訂番号は 1 のまま。
      expect(await store.getRevisions(['a1'])).toEqual({ a1: 1 });
    });

    it('戻り値と save に渡した値を書き換えても、保存されている値は変わらない', async () => {
      // 入れ子のベクトルを持つレコードを保存し、保存したあとで渡した側の値を書き換える。
      const input = makeIndexRecord('d1', 'a1', { embedding: { model: 'm', dims: 2, vector: [1, 2] } });
      await store.save(input);
      input.text = '渡した側で書き換え';
      input.embedding?.vector.push(99);
      // 保存した時点の値を、期待値として別に作る。
      const expected = makeIndexRecord('d1', 'a1', { embedding: { model: 'm', dims: 2, vector: [1, 2] } });
      const got = await store.get('d1');
      // 取得した値は、渡した側の書き換えの影響を受けていない。
      expect(got).toEqual(expected);
      // 取得した値と、listAll の戻り値（入れ子のベクトルを含む）を書き換える。
      if (got) got.text = '書き換え';
      got?.embedding?.vector.push(99);
      const listed = await store.listAll();
      listed[0].text = '書き換え';
      listed[0].embedding?.vector.push(99);
      // どの書き換えも保存されている値に届かない。
      expect(await store.get('d1')).toEqual(expected);
    });
  });
}

// ---------------------------------------------------------------------------
// 偽の Firestore
// ---------------------------------------------------------------------------
// Firestore 実装が呼ぶものだけを持つ:
//   collection / doc / collection（サブコレクション）、doc の get / set（merge あり）/ update / delete、
//   コレクションと where('==' / 'in') の get、db.getAll、db.batch（delete と commit）。
// 並べ替え（orderBy）は実装が呼ばないので持たない（並び順はアダプタがメモリ上で決める）。
//
// 本物に合わせている点:
//   - 存在しない doc への update は gRPC の NOT_FOUND（code 5）で失敗する。
//   - update に空のレコードを渡すと失敗する（アダプタは空のときは update を呼ばない）。
//   - set / update に undefined の値を渡すと失敗する（入れ子の中も）。
//   - set（merge なし）に FieldValue.delete() を渡すと失敗する。
//   - FieldValue.delete() は update でそのフィールドを消す。set（merge あり）でも本物は消せるが、アダプタは使わないので偽の DB は拒否する。
//     FieldValue.increment(1) は数値でないか未設定のフィールドを 0 とみなして加算する。
//   - where('in') は値が 31 件以上、または 0 件だと失敗する。
//   - 問い合わせの結果は、本物では順序が保証されない（orderBy 無しは doc id 順）ので、
//     並べ替え忘れを見逃さないよう、あえて path の降順で返す。
// 対応していない使い方のうち、update でのドット区切りのフィールドパスと、increment(1) 以外の（トップレベルの）FieldValue は、
// 黙って違う動きをしないよう例外にする。入れ子の中の FieldValue は検出せず、ただの値として複製される。

/** 偽の DB が保持する doc 1 件のデータ。 */
type FakeData = Record<string, unknown>;

/** Firestore が NOT_FOUND で返すエラーの形（gRPC のステータスコード 5）。 */
function notFoundError(path: string): Error {
  return Object.assign(new Error(`5 NOT_FOUND: No document to update: ${path}`), { code: 5 });
}

/** FieldValue.delete() の指定か。インスタンスの同一性ではなく isEqual で見分ける。 */
function isFieldDelete(value: unknown): boolean {
  return value instanceof FieldValue && value.isEqual(FieldValue.delete());
}

/** FieldValue.increment(1) の指定か。他の加算量には対応していない。 */
function isFieldIncrementOne(value: unknown): boolean {
  return value instanceof FieldValue && value.isEqual(FieldValue.increment(1));
}

/** undefined を値として含むデータ（入れ子の中も）を、本物と同じく拒否する。 */
function assertNoUndefined(value: unknown, where: string): void {
  // 値そのものが undefined。where にフィールドのパスを渡して、エラーからどこが原因か分かるようにする。
  if (value === undefined) {
    throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${where}")`);
  }
  // 配列と入れ子のオブジェクトは中身を再帰的に調べる（FieldValue は調べない）。
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoUndefined(v, `${where}[${i}]`));
  } else if (typeof value === 'object' && value !== null && !(value instanceof FieldValue)) {
    for (const [k, v] of Object.entries(value)) assertNoUndefined(v, `${where}.${k}`);
  }
}

/** 変更内容（FieldValue を含みうる）を、現在のデータに適用する。 */
function applyFields(target: FakeData, fields: FakeData, mode: 'set' | 'update'): void {
  // フィールドごとに、本物と同じ検証をしてから反映する。
  for (const [key, value] of Object.entries(fields)) {
    // 本物は update のドット区切りを入れ子のパスとして扱うが、この偽の DB は実装していない。
    if (mode === 'update' && key.includes('.')) {
      throw new Error(`fake firestore: dotted field path is not supported: ${key}`);
    }
    // undefined を含む値は本物と同じく拒否する。
    assertNoUndefined(value, key);
    // FieldValue の指定を先に判定する。delete は update でキーを消し、set では拒否する。
    if (isFieldDelete(value)) {
      if (mode === 'set') throw new Error('FieldValue.delete() cannot be used with set() unless merge is true');
      delete target[key];
    } else if (isFieldIncrementOne(value)) {
      // increment(1) は、数値でない（未設定を含む）フィールドを 0 とみなして加算する。
      target[key] = (typeof target[key] === 'number' ? (target[key] as number) : 0) + 1;
    } else if (value instanceof FieldValue) {
      // 対応していない FieldValue は、黙って値として保存せず例外にする。
      throw new Error('fake firestore: only FieldValue.delete() and FieldValue.increment(1) are supported');
    } else {
      // 通常の値は、保存後の書き換えが store に届かないよう複製して入れる。
      target[key] = structuredClone(value);
    }
  }
}

/** 偽の DB と、保存内容を直接読み書きするための store を返す。 */
function createFakeFirestore() {
  // path（例 kokodoko/default/areas/a1）→ データ。
  const store = new Map<string, FakeData>();

  // path の最後の要素（doc の id）を取り出す。
  const idOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

  // doc のスナップショット。data() は呼ぶたびに複製を返し、呼び出し側の書き換えが store に届かないようにする。
  const snapOf = (path: string) => {
    const data = store.get(path);
    return {
      id: idOf(path),
      exists: data !== undefined,
      ref: docRef(path),
      data: () => (data ? structuredClone(data) : undefined),
    };
  };

  // doc 参照。set / update の検証と反映は applyFields に任せる。
  function docRef(path: string) {
    return {
      path,
      id: idOf(path),
      get: async () => snapOf(path),
      set: async (data: FakeData, options?: { merge?: boolean }) => {
        // merge なしは丸ごと置き換え、merge ありは既存の値の上に重ねる。
        const next: FakeData = options?.merge ? { ...(store.get(path) ?? {}) } : {};
        applyFields(next, data, 'set');
        store.set(path, next);
      },
      update: async (fields: FakeData) => {
        // 本物は空の更新を拒否する（アダプタは空のときは呼ばない）。
        if (Object.keys(fields).length === 0) throw new Error('At least one field must be updated.');
        // 存在しない doc への更新は、本物と同じく NOT_FOUND で失敗する。
        const current = store.get(path);
        if (!current) throw notFoundError(path);
        // 検証の途中で失敗しても store が中途半端にならないよう、複製に適用してから反映する。
        const next = { ...current };
        applyFields(next, fields, 'update');
        store.set(path, next);
      },
      delete: async () => {
        store.delete(path);
      },
    };
  }

  // コレクション直下の doc だけを、path の降順で返す。
  // コレクション直下の doc だけを対象にし、サブコレクション配下は含めない。条件で絞り込める。
  const docsIn = (colPath: string, predicate: (data: FakeData) => boolean = () => true) => {
    // 本物は順序を保証しないので、並べ替え忘れを見つけられるよう、あえて path の降順で返す。
    const docs = [...store.keys()]
      .filter((p) => p.startsWith(`${colPath}/`) && !p.slice(colPath.length + 1).includes('/'))
      .filter((p) => predicate(store.get(p) as FakeData))
      .sort()
      .reverse()
      .map(snapOf);
    return { docs, size: docs.length };
  };

  // コレクション参照。where は等価（==）と in だけに対応する。
  const colRef = (colPath: string) => ({
    doc: (id: string) => docRef(`${colPath}/${id}`),
    get: async () => docsIn(colPath),
    where: (field: string, op: string, operand: unknown) => {
      if (op === '==') {
        return { get: async () => docsIn(colPath, (data) => data[field] === operand) };
      }
      if (op === 'in') {
        // 本物は in の値が 0 件、または 31 件以上だと失敗する。
        const values = operand as unknown[];
        if (values.length === 0) throw new Error('INVALID_ARGUMENT: "in" filter requires a non-empty array');
        if (values.length > 30) throw new Error('INVALID_ARGUMENT: too many values in "in" filter');
        return { get: async () => docsIn(colPath, (data) => values.includes(data[field])) };
      }
      // 未対応の演算子は、黙って違う動きをしないよう例外にする。
      throw new Error(`fake firestore: unsupported operator ${op}`);
    },
  });

  // 文書ごとの鍵。path → その文書を最後に押さえたトランザクションが終わると解決する Promise。
  const locks = new Map<string, Promise<void>>();

  /** path の鍵を取る。前のトランザクションが終わるまで待ち、返した関数で手放す。 */
  async function acquireLock(path: string): Promise<() => void> {
    const previous = locks.get(path) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 次に来たトランザクションは、この鍵が手放されるまで待つ。
    locks.set(path, mine);
    await previous;
    return () => {
      release();
      if (locks.get(path) === mine) locks.delete(path);
    };
  }

  /** 読み書きのトランザクション。tx.get と tx.set（merge あり）だけに対応する。 */
  async function runTransaction<T>(
    fn: (tx: {
      get(ref: { path: string }): Promise<ReturnType<typeof snapOf>>;
      set(ref: { path: string }, data: FakeData, options?: { merge?: boolean }): unknown;
    }) => Promise<T>,
  ): Promise<T> {
    // このトランザクションが押さえた鍵と、確定まで待たせる書き込み。
    const held = new Map<string, () => void>();
    const pending: Array<{ path: string; data: FakeData; merge: boolean }> = [];
    const tx = {
      async get(ref: { path: string }) {
        // 本物と同じく、書いた後の読み取りは失敗させる。
        if (pending.length > 0) {
          throw new Error('Firestore transactions require all reads to be executed before all writes.');
        }
        if (!held.has(ref.path)) held.set(ref.path, await acquireLock(ref.path));
        return snapOf(ref.path);
      },
      set(ref: { path: string }, data: FakeData, options?: { merge?: boolean }) {
        pending.push({ path: ref.path, data, merge: options?.merge === true });
        return tx;
      },
    };
    // 成功したときだけ書き込みを反映し、成功・失敗どちらでも鍵を手放す。
    try {
      const result = await fn(tx);
      // 確定：検証で失敗しても store が中途半端にならないよう、全部を複製に適用してから反映する。
      const staged = new Map<string, FakeData>();
      for (const w of pending) {
        const next: FakeData = w.merge ? { ...(staged.get(w.path) ?? store.get(w.path) ?? {}) } : {};
        applyFields(next, w.data, 'set');
        staged.set(w.path, next);
      }
      for (const [path, data] of staged) store.set(path, data);
      return result;
    } finally {
      for (const release of held.values()) release();
    }
  }

  // アダプタが呼ぶ入口だけを持つ db。Firestore の型には as unknown as で合わせる。
  const db = {
    runTransaction,
    collection: (name: string) => ({
      doc: (id: string) => ({
        // アダプタは root の doc 配下のサブコレクションだけをたどる。
        collection: (sub: string) => colRef(`${name}/${id}/${sub}`),
      }),
    }),
    // 複数の doc を 1 回でまとめて読む。
    getAll: async (...refs: Array<{ path: string }>) => refs.map((r) => snapOf(r.path)),
    batch: () => {
      // 書き込みは commit でまとめて反映する（全か無か）。
      const pending: string[] = [];
      return {
        delete(ref: { path: string }) {
          pending.push(ref.path);
        },
        commit: async () => {
          for (const path of pending) store.delete(path);
        },
      };
    },
  } as unknown as Firestore;

  return { db, store };
}

// アダプタが使うコレクションの根のパス。raw / putRaw が store を直接読み書きする位置を、これに合わせる。
const FIRESTORE_ROOT = 'kokodoko/default';

/** 偽の DB を使う Firestore 実装を、試験用の出入り口として包む。 */
function createFirestoreHarness(): RepositoriesHarness {
  const { db, store } = createFakeFirestore();
  // 生データの出入りはアダプタを通さず、偽の DB の store を直接読み書きする。
  const pathOf = (collection: string, id: string) => `${FIRESTORE_ROOT}/${collection}/${id}`;
  return {
    repos: createFirestoreRepositories(db),
    raw: (collection, id) => {
      const data = store.get(pathOf(collection, id));
      return data ? structuredClone(data) : undefined;
    },
    putRaw: async (collection, id, data) => {
      store.set(pathOf(collection, id), structuredClone(data));
    },
  };
}

/** memory 実装を、試験用の出入り口として包む。 */
function createMemoryHarness(): RepositoriesHarness {
  const repos = createMemoryRepositories();
  return {
    repos,
    // dump() は保存されている生の形の複製を返す。
    raw: (collection, id) => repos.dump()[collection][id],
    putRaw: async (collection, id, data) => {
      // 生データの id と置き場所の id がずれると試験の意味が変わるので、先に弾く。
      if (data.id !== id) throw new Error('putRaw: data.id must equal id');
      // memory の save は正規化せずに生のまま保存するので、生データを置く口として使える。
      await (repos[collection] as { save(entity: unknown): Promise<void> }).save(data);
    },
  };
}

/** 偽の DB を使う Firestore 実装から、索引の保存先だけを取り出す。 */
function createFirestoreKnowledgeIndexStore(): KnowledgeIndexStore {
  return createFirestoreRepositories(createFakeFirestore().db).knowledgeIndex;
}

// ---------------------------------------------------------------------------
// チャットの切り替えの保存先の共通試験
// ---------------------------------------------------------------------------

/** 試験ごとに新しい状態で作る、チャットの切り替えの保存先と生データの出入り口。 */
interface ChatControlHarness {
  repo: ChatControlRepository;
  /** 保存されている生の文書。無ければ undefined。 */
  raw(): Promise<RawRecord | undefined>;
  /** 保存されている来館者の生の文書。無ければ undefined。 */
  rawVisitor(id: string): Promise<RawRecord | undefined>;
}

/**
 * チャットの切り替えの保存先の共通試験を、setup が返す実装に対して登録する。
 * initial は最初に置く生の文書、visitors は最初に置く来館者の生の文書（番号がキー）。
 */
export function describeChatControlContract(
  label: string,
  setup: (initial?: RawChatControlRecord, visitors?: Record<string, RawVisitorUsageRecord>) => ChatControlHarness,
): void {
  // 実装ごとに 1 つの describe を作る。
  describe(`ChatControlRepository の共通試験: ${label}`, () => {
    // 日本時間 2026-12-11 の昼。受け付けの「今」として使う。
    const NOON = Date.parse('2026-12-11T03:00:00.000Z');
    // 試験で使うオン中の文書（期限は NOON の 1 時間後）。
    const onDoc: RawChatControlRecord = { enabledUntil: NOON + 60 * 60 * 1000, enabledAt: NOON - 1, updatedAt: NOON - 1 };

    it('文書が無ければ get は null。transact は null で呼ばれ、write が無ければ文書を作らない', async () => {
      const h = setup();
      expect(await h.repo.get()).toBeNull();
      // change は null を受け取り、result がそのまま transact の戻り値になる。
      const seen: unknown[] = [];
      const result = await h.repo.transact((current) => {
        seen.push(current);
        return { result: 'r' };
      });
      expect(result).toBe('r');
      expect(seen).toEqual([null]);
      expect(await h.raw()).toBeUndefined();
    });

    it('空の write や undefined だけの write でも文書を作らない', async () => {
      const h = setup();
      await h.repo.transact(() => ({ write: {}, result: null }));
      await h.repo.transact(() => ({ write: { enabledUntil: undefined }, result: null }));
      expect(await h.raw()).toBeUndefined();
      expect(await h.repo.get()).toBeNull();
    });

    it('文書が無くても write で作れ、undefined の項目は書かない', async () => {
      const h = setup();
      await h.repo.transact(() => ({ write: { enabledUntil: 5, updatedAt: undefined }, result: null }));
      expect(await h.raw()).toEqual({ enabledUntil: 5 });
      expect(keysOf(await h.raw())).toEqual(['enabledUntil']);
    });

    it('write に書いた項目だけが変わり、他の項目は残る（切り替えで今日の数が消えない）', async () => {
      const h = setup({ ...onDoc, usageDate: '2026-12-11', usageCount: 7, dailyLimit: 9 });
      await h.repo.transact(() => ({ write: { enabledUntil: 0, updatedAt: NOON }, result: null }));
      expect(await h.raw()).toEqual({
        enabledUntil: 0,
        enabledAt: NOON - 1,
        updatedAt: NOON,
        usageDate: '2026-12-11',
        usageCount: 7,
        dailyLimit: 9,
      });
    });

    it('形のおかしい値も、正規化せずに生のまま返す', async () => {
      const malformed = { enabledUntil: 'soon', usageCount: -1, extra: { nested: true } };
      const h = setup(malformed);
      expect(await h.repo.get()).toEqual(malformed);
      // transact の current も同じ生の値。
      expect(await h.repo.transact((current) => ({ result: current }))).toEqual(malformed);
    });

    it('返された値や current・write を書き換えても、保存値は変わらない', async () => {
      const h = setup({ ...onDoc });
      // get の戻り値を書き換える。
      const got = (await h.repo.get()) as RawRecord;
      got.enabledUntil = 1;
      // change の中で current を書き換える（write は返さない）。
      await h.repo.transact((current) => {
        (current as RawRecord).enabledUntil = 2;
        return { result: null };
      });
      // 渡した write を、保存の後で書き換える。
      const write: ChatControlRecord = { usageCount: 1 };
      await h.repo.transact(() => ({ write, result: null }));
      write.usageCount = 99;
      expect(await h.repo.get()).toEqual({ ...onDoc, usageCount: 1 });
    });

    it('change が投げたら何も書かずに例外を出し、次の transact は普通に動く', async () => {
      const h = setup({ ...onDoc });
      await expect(
        h.repo.transact(() => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await h.raw()).toEqual(onDoc);
      // 例外の後も詰まらずに次のトランザクションが通る。
      await h.repo.transact(() => ({ write: { usageCount: 1 }, result: null }));
      expect(await h.raw()).toEqual({ ...onDoc, usageCount: 1 });
    });

    it('同時に 10 回数えると、ちょうど 10 増える', async () => {
      const h = setup({ usageCount: 0 });
      // 読んだ値に 1 を足して書く操作を、同時に 10 回走らせる。
      await Promise.all(
        Array.from({ length: 10 }, () =>
          h.repo.transact((current) => ({ write: { usageCount: (current?.usageCount as number) + 1 }, result: null })),
        ),
      );
      expect(await h.raw()).toEqual({ usageCount: 10 });
    });

    it('上限 3 のとき、同時に 10 件受け付けようとしても、受け付けはちょうど 3 件', async () => {
      const h = setup({ ...onDoc, dailyLimit: 3 });
      // 判定の決まりと組み合わせて、同時に 10 件受け付けを試みる。
      const results = await Promise.all(Array.from({ length: 10 }, () => tryAdmitChat(h.repo, NOON)));
      expect(results.filter((r) => r.admitted)).toHaveLength(3);
      expect(results.filter((r) => !r.admitted && r.reason === 'daily_limit')).toHaveLength(7);
      expect(await h.raw()).toMatchObject({ usageDate: '2026-12-11', usageCount: 3 });
    });

    // ---- 来館者の文書も一緒に読み書きする transact ----

    // 試験で使う来館者の番号。
    const VISITOR = '11111111-1111-4111-8111-111111111111';
    // 来館者の文書を読む指定（読むかの判定は常に true）。
    const readVisitor = (isNew = false): VisitorUsageTarget => ({ id: VISITOR, isNew, shouldRead: () => true });
    // 来館者の文書の自動削除の時刻（日本時間 2026-12-12 0 時）。日時の型のまま保存されることを確かめる。
    const EXPIRE_AT = new Date('2026-12-11T15:00:00.000Z');

    it('来館者の文書があればその生の値、無ければ null を change に渡し、visitorWrite を merge で書く', async () => {
      const h = setup({ ...onDoc }, { [VISITOR]: { usageDate: '2026-12-11', usageCount: 2, other: 'keep' } });
      // 文書がある番号：生の値を受け取り、書いた項目だけが変わる。
      const seen: unknown[] = [];
      await h.repo.transact((_current, visitor) => {
        seen.push(visitor);
        return { visitorWrite: { usageCount: 3, expireAt: EXPIRE_AT }, result: null };
      }, readVisitor());
      expect(seen).toEqual([{ usageDate: '2026-12-11', usageCount: 2, other: 'keep' }]);
      expect(await h.rawVisitor(VISITOR)).toEqual({ usageDate: '2026-12-11', usageCount: 3, other: 'keep', expireAt: EXPIRE_AT });
      // 全体の文書は書いていないので変わらない。
      expect(await h.raw()).toEqual(onDoc);
      // 文書が無い番号：null を受け取る。書かなければ作らない。
      const other = '22222222-2222-4222-8222-222222222222';
      const seenOther: unknown[] = [];
      await h.repo.transact((_current, visitor) => {
        seenOther.push(visitor);
        return { result: null };
      }, { id: other, isNew: false, shouldRead: () => true });
      expect(seenOther).toEqual([null]);
      expect(await h.rawVisitor(other)).toBeUndefined();
    });

    it('発行したばかりの番号（isNew）は読まずに null を渡す（同じ番号の文書があっても見ない）', async () => {
      const h = setup({ ...onDoc }, { [VISITOR]: { usageDate: '2026-12-11', usageCount: 30 } });
      const seen: unknown[] = [];
      await h.repo.transact((_current, visitor) => {
        seen.push(visitor);
        return { result: null };
      }, readVisitor(true));
      expect(seen).toEqual([null]);
    });

    it('shouldRead が false なら来館者の文書を渡さず（undefined）、判定には今の全体の文書が渡る', async () => {
      const h = setup({ enabledUntil: 0 }, { [VISITOR]: { usageCount: 1 } });
      const judged: unknown[] = [];
      const seen: unknown[] = [];
      await h.repo.transact(
        (_current, visitor) => {
          seen.push(visitor);
          return { result: null };
        },
        {
          id: VISITOR,
          isNew: false,
          shouldRead: (current) => {
            judged.push(current);
            return false;
          },
        },
      );
      expect(judged).toEqual([{ enabledUntil: 0 }]);
      expect(seen).toEqual([undefined]);
    });

    it('全体と来館者の両方を書くときは同じ transact で確定し、change が投げたらどちらも書かない', async () => {
      const h = setup({ ...onDoc });
      // 投げたとき：どちらも書かない。
      await expect(
        h.repo.transact(() => {
          throw new Error('boom');
        }, readVisitor()),
      ).rejects.toThrow('boom');
      expect(await h.raw()).toEqual(onDoc);
      expect(await h.rawVisitor(VISITOR)).toBeUndefined();
      // 両方を書く：どちらも反映される。
      await h.repo.transact(
        () => ({ write: { usageCount: 1 }, visitorWrite: { usageDate: '2026-12-11', usageCount: 1 }, result: null }),
        readVisitor(true),
      );
      expect(await h.raw()).toEqual({ ...onDoc, usageCount: 1 });
      expect(await h.rawVisitor(VISITOR)).toEqual({ usageDate: '2026-12-11', usageCount: 1 });
    });

    it('来館者の文書を渡していないのに visitorWrite を返したら、何も書かずに例外を出す', async () => {
      const h = setup({ ...onDoc });
      const change = () => ({ write: { usageCount: 9 }, visitorWrite: { usageCount: 1 }, result: null });
      // 来館者の指定が無いとき。
      await expect(h.repo.transact(change)).rejects.toThrow(/visitorWrite/);
      // 指定はあるが、読まないと判定したとき。
      await expect(
        h.repo.transact(change, { id: VISITOR, isNew: false, shouldRead: () => false }),
      ).rejects.toThrow(/visitorWrite/);
      expect(await h.raw()).toEqual(onDoc);
      expect(await h.rawVisitor(VISITOR)).toBeUndefined();
    });

    it('空の visitorWrite では来館者の文書を作らない', async () => {
      const h = setup({ ...onDoc });
      await h.repo.transact(() => ({ visitorWrite: { usageCount: undefined }, result: null }), readVisitor());
      expect(await h.rawVisitor(VISITOR)).toBeUndefined();
    });

    it('同じ来館者が同時に 10 件送っても、来館者の上限 3 を超えて受け付けない', async () => {
      const h = setup({ ...onDoc, dailyLimit: 5 });
      // 最初の 1 件は発行したばかりの番号として、残りは Cookie を持って送った番号として、同時に受け付けを試みる。
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          tryAdmitChat(h.repo, NOON, { id: VISITOR, isNew: i === 0, dailyLimit: 3 }),
        ),
      );
      expect(results.filter((r) => r.admitted)).toHaveLength(3);
      expect(results.filter((r) => !r.admitted && r.reason === 'visitor_daily_limit')).toHaveLength(7);
      expect(await h.raw()).toMatchObject({ usageCount: 3 });
      expect(await h.rawVisitor(VISITOR)).toMatchObject({ usageDate: '2026-12-11', usageCount: 3 });
    });

    it('別々の来館者が同時に 10 件送っても、全体の上限 3 を超えず、断った来館者の文書は書かない', async () => {
      const h = setup({ ...onDoc, dailyLimit: 3 });
      // 来館者ごとに別の番号（発行したばかりではない）で、同時に受け付けを試みる。
      const ids = Array.from({ length: 10 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      const results = await Promise.all(
        ids.map((id) => tryAdmitChat(h.repo, NOON, { id, isNew: false, dailyLimit: 30 })),
      );
      expect(results.filter((r) => r.admitted)).toHaveLength(3);
      expect(results.filter((r) => !r.admitted && r.reason === 'daily_limit')).toHaveLength(7);
      expect(await h.raw()).toMatchObject({ usageCount: 3 });
      // 受け付けた 3 人の文書だけがあり、断った 7 人の文書は無い。
      const written = (await Promise.all(ids.map((id) => h.rawVisitor(id)))).filter((r) => r !== undefined);
      expect(written).toHaveLength(3);
    });
  });
}

/** 偽の DB を使う Firestore 実装から、チャットの切り替えの保存先を取り出す。initial・visitors は文書の位置に直接置く。 */
function createFirestoreChatControlHarness(
  initial?: RawChatControlRecord,
  visitors: Record<string, RawVisitorUsageRecord> = {},
): ChatControlHarness {
  const { db, store } = createFakeFirestore();
  const path = `${FIRESTORE_ROOT}/chatControl/current`;
  // 来館者の文書の置き場所（kokodoko/default/visitorUsage/{番号}）。
  const visitorPath = (id: string) => `${FIRESTORE_ROOT}/visitorUsage/${id}`;
  if (initial) store.set(path, structuredClone(initial));
  for (const [id, data] of Object.entries(visitors)) store.set(visitorPath(id), structuredClone(data));
  // store の生の値を複製して返す（無ければ undefined）。
  const read = async (at: string) => {
    const data = store.get(at);
    return data ? structuredClone(data) : undefined;
  };
  return {
    repo: createFirestoreRepositories(db).chatControl,
    raw: () => read(path),
    rawVisitor: (id) => read(visitorPath(id)),
  };
}

/** memory 実装から、チャットの切り替えの保存先を取り出す。initial・visitors は初期データとして渡す。 */
function createMemoryChatControlHarness(
  initial?: RawChatControlRecord,
  visitors?: Record<string, RawVisitorUsageRecord>,
): ChatControlHarness {
  const repos = createMemoryRepositories({ chatControl: initial, visitorUsage: visitors });
  const repo = repos.chatControl;
  // memory の get と dumpVisitorUsage は保存値を正規化せずに複製して返すので、生データの読み口として使える。
  return {
    repo,
    raw: async () => (await repo.get()) ?? undefined,
    rawVisitor: async (id) => repos.dumpVisitorUsage()[id],
  };
}

// ---------------------------------------------------------------------------
// 足した定番のラベルの保存先の共通試験
// ---------------------------------------------------------------------------

/** 試験ごとに新しい状態で作る、足したラベルの保存先と生データの出入り口。 */
interface LabelCatalogHarness {
  repo: LabelCatalogRepository;
  /** 保存されている生の文書。無ければ undefined。 */
  raw(): Promise<RawRecord | undefined>;
}

/** 足したラベルの保存先の共通試験を、setup が返す実装に対して登録する。initial は最初に置く生の文書。 */
export function describeLabelCatalogContract(
  label: string,
  setup: (initial?: RawAddedLabelsRecord) => LabelCatalogHarness,
): void {
  // 実装ごとに 1 つの describe を作る。
  describe(`LabelCatalogRepository の共通試験: ${label}`, () => {
    // 操作の「今」と、それより前に足した項目の時刻。
    const NOW = 2_000;
    const BEFORE = 1_000;
    /** 保存済みのラベル 1 個。 */
    const stored = (id: string, value: string, extra: Partial<AddedLabel> = {}): AddedLabel => ({
      id,
      value,
      layer: 'equipment',
      createdAt: BEFORE,
      ...extra,
    });
    /** 保存済みの文書。 */
    const docOf = (...items: AddedLabel[]) => ({ items, updatedAt: BEFORE });
    /** n 個の、互いに違う語のラベル。 */
    const many = (n: number) => Array.from({ length: n }, (_, i) => stored(`label_${i}`, `足した語${i}`));
    /** 保存されている一覧の、名前だけの並び。 */
    const valuesOf = async (h: LabelCatalogHarness) =>
      ((await h.raw())?.items as AddedLabel[]).map((item) => item.value);

    // ---- 読み書きの約束 ----

    it('文書が無ければ get は null。transact は null で呼ばれ、write が無ければ文書を作らない', async () => {
      const h = setup();
      expect(await h.repo.get()).toBeNull();
      // change は null を受け取り、result がそのまま transact の戻り値になる。
      const seen: unknown[] = [];
      const result = await h.repo.transact((current) => {
        seen.push(current);
        return { result: 'r' };
      });
      expect(result).toBe('r');
      expect(seen).toEqual([null]);
      expect(await h.raw()).toBeUndefined();
    });

    it('write の items は丸ごと置き換わり（空の配列も書ける）、ほかの項目は残る', async () => {
      const h = setup({ ...docOf(stored('a', '甲'), stored('b', '乙')), note: '手で足した項目' });
      await h.repo.transact(() => ({ write: { items: [stored('b', '乙')], updatedAt: NOW }, result: null }));
      expect(await h.raw()).toEqual({ items: [stored('b', '乙')], updatedAt: NOW, note: '手で足した項目' });
      // 最後の 1 個を消したとき。
      await h.repo.transact(() => ({ write: { items: [], updatedAt: NOW }, result: null }));
      expect(await h.raw()).toEqual({ items: [], updatedAt: NOW, note: '手で足した項目' });
    });

    it('形のおかしい値も、正規化せずに生のまま返す', async () => {
      const malformed = { items: 'x', updatedAt: null };
      const h = setup(malformed);
      expect(await h.repo.get()).toEqual(malformed);
      expect(await h.repo.transact((current) => ({ result: current }))).toEqual(malformed);
    });

    it('返された値や current・write を書き換えても、保存値は変わらない', async () => {
      const h = setup(docOf(stored('a', '甲')));
      // get の戻り値と、change に渡された current の、配列の中身を書き換える。
      ((await h.repo.get())?.items as AddedLabel[])[0].value = '書き換え';
      await h.repo.transact((current) => {
        (current?.items as AddedLabel[])[0].value = '書き換え';
        return { result: null };
      });
      expect(await h.raw()).toEqual(docOf(stored('a', '甲')));
      // 渡した write を、保存の後で書き換える。
      const write = docOf(stored('b', '乙'));
      await h.repo.transact(() => ({ write, result: null }));
      write.items[0].value = '書き換え';
      expect(await h.raw()).toEqual(docOf(stored('b', '乙')));
    });

    it('change が投げたら何も書かずに例外を出し、次の transact は普通に動く', async () => {
      const h = setup(docOf(stored('a', '甲')));
      await expect(
        h.repo.transact(() => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await h.raw()).toEqual(docOf(stored('a', '甲')));
      // 例外の後も詰まらずに次のトランザクションが通る。
      await h.repo.transact(() => ({ write: docOf(), result: null }));
      expect(await h.raw()).toEqual(docOf());
    });

    // ---- 足す・直す・消すの操作とつないだとき ----

    it('文書が無いところから足し、直し、消せる。任意の項目が無くても保存できる', async () => {
      const h = setup();
      // 施設タイプも説明も無いラベル。
      const added = await addCatalogLabel(h.repo, { value: '甲', layer: 'equipment' }, NOW);
      if (!added.ok) throw new Error(added.error);
      const { id } = added.label;
      expect(await h.raw()).toEqual({ items: [{ id, value: '甲', layer: 'equipment', createdAt: NOW }], updatedAt: NOW });
      // 任意の項目を付ける。
      await updateCatalogLabel(h.repo, id, { layer: 'domain', domain: 'zoo', description: '説明' }, NOW + 1);
      expect(await h.raw()).toEqual({
        items: [{ id, value: '甲', layer: 'domain', domain: 'zoo', description: '説明', createdAt: NOW }],
        updatedAt: NOW + 1,
      });
      // 任意の項目を消すと、キーごと無くなる。
      await updateCatalogLabel(h.repo, id, { layer: 'audience', description: null }, NOW + 2);
      const [item] = (await h.raw())?.items as RawRecord[];
      expect(Object.keys(item).sort()).toEqual(['createdAt', 'id', 'layer', 'value']);
      // 消すと空の一覧が残る。
      await removeCatalogLabel(h.repo, id, NOW + 3);
      expect(await h.raw()).toEqual({ items: [], updatedAt: NOW + 3 });
    });

    // 崩れた文書。どれも、足す・直す・消すを止める。
    it.each<[string, RawAddedLabelsRecord, string]>([
      ['崩れた項目が 1 個ある', { items: [stored('a', '甲'), { id: 'b', value: 5, note: 'x' }], updatedAt: BEFORE }, 'invalid_item'],
      ['id が重なる', docOf(stored('a', '甲'), stored('a', '乙')), 'invalid_item'],
      ['items が配列でない', { items: { 0: stored('a', '甲') }, updatedAt: BEFORE }, 'items_not_array'],
      ['items が無い', { updatedAt: BEFORE }, 'items_not_array'],
    ])('%s とき、足す・直す・消すはどれも失敗し、保存した文書は 1 文字も変わらない', async (_label, broken, reason) => {
      const h = setup(broken);
      // 項目の順番も含めて比べるため、文字列にして控える。
      const before = JSON.stringify(await h.raw());
      const operations = [
        () => addCatalogLabel(h.repo, { value: '丙', layer: 'equipment' }, NOW),
        () => updateCatalogLabel(h.repo, 'a', { layer: 'audience' }, NOW),
        () => removeCatalogLabel(h.repo, 'a', NOW),
      ];
      for (const operation of operations) {
        const error = await caught(operation());
        expect(error).toBeInstanceOf(BrokenLabelCatalogError);
        expect(error).toMatchObject({ reason });
        expect(JSON.stringify(await h.raw())).toBe(before);
      }
    });

    // ---- 同時に書く ----

    it('違う語を同時に 2 つ足すと、両方残る', async () => {
      const h = setup();
      const results = await Promise.all([
        addCatalogLabel(h.repo, { value: '甲', layer: 'equipment' }, NOW),
        addCatalogLabel(h.repo, { value: '乙', layer: 'audience' }, NOW),
      ]);
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      expect((await valuesOf(h)).sort()).toEqual(['乙', '甲'].sort());
    });

    it('同じ語（書き方だけが違う）を同時に 2 つ足すと、1 つだけ成功する', async () => {
      const h = setup();
      const results = await Promise.all([
        addCatalogLabel(h.repo, { value: 'ＶＲ', layer: 'equipment' }, NOW),
        addCatalogLabel(h.repo, { value: 'vr', layer: 'equipment' }, NOW),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === 'duplicate')).toHaveLength(1);
      expect(await valuesOf(h)).toHaveLength(1);
    });

    it('上限の 1 つ手前で同時に 2 つ足すと、1 つだけ成功し、上限を超えない', async () => {
      const h = setup(docOf(...many(MAX_ADDED_LABELS - 1)));
      const results = await Promise.all([
        addCatalogLabel(h.repo, { value: '甲', layer: 'equipment' }, NOW),
        addCatalogLabel(h.repo, { value: '乙', layer: 'equipment' }, NOW),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === 'limit')).toHaveLength(1);
      expect(await valuesOf(h)).toHaveLength(MAX_ADDED_LABELS);
    });

    it('同じ項目のタブと説明を同時に直すと、両方の変更が残る', async () => {
      const h = setup(docOf(stored('a', '甲')));
      const results = await Promise.all([
        updateCatalogLabel(h.repo, 'a', { layer: 'domain', domain: 'zoo' }, NOW),
        updateCatalogLabel(h.repo, 'a', { description: '新しい説明' }, NOW),
      ]);
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      expect((await h.raw())?.items).toEqual([
        stored('a', '甲', { layer: 'domain', domain: 'zoo', description: '新しい説明' }),
      ]);
    });

    it('同じ項目を同時に直して組み合わせが合わなくなる方は、相手の変更の後の完成形で断る', async () => {
      const h = setup(docOf(stored('a', '甲', { layer: 'domain', domain: 'zoo' })));
      // 施設タイプ別から移す変更と、施設タイプだけを変える変更。片方だけなら、どちらも正しい。
      const [moved, domainOnly] = await Promise.all([
        updateCatalogLabel(h.repo, 'a', { layer: 'audience' }, NOW),
        updateCatalogLabel(h.repo, 'a', { domain: 'shrine' }, NOW),
      ]);
      expect(moved.ok).toBe(true);
      expect(domainOnly).toMatchObject({ ok: false, reason: 'invalid_input' });
      expect((await h.raw())?.items).toEqual([stored('a', '甲', { layer: 'audience' })]);
    });

    // 直す方と消す方の、どちらが先に始まるかで結果が分かれる。どちらでも、消した項目は残らない。
    it.each([
      { order: '直す方が先', names: ['update', 'remove'], second: { ok: true } },
      { order: '消す方が先', names: ['remove', 'update'], second: { ok: false, reason: 'not_found' } },
    ] as const)('同じ項目を同時に直して消すと、消した項目は復活しない（$order）', async ({ names, second }) => {
      const h = setup(docOf(stored('a', '甲'), stored('b', '乙')));
      const operations = {
        update: () => updateCatalogLabel(h.repo, 'a', { description: '新しい説明' }, NOW),
        remove: () => removeCatalogLabel(h.repo, 'a', NOW),
      };
      const results = await Promise.all(names.map((name) => operations[name]()));
      expect(results[0].ok).toBe(true);
      expect(results[1]).toMatchObject(second);
      expect((await h.raw())?.items).toEqual([stored('b', '乙')]);
    });
  });
}

/** 偽の DB を使う Firestore 実装から、足したラベルの保存先を取り出す。initial は文書の位置に直接置く。 */
function createFirestoreLabelCatalogHarness(initial?: RawAddedLabelsRecord): LabelCatalogHarness {
  const { db, store } = createFakeFirestore();
  const path = `${FIRESTORE_ROOT}/labelCatalog/current`;
  if (initial) store.set(path, structuredClone(initial));
  return {
    repo: createFirestoreRepositories(db).labelCatalog,
    raw: async () => structuredClone(store.get(path)),
  };
}

/** memory 実装から、足したラベルの保存先を取り出す。get は保存値を正規化せずに複製して返すので、生データの読み口に使える。 */
function createMemoryLabelCatalogHarness(initial?: RawAddedLabelsRecord): LabelCatalogHarness {
  const repo = createMemoryRepositories({ labelCatalog: initial }).labelCatalog;
  return { repo, raw: async () => (await repo.get()) ?? undefined };
}

// ---------------------------------------------------------------------------
// 各実装での実行
// ---------------------------------------------------------------------------

// 実装ごとに、同じ共通試験を実行する。
describeRepositoriesContract('memory', createMemoryHarness);
describeRepositoriesContract('Firestore（偽の DB）', createFirestoreHarness);

// 索引の保存先は、memory の Repositories・Firestore（偽の DB）・検索側の memory 実装の 3 つすべてに当てる。
describeKnowledgeIndexStoreContract('data/memory', () => createMemoryRepositories().knowledgeIndex);
describeKnowledgeIndexStoreContract('Firestore（偽の DB）', createFirestoreKnowledgeIndexStore);
describeKnowledgeIndexStoreContract('search/testing の memory', () => createMemoryKnowledgeIndexStore());

// チャットの切り替えの保存先は、memory と Firestore（偽の DB）の両方に当てる。
describeChatControlContract('memory', createMemoryChatControlHarness);
describeChatControlContract('Firestore（偽の DB）', createFirestoreChatControlHarness);

// 足した定番のラベルの保存先も、memory と Firestore（偽の DB）の両方に当てる。
describeLabelCatalogContract('memory', createMemoryLabelCatalogHarness);
describeLabelCatalogContract('Firestore（偽の DB）', createFirestoreLabelCatalogHarness);
