/**
 * ナレッジ投入 / 一覧取得。
 *
 * GET  /api/knowledge[?areaId=...] → 投入済みナレッジ一覧
 *   - areaId 指定あり：該当エリアのみ（横断 `_global` は含めない。横断は /admin/knowledge で別途管理）
 *   - areaId 指定なし：全件
 * POST /api/knowledge → { title, content, areaId } を受け取り
 *   1. BlobStore の knowledge/{areaId}/{docId}.txt に本文保存
 *   2. 検索の索引に登録（KnowledgeIndexer.upsert。areaId で絞り込めるように登録される）。
 *      戻り値が indexed なら syncStatus: synced、accepted（反映は非同期）なら pending で保存する
 *   3. Repository に KnowledgeDoc レコードを保存
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import {
  badRequest,
  checkOptionalString,
  INVALID_JSON_MESSAGE,
  isValidEntityId,
  readJsonObject,
} from '@/lib/adminInput';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { getBlobStore, InvalidBlobKeyError } from '@/lib/blob';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { generateId } from '@/lib/id';
import {
  buildTextPath,
  CONTENT_TOO_LONG_MESSAGE,
  MAX_CONTENT_CHARS,
  MAX_TITLE_CHARS,
  TITLE_TOO_LONG_MESSAGE,
} from '@/lib/knowledge/paths';
import { syncPendingKnowledgeDocs } from '@/lib/knowledge/sync';
import { logger } from '@/lib/logger';
import { GENERIC_UPSERT_FAILURE_MESSAGE, getKnowledgeSearch, KnowledgeSearchError } from '@/lib/search';
import type { KnowledgeDoc } from '@/lib/types';

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const areaIdFilter = url.searchParams.get('areaId') ?? undefined;

    // 並び順（createdAt 降順、同値なら id 昇順）は Repository の契約。
    const { knowledgeDocs } = getRepositories();
    const firestoreDocs = await knowledgeDocs.list(
      areaIdFilter ? { areaId: areaIdFilter } : undefined
    );

    // pending のドキュメントが 1件でもあれば、索引側の反映状況を確認して synced に更新する
    // （Repository にも反映する）。確認に失敗しても Repository の値で応答する。
    const docs = await syncPendingKnowledgeDocs(firestoreDocs, 'knowledge:GET');
    return NextResponse.json({ success: true, docs });
  } catch (error) {
    await logger.error({ event: 'knowledge.list_failed', error: formatError(error) });
    return NextResponse.json(
      { success: false, error: 'failed to list knowledge' },
      { status: 500 }
    );
  }
}

/** 本文で指定されたエリアの ID が使えない・エリアが無いときの文言。 */
const INVALID_AREA_ID_MESSAGE = 'invalid areaId';

/** 本文: { title, content, areaId }（型は実行時に確かめる）。横断ナレッジは areaId に GLOBAL_AREA_ID を指定する。 */
export async function POST(request: NextRequest) {
  try {
    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);

    // 各項目の型。trim の後に空なら「無い」と同じ扱い。
    const checkedTitle = checkOptionalString(body.title, 'title');
    if (!checkedTitle.ok) return badRequest(checkedTitle.error);
    const checkedContent = checkOptionalString(body.content, 'content');
    if (!checkedContent.ok) return badRequest(checkedContent.error);
    const checkedAreaId = checkOptionalString(body.areaId, 'areaId');
    if (!checkedAreaId.ok) return badRequest(checkedAreaId.error);
    const title = checkedTitle.value;
    const content = checkedContent.value;
    const areaId = checkedAreaId.value;
    if (!title || !content) return badRequest('title / content は必須です');
    if (title.length > MAX_TITLE_CHARS) return badRequest(TITLE_TOO_LONG_MESSAGE);
    if (content.length > MAX_CONTENT_CHARS) return badRequest(CONTENT_TOO_LONG_MESSAGE);
    if (!areaId) {
      // 横断ナレッジは GLOBAL_AREA_ID を明示的に渡してもらう（クライアント側でセット）
      return badRequest('areaId は必須です（横断ナレッジは "_global" を指定）');
    }

    // areaId は保存先のキー（knowledge/<areaId>/…）の一部になる。横断の予約値のほかは ID の形に限り、
    // '/' を含む値などでキーの階層がずれないようにする。エリアが実在しなければ登録しない。
    if (areaId !== GLOBAL_AREA_ID) {
      if (!isValidEntityId(areaId) || !(await getRepositories().areas.get(areaId))) {
        return badRequest(INVALID_AREA_ID_MESSAGE);
      }
    }

    const id = generateId('know');
    const textPath = buildTextPath(areaId, id);

    // 1. BlobStore にテキスト本体保存（タイトルを文書冒頭に含める）
    await getBlobStore().put(textPath, `${title}\n\n${content}\n`, {
      contentType: 'text/plain; charset=utf-8',
    });

    // 2. 索引に登録する。反映済み（indexed）なら synced、受け付けのみ（accepted）なら pending。
    //    失敗は syncStatus: 'failed' として記録する。
    //    KnowledgeSearchError の message は利用者に返してよい中立な文言。それ以外（設定の誤りなど）は
    //    固定文言にし、詳細はサーバーログにだけ出す。
    let syncStatus: KnowledgeDoc['syncStatus'] = 'pending';
    let syncedAt: number | undefined;
    let syncError: string | undefined;
    try {
      const result = await getKnowledgeSearch().upsert({
        docId: id,
        areaId,
        source: { key: textPath },
      });
      if (result.status === 'indexed') {
        syncStatus = 'synced';
        syncedAt = Date.now();
      }
    } catch (err) {
      await logger.error({ event: 'knowledge.index_failed', operation: 'create', error: formatError(err) });
      syncStatus = 'failed';
      // KnowledgeSearchError 以外の失敗（設定の誤りなど）は固定文言にする。詳細はログにだけ出す。
      syncError = err instanceof KnowledgeSearchError ? err.message : GENERIC_UPSERT_FAILURE_MESSAGE;
    }

    // 3. Repository に登録
    const doc: KnowledgeDoc = {
      id,
      title,
      gcsPath: textPath,
      areaId,
      syncStatus,
      ...(syncedAt !== undefined ? { syncedAt } : {}),
      ...(syncError ? { syncError } : {}),
      createdAt: Date.now(),
    };
    await getRepositories().knowledgeDocs.save(doc);

    return NextResponse.json({ success: true, doc });
  } catch (error) {
    // areaId の形は先に確かめているが、キーの検証（'..'、バックスラッシュ、空セグメントなど）で弾かれた場合も 400 にする
    // （BlobStore への書き込み前に投げられるため、中途半端な保存は残らない）。
    if (error instanceof InvalidBlobKeyError) {
      return badRequest(INVALID_AREA_ID_MESSAGE);
    }
    await logger.error({ event: 'knowledge.create_failed', error: formatError(error) });
    return NextResponse.json(
      { success: false, error: 'failed to ingest knowledge' },
      { status: 500 }
    );
  }
}
