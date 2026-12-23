import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore, type MemoryBlobSeed } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { ImageConversionBusyError, ImageConversionTimeoutError, convertImage } from '@/lib/image/convert';
import { VERSIONED_IMAGE_CACHE_CONTROL, isVersionedImageKey, versionedImageKey } from '@/lib/image/keys';
import { SerialQueueTimeoutError } from '@/lib/image/serial';
import { IMAGE_BUSY_MESSAGE, IMAGE_CONVERSION_FAILED_MESSAGE, withImageTargetLock } from '@/lib/image/upload';
import type * as UploadModule from '@/lib/image/upload';
import type { Spot } from '@/lib/types';
import { DELETE, POST } from './route';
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

const spot = (id: string, extra: Partial<Spot> = {}): Spot => ({
  id,
  areaId: 'a1',
  name: `スポット ${id}`,
  labels: [],
  description: '',
  position: { x: 0.1, y: 0.2 },
  createdAt: 1,
  ...extra,
});

function setup(spots: Spot[], blobSeed?: MemoryBlobSeed) {
  const repos = createMemoryRepositories({ spots });
  const blobs = createMemoryBlobStore(blobSeed);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  return { repos, blobs };
}

const params = (spotId: string) => ({ params: Promise.resolve({ spotId }) });

function upload(spotId: string, file?: File) {
  const form = new FormData();
  if (file) form.append('file', file);
  const request = new NextRequest(`http://localhost/api/spots/${spotId}/image`, {
    method: 'POST',
    body: form,
  });
  return POST(request, params(spotId));
}

function remove(spotId: string) {
  const request = new NextRequest(`http://localhost/api/spots/${spotId}/image`, {
    method: 'DELETE',
  });
  return DELETE(request, params(spotId));
}

/** 試験の画像（本物）を、sharp でその場に作る。既定は 40×20 の単色。 */
async function image(format: 'png' | 'jpeg' | 'webp', width = 40, height = 20, background = '#cc3366') {
  return sharp({ create: { width, height, channels: 3, background } }).toFormat(format).toBuffer();
}

/** バイト列を、申告の MIME をつけたファイルにする。 */
const fileOf = (bytes: Uint8Array, type = 'image/png', name = 'x.png') => new File([new Uint8Array(bytes)], name, { type });

/** 本物の PNG のファイル。色を変えると中身（と版つきのキー）が変わる。 */
const png = async (background = '#cc3366') => fileOf(await image('png', 40, 20, background));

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

describe('POST /api/spots/[spotId]/image', () => {
  it('スポットが存在しなければ 404（何も保存しない）', async () => {
    const { blobs } = setup([]);
    const res = await upload('nope', await png());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'spot not found' });
    expect(blobs.keys()).toEqual([]);
  });

  // 保存先のキーを作れない形の ID は、記録があっても「見つからない」と同じ扱い（変換もしない）
  it.each(['_bad', 'a b', '-x'])('ID %j は 404（何も保存しない）', async (id) => {
    const { blobs } = setup([spot(id)]);
    const res = await upload(id, await png());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'spot not found' });
    expect(blobs.keys()).toEqual([]);
    expect(convertImage).not.toHaveBeenCalled();
  });

  // 申告の大きさ（Content-Length）が上限（10MB＋余裕 1MB）を超える要求は、本文を読み込む前に 413 で断る
  it('申告の Content-Length が上限を超えると 413（本文を読まず、何も保存しない）', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const form = new FormData();
    form.append('file', await png());
    const request = new NextRequest('http://localhost/api/spots/s1/image', {
      method: 'POST',
      body: form,
      headers: { 'content-length': String(11 * 1024 * 1024 + 1) },
    });
    const readForm = vi.spyOn(request, 'formData');
    const read = vi.spyOn(repos.spots, 'get');
    const res = await POST(request, params('s1'));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ success: false, error: 'ファイルサイズは 10MB 以下にしてください' });
    expect(readForm).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(blobs.keys()).toEqual([]);
  });

  it('申告の Content-Length が上限ちょうどなら、読み込んで登録まで進む', async () => {
    setup([spot('s1')]);
    const form = new FormData();
    form.append('file', await png());
    const request = new NextRequest('http://localhost/api/spots/s1/image', {
      method: 'POST',
      body: form,
      headers: { 'content-length': String(11 * 1024 * 1024) },
    });
    const readForm = vi.spyOn(request, 'formData');
    const res = await POST(request, params('s1'));
    expect(readForm).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });

  // multipart として読めない本文は、保存や変換の失敗（500）と分けて、入力の誤りの 400 にする
  it.each([
    ['JSON の本文', 'application/json', '{"file":"x"}'],
    ['区切りの合わない壊れた multipart', 'multipart/form-data; boundary=zzz', '--other\r\nbroken'],
  ])('%s は 400（固定の文言で、何も保存しない）', async (_label, contentType, body) => {
    const { repos, blobs } = setup([spot('s1')]);
    const update = vi.spyOn(repos.spots, 'update');
    const request = new NextRequest('http://localhost/api/spots/s1/image', {
      method: 'POST',
      body,
      headers: { 'content-type': contentType },
    });
    const res = await POST(request, params('s1'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は multipart/form-data で送ってください' });
    expect(blobs.keys()).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(convertImage).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_invalid_body', error: expect.any(String) }),
    ]);
  });

  it('本文の読み取りの失敗が Error でなくても、内容を残して 400 にする', async () => {
    setup([spot('s1')]);
    const request = new NextRequest('http://localhost/api/spots/s1/image', { method: 'POST', body: new FormData() });
    vi.spyOn(request, 'formData').mockRejectedValueOnce('raw failure');
    expect((await POST(request, params('s1'))).status).toBe(400);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_invalid_body', error: 'raw failure' }),
    ]);
  });

  it('file がなければ 400', async () => {
    setup([spot('s1')]);
    const res = await upload('s1');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('file が必要です');
  });

  it('許可外の MIME は 400（受領した MIME をメッセージに含める）', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const res = await upload('s1', new File(['gif'], 'a.gif', { type: 'image/gif' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('image/gif');
    expect(blobs.keys()).toEqual([]);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
  });

  it('10MB を超えると 400、ちょうど 10MB は受け付ける', async () => {
    const { blobs } = setup([spot('s1')]);
    const tooBig = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', {
      type: 'image/png',
    });
    const res = await upload('s1', tooBig);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('10MB');
    expect(blobs.keys()).toEqual([]);
    expect(convertImage).not.toHaveBeenCalled();

    // ちょうど 10MB：本物の PNG の後ろを 0 で埋めて 10MB にする（PNG の終わりの後ろは読み飛ばされる）
    const pngBytes = await image('png');
    const exactBytes = new Uint8Array(10 * 1024 * 1024);
    exactBytes.set(pngBytes);
    const exact = new File([exactBytes], 'ok.png', { type: 'image/png' });
    expect((await upload('s1', exact)).status).toBe(200);
    expect(blobs.keys()).toHaveLength(1);
  });

  // PNG・JPEG・WebP のどれを送っても、WebP に変換して版つきのキーに image/webp で保存する
  it.each<['png' | 'jpeg' | 'webp', string]>([
    ['png', 'image/png'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ])('%s は WebP にして版つきのキーに保存し、imagePath を更新する', async (format, type) => {
    const { repos, blobs } = setup([spot('s1')]);
    const res = await upload('s1', fileOf(await image(format), type));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    const path = json.imagePath as string;
    expect(isVersionedImageKey(path)).toBe(true);
    expect(path.startsWith('spots/s1/')).toBe(true);
    expect((await repos.spots.get('s1'))?.imagePath).toBe(path);
    expect(blobs.keys()).toEqual([path]);
    const stored = (await blobs.getBytes(path))!;
    expect(path).toBe(versionedImageKey('spot', 's1', stored));
    expect((await blobs.head(path))?.contentType).toBe('image/webp');
    expect((await sharp(Buffer.from(stored)).metadata()).format).toBe('webp');
  });

  // スポットの画像は長辺 1280px まで縮める
  it('長辺 1280px を超える画像は縮めて保存する', async () => {
    const { blobs } = setup([spot('s1')]);
    const res = await upload('s1', fileOf(await image('png', 2560, 1280)));
    const path = (await res.json()).imagePath as string;
    const meta = await sharp(Buffer.from((await blobs.getBytes(path))!)).metadata();
    expect([meta.width, meta.height]).toEqual([1280, 640]);
  });

  // 申告の MIME は信用しない。中身で判定する
  it.each<[string, Uint8Array]>([
    ['画像でないバイト', Buffer.from('this is not an image')],
    [
      'SVG',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'),
    ],
  ])('PNG と申告された%sは 400（何も保存せず、記録も変えない）', async (_label, bytes) => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'old', contentType: 'image/png' },
    });
    const res = await upload('s1', fileOf(bytes));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      error: 'ファイルの中身が PNG / JPEG / WebP の画像ではありません',
    });
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBe('spots/s1.png');
  });

  // 変換がサーバー側で失敗したら 500 の固定の文言。元の形式でも保存せず、記録も変えない
  it('変換の失敗（時間切れ）は 500（何も保存せず、記録も変えない）', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'old', contentType: 'image/png' },
    });
    vi.mocked(convertImage).mockRejectedValueOnce(new ImageConversionTimeoutError());
    const res = await upload('s1', await png());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_CONVERSION_FAILED_MESSAGE });
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBe('spots/s1.png');
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'image.conversion_failed', source: 'spots:[id]:image:POST' }),
    ]);
  });

  it('保存時に image/webp と、版つきのキー用のキャッシュの指定を付ける', async () => {
    const { blobs } = setup([spot('s1')]);
    const put = vi.spyOn(blobs, 'put');
    await upload('s1', await png());
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][2]).toEqual({
      contentType: 'image/webp',
      cacheControl: VERSIONED_IMAGE_CACHE_CONTROL,
    });
  });

  // 旧形式のキーの画像から差し替えると、記録の更新の後で古い方を消す（ほかのオブジェクトは残す）
  it('旧形式の画像から差し替えると、記録の更新の後で古い方を消す', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.jpg' })], {
      'spots/s1.jpg': { body: 'old', contentType: 'image/jpeg' },
      'spots/s2.jpg': { body: 'other', contentType: 'image/jpeg' },
    });
    // 削除が呼ばれた時点で、記録がすでに新しいキーを指していること（中身の削除は本物のまま行う）
    const realDelete = blobs.delete.bind(blobs);
    let pathWhenDeleted: string | undefined;
    const deleteSpy = vi.spyOn(blobs, 'delete').mockImplementation(async (key) => {
      pathWhenDeleted = (await repos.spots.get('s1'))?.imagePath;
      return realDelete(key);
    });
    const res = await upload('s1', await png());
    expect(res.status).toBe(200);
    const newPath = (await repos.spots.get('s1'))!.imagePath!;
    expect(blobs.keys()).toEqual([newPath, 'spots/s2.jpg']);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('spots/s1.jpg');
    expect(pathWhenDeleted).toBe(newPath);
  });

  // 中身が同じ画像を登録し直すと、キーも同じなので何も消さない
  it('同じ画像の登録し直しでは、何も消さない', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const file = await png();
    expect((await upload('s1', file)).status).toBe(200);
    const path = (await repos.spots.get('s1'))!.imagePath!;
    const del = vi.spyOn(blobs, 'delete');
    expect((await upload('s1', file)).status).toBe(200);
    expect(del).not.toHaveBeenCalled();
    expect(blobs.keys()).toEqual([path]);
  });

  // 版つきのキーから、別の中身の画像に差し替えると、古い版を消す
  it('版つきの画像を別の画像に差し替えると、古い版を消す', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    await upload('s1', await png('#111111'));
    const first = (await repos.spots.get('s1'))!.imagePath!;
    await upload('s1', await png('#eeeeee'));
    const second = (await repos.spots.get('s1'))!.imagePath!;
    expect(second).not.toBe(first);
    expect(blobs.keys()).toEqual([second]);
  });

  it('旧画像の削除に失敗してもアップロードは成功する', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.jpg' })], {
      'spots/s1.jpg': { body: 'old', contentType: 'image/jpeg' },
    });
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('boom'));
    const res = await upload('s1', await png());
    expect(res.status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'image.delete_failed', source: 'spots:[id]:image:POST', error: 'boom' }),
    ]);
    expect(isVersionedImageKey((await repos.spots.get('s1'))!.imagePath!)).toBe(true);
  });

  it('保存に失敗したら 500（imagePath は更新しない）', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    vi.spyOn(blobs, 'put').mockRejectedValueOnce(new Error('boom'));
    const res = await upload('s1', await png());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to upload spot image' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.image_upload_failed', error: expect.objectContaining({ message: 'boom' }) }),
    ]);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
  });

  // 記録の更新に失敗したら、古い画像は残し、いま保存した新しい画像は消す
  it('記録の更新に失敗したら 500（古い画像は残り、新しい画像は消える）', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'old', contentType: 'image/png' },
    });
    vi.spyOn(repos.spots, 'update').mockRejectedValueOnce(new Error('db down'));
    const res = await upload('s1', await png());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to upload spot image' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.image_upload_failed', error: expect.objectContaining({ message: 'db down' }) }),
    ]);
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBe('spots/s1.png');
  });

  // 変換の順番待ち・同じスポットの順番待ちが長すぎたら 503（何も保存しない）
  it('変換の順番待ちが長すぎたら 503', async () => {
    const { blobs } = setup([spot('s1')]);
    vi.mocked(convertImage).mockRejectedValueOnce(new ImageConversionBusyError());
    const res = await upload('s1', await png());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_BUSY_MESSAGE });
    expect(blobs.keys()).toEqual([]);
  });

  it('同じスポットの順番待ちが長すぎたら 503', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    vi.mocked(withImageTargetLock).mockRejectedValueOnce(new SerialQueueTimeoutError('image-target:spot-image:s1'));
    const res = await upload('s1', await png());
    expect(res.status).toBe(503);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_busy', source: 'spots:[id]:image:POST', error: expect.any(String) }),
    ]);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_BUSY_MESSAGE });
    expect(blobs.keys()).toEqual([]);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
  });

  // 順番が来たときにスポットが消えていたら 404（何も保存しない）
  it('変換している間にスポットが消されたら 404', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    vi.spyOn(repos.spots, 'get').mockResolvedValueOnce(spot('s1')).mockResolvedValueOnce(null);
    const res = await upload('s1', await png());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'spot not found' });
    expect(blobs.keys()).toEqual([]);
  });

  // 「前の画像」は、順番が来たときに読み直した記録の値を使う（最初に読んだ古い値は使わない）
  it('前の画像は、順番が来たときに読み直した値を使う', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.jpg' })], {
      'spots/s1.jpg': { body: 'current', contentType: 'image/jpeg' },
      'spots/s1.png': { body: 'stale', contentType: 'image/png' },
    });
    // 最初の確認では、古い記録（s1.png を指す）が返ったことにする
    vi.spyOn(repos.spots, 'get').mockResolvedValueOnce(spot('s1', { imagePath: 'spots/s1.png' }));
    const res = await upload('s1', await png());
    expect(res.status).toBe(200);
    const newPath = (await repos.spots.get('s1'))!.imagePath!;
    expect(blobs.keys()).toEqual(['spots/s1.png', newPath]);
  });

  // 競合 1：同じ中身の 2 つの登録が同時に来て、片方の記録の更新が失敗しても、記録が指す画像は残る
  it('同じ中身の同時の登録で片方が失敗しても、記録が指す画像は残る', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const update = repos.spots.update.bind(repos.spots);
    vi.spyOn(repos.spots, 'update')
      .mockImplementationOnce(update)
      .mockRejectedValueOnce(new Error('db down'));
    const file = await png();
    const [first, second] = await Promise.all([upload('s1', file), upload('s1', file)]);
    expect([first.status, second.status].sort()).toEqual([200, 500]);
    const path = (await repos.spots.get('s1'))!.imagePath!;
    expect(isVersionedImageKey(path)).toBe(true);
    expect(blobs.keys()).toEqual([path]);
  });

  // 競合 2：K0 から K1 への差し替えと、K0 に戻す登録が同時に来ても、記録が指す画像は残る
  it('古い版に戻す登録が同時に来ても、記録が指す画像は残る', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const fileK0 = await png('#111111');
    const fileK1 = await png('#eeeeee');
    expect((await upload('s1', fileK0)).status).toBe(200);
    const k0 = (await repos.spots.get('s1'))!.imagePath!;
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
    const toK1Pending = upload('s1', fileK1);
    await k1Queued;
    const backToK0Pending = upload('s1', fileK0);
    await k0Queued;
    k1Saving.open();
    const [toK1, backToK0] = await Promise.all([toK1Pending, backToK0Pending]);
    expect([toK1.status, backToK0.status]).toEqual([200, 200]);
    const current = (await repos.spots.get('s1'))!.imagePath!;
    expect(current).toBe(k0);
    expect(blobs.keys()).toEqual([current]);
  });
});

describe('DELETE /api/spots/[spotId]/image', () => {
  it.each(['s1/x', '..', 'x'.repeat(65)])('ID の形でない spotId（%j）は、読まずに 404', async (spotId) => {
    const { repos } = setup([spot('s1')]);
    const read = vi.spyOn(repos.spots, 'get');
    const res = await remove(spotId);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'spot not found' });
    expect(read).not.toHaveBeenCalled();
  });

  it('スポットが存在しなければ 404', async () => {
    setup([]);
    const res = await remove('nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'spot not found' });
  });

  // 記録の更新 → 画像の削除の順に行う
  it('imagePath を除去した後で、画像オブジェクトを削除する', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
      'spots/s2.png': { body: 'other', contentType: 'image/png' },
    });
    const update = vi.spyOn(repos.spots, 'update');
    // 削除の時点で、記録がすでに画像を指していないこと（中身の削除は本物のまま行う）
    const realDelete = blobs.delete.bind(blobs);
    let pathWhenDeleted: string | undefined = 'not called';
    vi.spyOn(blobs, 'delete').mockImplementation(async (key) => {
      pathWhenDeleted = (await repos.spots.get('s1'))?.imagePath;
      return realDelete(key);
    });
    const res = await remove('s1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(update).toHaveBeenCalledWith('s1', { imagePath: null });
    expect(pathWhenDeleted).toBeUndefined();
    expect(blobs.keys()).toEqual(['spots/s2.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
  });

  it('画像が未設定でも 200（blob.delete は呼ばない）', async () => {
    const { blobs } = setup([spot('s1')]);
    const del = vi.spyOn(blobs, 'delete');
    expect((await remove('s1')).status).toBe(200);
    expect(del).not.toHaveBeenCalled();
  });

  // 記録の更新に失敗したら、画像は消さない（記録がまだ画像を指しているため）
  it('記録の更新に失敗したら 500（画像は消さない）', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    vi.spyOn(repos.spots, 'update').mockRejectedValueOnce(new Error('db down'));
    const res = await remove('s1');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to delete spot image' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.image_remove_failed', error: expect.objectContaining({ message: 'db down' }) }),
    ]);
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBe('spots/s1.png');
  });

  it('画像の削除に失敗しても、imagePath は除去して 200', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('boom'));
    const res = await remove('s1');
    expect(res.status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'image.delete_failed', source: 'spots:[id]:image:DELETE', error: 'boom' }),
    ]);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
  });

  // 順番が来たときにスポットが消えていたら 404
  it('順番待ちの間にスポットが消されたら 404', async () => {
    const { repos } = setup([spot('s1')]);
    vi.spyOn(repos.spots, 'get').mockResolvedValueOnce(null);
    const res = await remove('s1');
    expect(res.status).toBe(404);
  });

  it('同じスポットの順番待ちが長すぎたら 503（画像も記録も変えない）', async () => {
    const { repos, blobs } = setup([spot('s1', { imagePath: 'spots/s1.png' })], {
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    vi.mocked(withImageTargetLock).mockRejectedValueOnce(new SerialQueueTimeoutError('image-target:spot-image:s1'));
    const res = await remove('s1');
    expect(res.status).toBe(503);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_busy', source: 'spots:[id]:image:DELETE', error: expect.any(String) }),
    ]);
    expect(await res.json()).toEqual({ success: false, error: IMAGE_BUSY_MESSAGE });
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect((await repos.spots.get('s1'))?.imagePath).toBe('spots/s1.png');
  });

  // 登録と削除は同じ順番待ちに入る。登録の後に来た削除は、登録が終わってから行う
  it('登録と同時の削除は、登録の後に行う', async () => {
    const { repos, blobs } = setup([spot('s1')]);
    const file = await png();
    const uploadQueued = nextLockCall();
    const uploading = upload('s1', file);
    // 登録が順番待ちに入った後で削除を頼む
    await uploadQueued;
    const [uploaded, removed] = await Promise.all([uploading, remove('s1')]);
    expect([uploaded.status, removed.status]).toEqual([200, 200]);
    expect((await repos.spots.get('s1'))?.imagePath).toBeUndefined();
    expect(blobs.keys()).toEqual([]);
  });
});
