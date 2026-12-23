import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore, type MemoryBlobSeed } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { ImageConversionBusyError, ImageConversionError, convertImage } from '@/lib/image/convert';
import { VERSIONED_IMAGE_CACHE_CONTROL, isVersionedImageKey, versionedImageKey } from '@/lib/image/keys';
import { SerialQueueTimeoutError } from '@/lib/image/serial';
import { IMAGE_BUSY_MESSAGE, IMAGE_CONVERSION_FAILED_MESSAGE, withImageTargetLock } from '@/lib/image/upload';
import type * as UploadModule from '@/lib/image/upload';
import type { Area } from '@/lib/types';
import { POST } from './route';
import type * as ConvertModule from '@/lib/image/convert';

// 変換の部品は本物を使い、サーバー側の失敗を試す場合だけ個別に差し替える
vi.mock('@/lib/image/convert', async (importOriginal) => {
  const original = await importOriginal<typeof ConvertModule>();
  return { ...original, convertImage: vi.fn(original.convertImage) };
});

// 同じ対象の順番待ちは本物を使い、混雑（待ちの打ち切り）を試す場合だけ個別に差し替える
vi.mock('@/lib/image/upload', async (importOriginal) => {
  const original = await importOriginal<typeof UploadModule>();
  return { ...original, withImageTargetLock: vi.fn(original.withImageTargetLock) };
});

const area = (id: string, extra: Partial<Area> = {}): Area => ({
  id,
  name: `エリア ${id}`,
  createdAt: 1,
  ...extra,
});

function setup(areas: Area[], blobSeed?: MemoryBlobSeed) {
  const repos = createMemoryRepositories({ areas });
  const blobs = createMemoryBlobStore(blobSeed);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  return { repos, blobs };
}

/** 試験の画像（本物）を、sharp でその場に作る。既定は 40×20 の単色。 */
async function image(format: 'png' | 'jpeg' | 'webp', width = 40, height = 20, background = '#3366cc') {
  return sharp({ create: { width, height, channels: 3, background } }).toFormat(format).toBuffer();
}

/** バイト列を、申告の MIME をつけたファイルにする。 */
const fileOf = (bytes: Uint8Array, type = 'image/png', name = 'm.png') => new File([new Uint8Array(bytes)], name, { type });

/** 本物の PNG のファイル。色を変えると中身（と版つきのキー）が変わる。 */
const pngFile = async (background = '#3366cc') => fileOf(await image('png', 40, 20, background));

function upload(areaId: string, fields: { file?: File; aspectRatio?: string }) {
  const form = new FormData();
  if (fields.file) form.append('file', fields.file);
  if (fields.aspectRatio !== undefined) form.append('aspectRatio', fields.aspectRatio);
  const request = new NextRequest(`http://localhost/api/areas/${areaId}/map`, {
    method: 'POST',
    body: form,
  });
  return POST(request, { params: Promise.resolve({ areaId }) });
}

/** 外から終わらせられる処理。 */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

// 差し替える前の withImageTargetLock（本物）。モックの実装を一度だけ確保しておく
const realWithImageTargetLock = vi.mocked(withImageTargetLock).getMockImplementation()!;

// nextLockCall が登録した「呼ばれたら解決する合図」の待ち列。先頭から 1 回の呼び出しにつき 1 つ使う
const lockCallSignals: Array<() => void> = [];

/**
 * 次に withImageTargetLock が呼ばれた（同じ対象の順番待ちに入った）ときに解決する Promise を返す。
 * 呼ぶたびに待ち列へ合図を 1 つ足し、呼び出しが来るたびに先頭の合図を解決してから本物を呼ぶ。
 * 2 回続けて呼べば、1 回目と 2 回目の呼び出しを到着順に別々に待てる。
 * 時間や繰り返し確認に頼らずに、要求が到着する順を決めるために使う。
 */
function nextLockCall(): Promise<void> {
  return new Promise<void>((resolve) => {
    lockCallSignals.push(resolve);
  });
}

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  vi.mocked(withImageTargetLock).mockImplementation((...args) => {
    lockCallSignals.shift()?.();
    return realWithImageTargetLock(...args);
  });
  logs = captureLogs();
});

afterEach(() => {
  // 待ち受けの残りと差し替えた実装を次の試験へ持ち越さない
  lockCallSignals.length = 0;
  vi.mocked(withImageTargetLock).mockImplementation(realWithImageTargetLock);
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
  vi.mocked(convertImage).mockClear();
  vi.mocked(withImageTargetLock).mockClear();
});

describe('POST /api/areas/[areaId]/map', () => {
  it('エリアが存在しなければ 404（何も保存しない）', async () => {
    const { blobs } = setup([]);
    const res = await upload('nope', { file: await pngFile(), aspectRatio: '1.5' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'area not found' });
    expect(blobs.keys()).toEqual([]);
  });

  // 保存先のキーを作れない形の ID は、記録があっても「見つからない」と同じ扱い（変換もしない）
  it.each(['_bad', 'a b', 'x'.repeat(65)])('ID %j は 404（何も保存しない）', async (id) => {
    const { blobs } = setup([area(id)]);
    const res = await upload(id, { file: await pngFile() });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'area not found' });
    expect(blobs.keys()).toEqual([]);
    expect(convertImage).not.toHaveBeenCalled();
  });

  // 申告の大きさ（Content-Length）が上限（10MB＋余裕 1MB）を超える要求は、本文を読み込む前に 413 で断る
  it('申告の Content-Length が上限を超えると 413（本文を読まず、何も保存しない）', async () => {
    const { repos, blobs } = setup([area('a1')]);
    const form = new FormData();
    form.append('file', await pngFile());
    const request = new NextRequest('http://localhost/api/areas/a1/map', {
      method: 'POST',
      body: form,
      headers: { 'content-length': String(11 * 1024 * 1024 + 1) },
    });
    const readForm = vi.spyOn(request, 'formData');
    const read = vi.spyOn(repos.areas, 'get');
    const res = await POST(request, { params: Promise.resolve({ areaId: 'a1' }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ success: false, error: 'ファイルサイズは 10MB 以下にしてください' });
    expect(readForm).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(blobs.keys()).toEqual([]);
  });

  it('申告の Content-Length が上限ちょうどなら、読み込んで登録まで進む', async () => {
    setup([area('a1')]);
    const form = new FormData();
    form.append('file', await pngFile());
    const request = new NextRequest('http://localhost/api/areas/a1/map', {
      method: 'POST',
      body: form,
      headers: { 'content-length': String(11 * 1024 * 1024) },
    });
    const readForm = vi.spyOn(request, 'formData');
    const res = await POST(request, { params: Promise.resolve({ areaId: 'a1' }) });
    expect(readForm).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });

  // multipart として読めない本文は、保存や変換の失敗（500）と分けて、入力の誤りの 400 にする
  it.each([
    ['JSON の本文', 'application/json', '{"file":"x"}'],
    ['区切りの合わない壊れた multipart', 'multipart/form-data; boundary=zzz', '--other\r\nbroken'],
  ])('%s は 400（固定の文言で、何も保存しない）', async (_label, contentType, body) => {
    const { repos, blobs } = setup([area('a1')]);
    const update = vi.spyOn(repos.areas, 'update');
    const request = new NextRequest('http://localhost/api/areas/a1/map', {
      method: 'POST',
      body,
      headers: { 'content-type': contentType },
    });
    const res = await POST(request, { params: Promise.resolve({ areaId: 'a1' }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は multipart/form-data で送ってください' });
    expect(blobs.keys()).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(convertImage).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'areas.map_invalid_body', error: expect.any(String) }),
    ]);
  });

  it('本文の読み取りの失敗が Error でなくても、内容を残して 400 にする', async () => {
    setup([area('a1')]);
    const request = new NextRequest('http://localhost/api/areas/a1/map', { method: 'POST', body: new FormData() });
    vi.spyOn(request, 'formData').mockRejectedValueOnce('raw failure');
    expect((await POST(request, { params: Promise.resolve({ areaId: 'a1' }) })).status).toBe(400);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'areas.map_invalid_body', error: 'raw failure' }),
    ]);
  });

  it('file がなければ 400', async () => {
    setup([area('a1')]);
    const res = await upload('a1', { aspectRatio: '1.5' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('file が必要です');
  });

  it('許可外の MIME は 400（変換の前に弾く）', async () => {
    const { blobs } = setup([area('a1')]);
    const res = await upload('a1', {
      file: new File(['x'], 'a.gif', { type: 'image/gif' }),
      aspectRatio: '1.5',
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('image/gif');
    expect(blobs.keys()).toEqual([]);
    expect(convertImage).not.toHaveBeenCalled();
  });

  it('10MB を超えると 400（変換の前に弾く）', async () => {
    const { blobs } = setup([area('a1')]);
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    const res = await upload('a1', { file: big, aspectRatio: '1.5' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('10MB');
    expect(blobs.keys()).toEqual([]);
    expect(convertImage).not.toHaveBeenCalled();
  });

  // PNG・JPEG・WebP のどれを送っても、WebP に変換して版つきのキーに image/webp で保存する
  it.each<['png' | 'jpeg' | 'webp', string]>([
    ['png', 'image/png'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ])('%s は WebP にして版つきのキーに保存し、記録を更新する', async (format, type) => {
    const { repos, blobs } = setup([area('a1')]);
    const res = await upload('a1', { file: fileOf(await image(format, 300, 100), type), aspectRatio: '3' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);

    const path = json.area.mapImagePath as string;
    expect(isVersionedImageKey(path)).toBe(true);
    expect(path.startsWith('areas/a1/')).toBe(true);
    expect(blobs.keys()).toEqual([path]);
    const stored = (await blobs.getBytes(path))!;
    // キーは保存した中身から作られている
    expect(path).toBe(versionedImageKey('area', 'a1', stored));
    expect((await blobs.head(path))?.contentType).toBe('image/webp');
    expect((await sharp(Buffer.from(stored)).metadata()).format).toBe('webp');
    expect(json.area.mapAspectRatio).toBe(3);
    expect(await repos.areas.get('a1')).toEqual(json.area);
  });

  // 縦横比は変換した後の実寸から計算する。画面が送った値が違っても、無くても、実寸の値になる
  it.each([
    ['画面が違う値を送った', '1.5'],
    ['画面が値を送らなかった', undefined],
    ['画面が数値でない値を送った', 'abc'],
  ])('%s場合も、縦横比は実寸から計算する', async (_label, aspectRatio) => {
    const { repos } = setup([area('a1')]);
    const res = await upload('a1', { file: fileOf(await image('png', 2000, 2800)), aspectRatio });
    expect(res.status).toBe(200);
    expect((await repos.areas.get('a1'))?.mapAspectRatio).toBe(2000 / 2800);
  });

  // 向きを直した後・縮めた後の実寸を使う（EXIF の向き 6 で 40×20 は 20×40、長辺 4096px を超えれば縮む）
  it('縦横比は、向きを直して縮めた後の実寸から計算する', async () => {
    const { repos, blobs } = setup([area('a1')]);
    const rotated = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#888' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await upload('a1', { file: fileOf(rotated, 'image/jpeg'), aspectRatio: '2' })).status).toBe(200);
    expect((await repos.areas.get('a1'))?.mapAspectRatio).toBe(0.5);

    const wide = await image('png', 5000, 1000);
    expect((await upload('a1', { file: fileOf(wide), aspectRatio: '5' })).status).toBe(200);
    const path = (await repos.areas.get('a1'))!.mapImagePath!;
    const meta = await sharp(Buffer.from((await blobs.getBytes(path))!)).metadata();
    expect([meta.width, meta.height]).toEqual([4096, 819]);
    expect((await repos.areas.get('a1'))?.mapAspectRatio).toBe(4096 / 819);
  });

  // 申告の MIME は信用しない。中身で判定する
  it.each<[string, Uint8Array]>([
    ['画像でないバイト', Buffer.from('this is not an image')],
    [
      'SVG',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'),
    ],
  ])('PNG と申告された%sは 400（何も保存せず、記録も変えない）', async (_label, bytes) => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.png', mapAspectRatio: 1 })], {
      'areas/a1.png': { body: 'old', contentType: 'image/png' },
    });
    const res = await upload('a1', { file: fileOf(bytes), aspectRatio: '1' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      error: 'ファイルの中身が PNG / JPEG / WebP の画像ではありません',
    });
    expect(blobs.keys()).toEqual(['areas/a1.png']);
    expect(await repos.areas.get('a1')).toMatchObject({ mapImagePath: 'areas/a1.png', mapAspectRatio: 1 });
  });

  it('途中で切れた PNG は 400（画像として読めない）', async () => {
    const { blobs } = setup([area('a1')]);
    const full = await sharp({
      create: { width: 200, height: 200, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } },
    })
      .png()
      .toBuffer();
    const res = await upload('a1', { file: fileOf(full.subarray(0, Math.floor(full.length * 0.6))) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('画像を読み込めませんでした（ファイルが壊れている可能性があります）');
    expect(blobs.keys()).toEqual([]);
  });

  // 中身が JPEG なら、PNG と申告されていても JPEG として変換する
  it('PNG と申告された JPEG は、中身どおりに変換して保存する', async () => {
    const { blobs } = setup([area('a1')]);
    const res = await upload('a1', { file: fileOf(await image('jpeg'), 'image/png') });
    expect(res.status).toBe(200);
    expect(blobs.keys()).toHaveLength(1);
  });

  // 変換がサーバー側で失敗したら 500 の固定の文言。元の形式でも保存せず、記録も変えない
  it('変換の失敗は 500（何も保存せず、記録も変えない）', async () => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.png', mapAspectRatio: 1 })], {
      'areas/a1.png': { body: 'old', contentType: 'image/png' },
    });
    vi.mocked(convertImage).mockRejectedValueOnce(new ImageConversionError('internal detail'));
    const res = await upload('a1', { file: await pngFile() });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_CONVERSION_FAILED_MESSAGE });
    expect(blobs.keys()).toEqual(['areas/a1.png']);
    expect(await repos.areas.get('a1')).toMatchObject({ mapImagePath: 'areas/a1.png', mapAspectRatio: 1 });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'image.conversion_failed', source: 'areas:[id]:map:POST' }),
    ]);
  });

  it('レスポンスの area は normalize 済み（spotsRevision: 0 が付く）', async () => {
    setup([area('a1')]);
    const res = await upload('a1', { file: await pngFile(), aspectRatio: '2' });
    expect((await res.json()).area.spotsRevision).toBe(0);
  });

  it('保存時に image/webp と、版つきのキー用のキャッシュの指定を付ける', async () => {
    const { blobs } = setup([area('a1')]);
    const put = vi.spyOn(blobs, 'put');
    await upload('a1', { file: await pngFile(), aspectRatio: '1' });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][2]).toEqual({
      contentType: 'image/webp',
      cacheControl: VERSIONED_IMAGE_CACHE_CONTROL,
    });
  });

  // 旧形式のキーの画像から差し替えると、記録の更新の後で古い方を消す（ほかのオブジェクトは残す）
  it('旧形式のマップから差し替えると、記録の更新の後で古い方を消す', async () => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.jpg', mapAspectRatio: 1 })], {
      'areas/a1.jpg': { body: 'old', contentType: 'image/jpeg' },
      'areas/a2.jpg': { body: 'other', contentType: 'image/jpeg' },
    });
    // 削除が呼ばれた時点で、記録がすでに新しいキーを指していること（中身の削除は本物のまま行う）
    const realDelete = blobs.delete.bind(blobs);
    let pathWhenDeleted: string | undefined;
    const deleteSpy = vi.spyOn(blobs, 'delete').mockImplementation(async (key) => {
      pathWhenDeleted = (await repos.areas.get('a1'))?.mapImagePath;
      return realDelete(key);
    });
    const res = await upload('a1', { file: await pngFile(), aspectRatio: '2' });
    expect(res.status).toBe(200);
    const newPath = (await repos.areas.get('a1'))!.mapImagePath!;
    expect(isVersionedImageKey(newPath)).toBe(true);
    expect(blobs.keys()).toEqual([newPath, 'areas/a2.jpg']);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('areas/a1.jpg');
    expect(pathWhenDeleted).toBe(newPath);
  });

  // 版つきのキーから、別の中身の画像に差し替えると、古い版を消す
  it('版つきのマップを別の画像に差し替えると、古い版を消す', async () => {
    const { repos, blobs } = setup([area('a1')]);
    await upload('a1', { file: await pngFile('#111111') });
    const first = (await repos.areas.get('a1'))!.mapImagePath!;
    await upload('a1', { file: await pngFile('#eeeeee') });
    const second = (await repos.areas.get('a1'))!.mapImagePath!;
    expect(second).not.toBe(first);
    expect(blobs.keys()).toEqual([second]);
  });

  // 中身が同じ画像を登録し直すと、キーも同じなので何も消さない
  it('同じ画像の登録し直しでは、何も消さない', async () => {
    const { repos, blobs } = setup([area('a1')]);
    const file = await pngFile();
    expect((await upload('a1', { file })).status).toBe(200);
    const path = (await repos.areas.get('a1'))!.mapImagePath!;
    const del = vi.spyOn(blobs, 'delete');
    expect((await upload('a1', { file })).status).toBe(200);
    expect(del).not.toHaveBeenCalled();
    expect(blobs.keys()).toEqual([path]);
    expect((await repos.areas.get('a1'))?.mapImagePath).toBe(path);
  });

  it('旧マップの削除に失敗してもアップロードは成功する', async () => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.jpg' })], {
      'areas/a1.jpg': { body: 'old', contentType: 'image/jpeg' },
    });
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('boom'));
    const res = await upload('a1', { file: await pngFile(), aspectRatio: '2' });
    expect(res.status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'image.delete_failed', source: 'areas:[id]:map:POST', error: 'boom' }),
    ]);
    expect(isVersionedImageKey((await repos.areas.get('a1'))!.mapImagePath!)).toBe(true);
  });

  it('保存に失敗したら 500（エリアは更新しない）', async () => {
    const { repos, blobs } = setup([area('a1')]);
    vi.spyOn(blobs, 'put').mockRejectedValueOnce(new Error('boom'));
    const res = await upload('a1', { file: await pngFile(), aspectRatio: '2' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to upload map image' });
    expect((await repos.areas.get('a1'))?.mapImagePath).toBeUndefined();
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.map_upload_failed', error: expect.objectContaining({ message: 'boom' }) }),
    ]);
  });

  // 記録の更新に失敗したら、古い画像は残し、いま保存した新しい画像は消す
  it('記録の更新に失敗したら 500（古い画像は残り、新しい画像は消える）', async () => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.png', mapAspectRatio: 1 })], {
      'areas/a1.png': { body: 'old', contentType: 'image/png' },
    });
    vi.spyOn(repos.areas, 'update').mockRejectedValueOnce(new Error('db down'));
    const res = await upload('a1', { file: await pngFile(), aspectRatio: '2' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to upload map image' });
    expect(blobs.keys()).toEqual(['areas/a1.png']);
    expect(await repos.areas.get('a1')).toMatchObject({ mapImagePath: 'areas/a1.png', mapAspectRatio: 1 });
  });

  // 変換の順番待ち・同じエリアの順番待ちが長すぎたら 503（何も保存しない）
  it('変換の順番待ちが長すぎたら 503', async () => {
    const { blobs } = setup([area('a1')]);
    vi.mocked(convertImage).mockRejectedValueOnce(new ImageConversionBusyError());
    const res = await upload('a1', { file: await pngFile() });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_BUSY_MESSAGE });
    expect(blobs.keys()).toEqual([]);
  });

  it('同じエリアの順番待ちが長すぎたら 503', async () => {
    const { repos, blobs } = setup([area('a1')]);
    vi.mocked(withImageTargetLock).mockRejectedValueOnce(new SerialQueueTimeoutError('image-target:area-map:a1'));
    const res = await upload('a1', { file: await pngFile() });
    expect(res.status).toBe(503);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'areas.map_busy', error: expect.any(String) }),
    ]);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_BUSY_MESSAGE });
    expect(blobs.keys()).toEqual([]);
    expect((await repos.areas.get('a1'))?.mapImagePath).toBeUndefined();
  });

  // 順番が来たときにエリアが消えていたら 404（何も保存しない）
  it('変換している間にエリアが消されたら 404', async () => {
    const { repos, blobs } = setup([area('a1')]);
    vi.spyOn(repos.areas, 'get').mockResolvedValueOnce(area('a1')).mockResolvedValueOnce(null);
    const res = await upload('a1', { file: await pngFile() });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'area not found' });
    expect(blobs.keys()).toEqual([]);
  });

  // 「前の画像」は、順番が来たときに読み直した記録の値を使う（最初に読んだ古い値は使わない）
  it('前の画像は、順番が来たときに読み直した値を使う', async () => {
    const { repos, blobs } = setup([area('a1', { mapImagePath: 'areas/a1.jpg', mapAspectRatio: 1 })], {
      'areas/a1.jpg': { body: 'current', contentType: 'image/jpeg' },
      'areas/a1.png': { body: 'stale', contentType: 'image/png' },
    });
    // 最初の確認では、古い記録（a1.png を指す）が返ったことにする
    vi.spyOn(repos.areas, 'get').mockResolvedValueOnce(area('a1', { mapImagePath: 'areas/a1.png' }));
    const res = await upload('a1', { file: await pngFile() });
    expect(res.status).toBe(200);
    const newPath = (await repos.areas.get('a1'))!.mapImagePath!;
    expect(blobs.keys()).toEqual(['areas/a1.png', newPath]);
  });

  // 競合 1：同じ中身の 2 つの登録が同時に来て、片方の記録の更新が失敗しても、記録が指す画像は残る
  it('同じ中身の同時の登録で片方が失敗しても、記録が指す画像は残る', async () => {
    const { repos, blobs } = setup([area('a1')]);
    const update = repos.areas.update.bind(repos.areas);
    vi.spyOn(repos.areas, 'update')
      .mockImplementationOnce(update)
      .mockRejectedValueOnce(new Error('db down'));
    const file = await pngFile();
    const [first, second] = await Promise.all([upload('a1', { file }), upload('a1', { file })]);
    expect([first.status, second.status].sort()).toEqual([200, 500]);
    const path = (await repos.areas.get('a1'))!.mapImagePath!;
    expect(isVersionedImageKey(path)).toBe(true);
    expect(blobs.keys()).toEqual([path]);
  });

  // 競合 2：K0 から K1 への差し替えと、K0 に戻す登録が同時に来ても、記録が指す画像は残る
  it('古い版に戻す登録が同時に来ても、記録が指す画像は残る', async () => {
    const { repos, blobs } = setup([area('a1')]);
    const fileK0 = await pngFile('#111111');
    const fileK1 = await pngFile('#eeeeee');
    expect((await upload('a1', { file: fileK0 })).status).toBe(200);
    const k0 = (await repos.areas.get('a1'))!.mapImagePath!;
    // K1 の保存を止めておき、K0 に戻す登録が順番待ちに入ってから再開する
    const put = blobs.put.bind(blobs);
    const k1Saving = gate();
    vi.spyOn(blobs, 'put').mockImplementationOnce(async (...args) => {
      await k1Saving.opened;
      return put(...args);
    });
    // K1 への差し替えが同じ対象の順番待ちに入った後で、K0 に戻す登録を始める（到着の順を決めておく）
    vi.mocked(withImageTargetLock).mockClear();
    const k1Queued = nextLockCall();
    const k0Queued = nextLockCall();
    const toK1Pending = upload('a1', { file: fileK1 });
    await k1Queued;
    const backToK0Pending = upload('a1', { file: fileK0 });
    await k0Queued;
    k1Saving.open();
    const [toK1, backToK0] = await Promise.all([toK1Pending, backToK0Pending]);
    expect([toK1.status, backToK0.status]).toEqual([200, 200]);
    const current = (await repos.areas.get('a1'))!.mapImagePath!;
    expect(current).toBe(k0);
    expect(blobs.keys()).toEqual([current]);
  });
});
