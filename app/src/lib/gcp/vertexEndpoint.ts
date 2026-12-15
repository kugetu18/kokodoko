/**
 * ログ用: Gemini（Vertex AI）の接続先のホスト名。location が global なら aiplatform.googleapis.com、
 * us / eu は多地域エンドポイントの aiplatform.{location}.rep.googleapis.com（@google/genai と同じ）、
 * それ以外は {location}-aiplatform.googleapis.com。プロジェクト ID は含めない。
 */
export function describeGeminiEndpointHost(location: string): string {
  if (location === 'global') return 'aiplatform.googleapis.com';
  if (location === 'us' || location === 'eu') return `aiplatform.${location}.rep.googleapis.com`;
  return `${location}-aiplatform.googleapis.com`;
}
