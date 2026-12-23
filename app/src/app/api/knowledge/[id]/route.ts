/**
 * ナレッジ単体の取得 / 更新 / 削除。
 *
 * GET    /api/knowledge/[id] → メタ情報 + 本文（BlobStore）
 * PATCH  /api/knowledge/[id] → title / content を更新（areaId は変更不可）
 *   1. BlobStore のテキスト本体を上書き（同一キー）
 *   2. 索引を更新（KnowledgeIndexer.upsert。同一 docId なので「更新」扱い）
 *   3. Repository の title 更新 + syncStatus を upsert の戻り値で更新
 *      （indexed なら synced + syncedAt、accepted なら pending。実装によっては反映待ちになる）
 * DELETE /api/knowledge/[id] → 以下の順で削除：
 *   1. 索引のドキュメント（KnowledgeIndexer.removeBySource。回答の根拠に残らないように最初に消す）
 *   2. BlobStore のテキスト本体
 *   3. Repository の KnowledgeDoc レコード
 *
 * 索引の削除に失敗した場合は本文 / レコードも残し、リトライ可能な状態を保つ。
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
import { getBlobStore, getText } from '@/lib/blob';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import {
  CONTENT_TOO_LONG_MESSAGE,
  MAX_CONTENT_CHARS,
  MAX_TITLE_CHARS,
  TITLE_TOO_LONG_MESSAGE,
} from '@/lib/knowledge/paths';
import { logger } from '@/lib/logger';
import { GENERIC_UPSERT_FAILURE_MESSAGE, getKnowledgeSearch, KnowledgeSearchError } from '@/lib/search';
import type { KnowledgeDoc } from '@/lib/types';

type Params = { params: Promise<{ id: string }> };

/** ナレッジが無いときの応答。保存先の ID の形でない id も、存在しないナレッジと同じ扱いにする。 */
const notFound = () => NextResponse.json({ success: false, error: 'not found' }, { status: 404 });

/**
 * 500 の応答。保存先や検索の SDK の例外の文言（プロジェクトやバケットのパスなど）は返さず、固定の文言にする。
 * KnowledgeSearchError の message だけは、利用者に返してよい中立な文言として返す。詳細はログにだけ出す。
 */
function serverError(error: unknown, fallback: string) {
  const message = error instanceof KnowledgeSearchError ? error.message : fallback;
  return NextResponse.json({ success: false, error: message }, { status: 500 });
}

/**
 * BlobStore から本文テキストを取得し、ファイル冒頭の `タイトル\n\n` を除いた本文部分を返す。
 * 本文が無ければ null。
 */
async function loadKnowledgeContent(gcsPath: string, title: string): Promise<string | null> {
  const raw = await getText(getBlobStore(), gcsPath);
  if (raw === null) return null;
  // 投入時は `${title}\n\n${content}\n` の形式で書き込んでいる（POST /api/knowledge を参照）
  const prefix = `${title}\n\n`;
  if (raw.startsWith(prefix)) {
    return raw.slice(prefix.length).replace(/\n$/, '');
  }
  return raw.replace(/\n$/, '');
}

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    if (!isValidEntityId(id)) return notFound();
    const doc = await getRepositories().knowledgeDocs.get(id);
    if (!doc) return notFound();
    const content = await loadKnowledgeContent(doc.gcsPath, doc.title);
    if (content === null) {
      // 記録はあるが本文が無い。ストアの内部の文言は返さず、この状態を表す固定の文言にする
      await logger.error({ event: 'knowledge.body_not_found', gcsPath: doc.gcsPath });
      return NextResponse.json({ success: false, error: 'knowledge body not found' }, { status: 500 });
    }
    return NextResponse.json({ success: true, doc, content });
  } catch (error) {
    await logger.error({ event: 'knowledge.read_failed', error: formatError(error) });
    return serverError(error, 'failed to load knowledge');
  }
}

/**
 * 本文: { title?, content }（型は実行時に確かめる）。title を省略すると今のタイトルのまま。
 * areaId は受け取らない（エリア変更は削除→再登録で対応）。
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    if (!isValidEntityId(id)) return notFound();
    const { knowledgeDocs } = getRepositories();
    const current = await knowledgeDocs.get(id);
    if (!current) return notFound();

    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);
    // 各項目の型。trim の後に空なら「無い」と同じ扱い。
    const checkedTitle = checkOptionalString(body.title, 'title');
    if (!checkedTitle.ok) return badRequest(checkedTitle.error);
    const checkedContent = checkOptionalString(body.content, 'content');
    if (!checkedContent.ok) return badRequest(checkedContent.error);
    const title = checkedTitle.value ?? current.title;
    const content = checkedContent.value;
    if (!title || !content) return badRequest('title / content は必須です');
    if (title.length > MAX_TITLE_CHARS) return badRequest(TITLE_TOO_LONG_MESSAGE);
    if (content.length > MAX_CONTENT_CHARS) return badRequest(CONTENT_TOO_LONG_MESSAGE);

    // 1. 本文の上書き（同一キー）
    await getBlobStore().put(current.gcsPath, `${title}\n\n${content}\n`, {
      contentType: 'text/plain; charset=utf-8',
    });

    // 2. 索引を更新（同じ docId が更新される。areaId は不変）。
    //    indexed なら synced、accepted なら pending。
    //    KnowledgeSearchError の message は利用者に返してよい中立な文言。それ以外（設定の誤りなど）は
    //    固定文言にし、詳細はサーバーログにだけ出す。
    let syncStatus: KnowledgeDoc['syncStatus'] = 'pending';
    let syncedAt: number | null = null;
    let syncError: string | undefined;
    try {
      const result = await getKnowledgeSearch().upsert({
        docId: current.id,
        areaId: current.areaId,
        source: { key: current.gcsPath },
      });
      if (result.status === 'indexed') {
        syncStatus = 'synced';
        syncedAt = Date.now();
      }
    } catch (err) {
      await logger.error({ event: 'knowledge.index_failed', operation: 'update', error: formatError(err) });
      syncStatus = 'failed';
      // KnowledgeSearchError 以外の失敗（設定の誤りなど）は固定文言にする。詳細はログにだけ出す。
      syncError = err instanceof KnowledgeSearchError ? err.message : GENERIC_UPSERT_FAILURE_MESSAGE;
    }

    // 3. Repository 更新（syncedAt は synced のときだけ、syncError は失敗時のみ）
    // （null = フィールド削除。syncedAt は synced でなければ削除、syncError は失敗でなければ削除）
    const refreshed = await knowledgeDocs.update(id, {
      title,
      syncStatus,
      syncedAt,
      syncError: syncError || null,
    });
    return NextResponse.json({ success: true, doc: refreshed, content });
  } catch (error) {
    await logger.error({ event: 'knowledge.update_failed', error: formatError(error) });
    return serverError(error, 'failed to update knowledge');
  }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    if (!isValidEntityId(id)) return notFound();
    const { knowledgeDocs } = getRepositories();
    const doc = await knowledgeDocs.get(id);
    if (!doc) return notFound();
    // 1. 索引からまず削除（失敗したらここで停止し、ローカルは保持。応答は KnowledgeSearchError の中立な文言）
    await getKnowledgeSearch().removeBySource({ key: doc.gcsPath });

    // 2. 本文の削除
    try {
      await getBlobStore().delete(doc.gcsPath);
    } catch (e) {
      // 本文の削除失敗はログのみ（レコードは消して整合性を取る）
      await logger.warn({
        event: 'knowledge.body_delete_failed',
        error: e instanceof Error ? e.message : String(e),
      });
    }

    // 3. Repository のレコード削除
    await knowledgeDocs.delete(id);

    return NextResponse.json({ success: true });
  } catch (error) {
    await logger.error({ event: 'knowledge.delete_failed', error: formatError(error) });
    return serverError(error, 'failed to delete knowledge');
  }
}
