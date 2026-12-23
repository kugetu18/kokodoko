/**
 * Area.spotsRevision のインクリメントヘルパ。
 *
 * Stage1（チャット API）の Context Cache キーに含まれる版数。スポット書き込み API
 * （POST/PATCH/DELETE）の成功後に呼び出すと、次のチャットリクエストで cache miss が
 * 起きて Stage1 入力が再構築される。
 *
 * 失敗時は warn ログのみ出して握りつぶす。spots API の主処理は既に成功している前提を
 * 維持し、cache 無効化の遅延は TTL（1 時間）が補う。
 */
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';

export async function incrementSpotsRevision(areaId: string): Promise<void> {
  if (!areaId) return;
  try {
    await getRepositories().areas.incrementSpotsRevision(areaId);
  } catch (err) {
    await logger.warn({
      event: 'area.revision_increment_failed',
      areaId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
