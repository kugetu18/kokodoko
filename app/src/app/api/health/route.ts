/**
 * 死活確認。Cloud Run の起動確認と定期 ping の宛先。
 *
 * GET / HEAD → 200 `{ "status": "ok" }`
 *
 * DB・LLM・検索・Blob・env には触れない（env が無くても 200 を返す）。
 * 返す情報は status だけ。内部情報を増やさない。
 * 応答は CDN などにキャッシュさせない（no-store）。
 */
export const dynamic = 'force-dynamic';

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
} as const;

export function GET() {
  return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: HEADERS });
}

export function HEAD() {
  return new Response(null, { status: 200, headers: HEADERS });
}
