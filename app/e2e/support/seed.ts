import type { APIRequestContext } from '@playwright/test';
import sharp from 'sharp';

export interface SeededVenue {
  areaId: string;
  // エリア名。来館者画面では、地図の画像の代替テキストになる
  areaName: string;
  spot: { id: string; name: string };
  anchor: { id: string };
}

// 試験で使うスポットの名前（画面のピンとチップの名前の照合に使う）
export const SPOT_NAME = '試験用の展示室';

// 管理 API の応答のうち、データの投入で使う項目だけを取り出す。
// 応答が成功でなければ、どの呼び出しが何で失敗したかを出して、試験を落とす
async function postOrThrow<T>(
  request: APIRequestContext,
  path: string,
  options: { data: object } | { multipart: Record<string, { name: string; mimeType: string; buffer: Buffer }> },
): Promise<T> {
  const response = await request.post(path, options);
  if (!response.ok()) {
    throw new Error(`POST ${path} が失敗しました: ${response.status()} ${await response.text()}`);
  }
  const body = (await response.json()) as { success?: boolean } & T;
  if (body.success !== true) {
    throw new Error(`POST ${path} の応答が成功ではありません: ${JSON.stringify(body)}`);
  }
  return body;
}

// 地図の画像。バイナリのファイルを置かず、試験の中で作る
async function createMapPng(): Promise<Buffer> {
  return sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 235, g: 240, b: 225 } },
  })
    .png()
    .toBuffer();
}

/**
 * 開発モードの管理 API で、試験ごとに新しいエリアを作り、地図・スポット・QR の行き先（アンカー）を置く。
 * 保存先はメモリ上で、開発サーバーを止めれば消えるので、片付けはしない。
 */
export async function seedVenue(request: APIRequestContext): Promise<SeededVenue> {
  const areaName = `試験用の会場 ${Date.now()}`;
  const { area } = await postOrThrow<{ area: { id: string } }>(request, '/api/areas', {
    data: { name: areaName },
  });

  await postOrThrow<unknown>(request, `/api/areas/${area.id}/map`, {
    multipart: { file: { name: 'map.png', mimeType: 'image/png', buffer: await createMapPng() } },
  });

  const { spot } = await postOrThrow<{ spot: { id: string; name: string } }>(request, '/api/spots', {
    data: { areaId: area.id, name: SPOT_NAME, labels: ['展示'], position: { x: 0.6, y: 0.4 } },
  });

  const { anchor } = await postOrThrow<{ anchor: { id: string } }>(request, '/api/anchors', {
    data: { areaId: area.id, label: '入口', position: { x: 0.2, y: 0.8 } },
  });

  return { areaId: area.id, areaName, spot: { id: spot.id, name: spot.name }, anchor: { id: anchor.id } };
}
