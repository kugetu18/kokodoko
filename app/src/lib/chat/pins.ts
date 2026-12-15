// Stage2 が返したスポット ID の検証と、fallbackSpotId の分離。
import type { AiSpotMention } from './types';

/**
 * Stage2 が言及した spotIds を「エリア内実在 ID 集合 + fallbackSpotId」で検証する。
 * ハルシネーション ID と無関係 ID を排除し、順序は Stage2 の出力順を保持。
 */
export function filterValidSpotIds(
  candidates: AiSpotMention[],
  validSpotIds: Set<string>,
  fallbackSpotId: string | undefined
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { id } of candidates) {
    if (seen.has(id)) continue;
    if (id === fallbackSpotId || validSpotIds.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * AI 出力の spotIds から fallbackSpotId を分離してレスポンス形に整形。
 * 来館者 UI 側で「通常ピン」と「案内窓口ピン」を別扱いできるようにする。
 */
export function splitFallbackFromSpotIds(
  aiSpotIds: string[],
  fallbackSpotId: string | undefined
): { spotIds: string[]; fallbackSpotId?: string } {
  if (fallbackSpotId && aiSpotIds.includes(fallbackSpotId)) {
    return {
      spotIds: aiSpotIds.filter((id) => id !== fallbackSpotId),
      fallbackSpotId,
    };
  }
  return { spotIds: aiSpotIds };
}
