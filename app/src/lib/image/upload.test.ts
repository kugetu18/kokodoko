import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import {
  ImageConversionBusyError,
  ImageConversionTimeoutError,
  InvalidImageError,
  convertImage,
  type ConvertedImage,
} from './convert';
import type * as ConvertModule from './convert';
import { VERSIONED_IMAGE_CACHE_CONTROL } from './keys';
import { SerialQueueTimeoutError } from './serial';
import {
  IMAGE_BUSY_MESSAGE,
  IMAGE_CONVERSION_FAILED_MESSAGE,
  IMAGE_TARGET_WAIT_MS,
  convertForUpload,
  deleteImageUnlessReferenced,
  isImageBusyError,
  replaceStoredImage,
  withImageTargetLock,
} from './upload';

// 変換の部品は本物を使い、失敗の場合だけ個別に差し替える
vi.mock('./convert', async (importOriginal) => {
  const original = await importOriginal<typeof ConvertModule>();
  return { ...original, convertImage: vi.fn(original.convertImage) };
});

const LOG = '[test]';

/** 保存する画像の見本（中身は試験に関係しないので、小さな固定のバイト列）。 */
const IMAGE: ConvertedImage = {
  bytes: Buffer.from('new-webp'),
  width: 2,
  height: 1,
  contentType: 'image/webp',
};

/** 古い画像（old）とほかの持ち主の画像（other）がある保存先。 */
function store() {
  return createMemoryBlobStore({
    'areas/a1/old.webp': { body: 'old', contentType: 'image/webp' },
    'areas/a2/other.webp': { body: 'other', contentType: 'image/webp' },
  });
}

/** 記録（DB）の偽物。画像のキーを 1 つだけ持つ。 */
function record(initial: string | undefined) {
  const state = { key: initial };
  return {
    state,
    read: vi.fn(async () => state.key),
    set: (key: string | undefined) => {
      state.key = key;
    },
  };
}

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  logs = captureLogs();
});

afterEach(() => {
  vi.mocked(convertImage).mockClear();
});

describe('convertForUpload', () => {
  // 本物の PNG は WebP に変換して返す
  it('変換できれば ok と変換した画像を返す', async () => {
    const png = await sharp({ create: { width: 4, height: 2, channels: 3, background: '#123456' } }).png().toBuffer();
    const result = await convertForUpload(png, 'map', LOG);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.image.contentType).toBe('image/webp');
    expect([result.image.width, result.image.height]).toEqual([4, 2]);
  });

  // 利用者の誤りは 400 で、利用者向けの文言だけを返す（ログには出さない）
  it('画像でないバイトは 400 と利用者向けの文言', async () => {
    const result = await convertForUpload(Buffer.from('not an image'), 'spot', LOG);
    expect(result).toEqual({
      ok: false,
      status: 400,
      error: 'ファイルの中身が PNG / JPEG / WebP の画像ではありません',
    });
    expect(logs).toEqual([]);
  });

  it('壊れた画像は 400 で、内部の詳細を含めない', async () => {
    vi.mocked(convertImage).mockRejectedValueOnce(new InvalidImageError(new Error('vipspng: libpng read error')));
    const result = await convertForUpload(Buffer.from('x'), 'map', LOG);
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(JSON.stringify(result)).not.toContain('vipspng');
  });

  // 変換の順番待ちが長すぎたときは 503（混雑）
  it('変換の順番待ちの打ち切りは 503 の固定の文言', async () => {
    const busy = new ImageConversionBusyError(new SerialQueueTimeoutError('image-convert'));
    vi.mocked(convertImage).mockRejectedValueOnce(busy);
    const result = await convertForUpload(Buffer.from('x'), 'map', LOG);
    expect(result).toEqual({ ok: false, status: 503, error: IMAGE_BUSY_MESSAGE });
    expect(logs).toEqual([
      {
        severity: 'WARNING',
        message: 'image.conversion_busy',
        event: 'image.conversion_busy',
        source: LOG,
        error: busy.message,
      },
    ]);
  });

  // サーバー側の失敗は 500 の固定の文言で、詳細はログにだけ出す
  it.each([
    [
      '時間切れ',
      new ImageConversionTimeoutError(new Error('timeout: 10% complete')),
      expect.objectContaining({ message: 'timeout: 10% complete' }),
    ],
    ['想定外の失敗', new Error('unexpected internal detail'), undefined],
  ])('%s は 500 の固定の文言', async (_label, failure, loggedCause) => {
    vi.mocked(convertImage).mockRejectedValueOnce(failure);
    const result = await convertForUpload(Buffer.from('x'), 'map', LOG);
    expect(result).toEqual({ ok: false, status: 500, error: IMAGE_CONVERSION_FAILED_MESSAGE });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      severity: 'ERROR',
      event: 'image.conversion_failed',
      source: LOG,
      error: { name: failure.name, message: failure.message, stack: expect.any(String) },
    });
    // 失敗の元の例外は、空のオブジェクトにならず、文言まで残る
    expect((logs[0].error as { cause?: unknown }).cause).toEqual(loggedCause);
  });

  it('Error でない失敗も、内容を残して 500 にする', async () => {
    vi.mocked(convertImage).mockRejectedValueOnce('raw failure');
    const result = await convertForUpload(Buffer.from('x'), 'map', LOG);
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(logs[0]).toMatchObject({ event: 'image.conversion_failed', error: { raw: 'raw failure' } });
  });
});

describe('withImageTargetLock・isImageBusyError', () => {
  // 同じ対象への処理は、先の処理が終わるまで始まらない
  it('同じ対象への処理は 1 件ずつ', async () => {
    // 待ちの上限（打ち切り）の手前まで偽の時計を進めて、後の処理が始まらないことを確かめる
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const order: string[] = [];
      let finishFirst!: () => void;
      const first = withImageTargetLock('area-map:t1', async () => {
        order.push('first start');
        await new Promise<void>((resolve) => {
          finishFirst = resolve;
        });
        order.push('first end');
      });
      const second = withImageTargetLock('area-map:t1', async () => {
        order.push('second');
      });
      await vi.advanceTimersByTimeAsync(IMAGE_TARGET_WAIT_MS / 2);
      expect(order).toEqual(['first start']);
      finishFirst();
      await Promise.all([first, second]);
      expect(order).toEqual(['first start', 'first end', 'second']);
    } finally {
      vi.useRealTimers();
    }
  });

  // 番を持った処理が終わらないあいだは、どれだけ時間がたっても番を渡さない（途中で渡すと処理が重なり、
  // 記録が指す画像を消したり、古い登録が新しい記録を上書きしたりしうるため）。後続は待ちの打ち切りになって
  // 実行されず、前の処理が終われば、そのあいだ待っていた後続が実行される
  it('処理が終わらないあいだは番を渡さず、後続は待ちの打ち切りになる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const target = 'area-map:t-stuck';
      let finishFirst!: () => void;
      const first = withImageTargetLock(target, () => new Promise<void>((resolve) => {
        finishFirst = resolve;
      }));
      const ran: string[] = [];

      // 待ちの上限で打ち切られ、処理は実行されない
      const second = withImageTargetLock(target, async () => {
        ran.push('second');
      }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(IMAGE_TARGET_WAIT_MS);
      expect(isImageBusyError(await second)).toBe(true);

      // 待ちの上限の 2 倍（20 秒）たっても番は渡らず、次の後続も打ち切られる
      const third = withImageTargetLock(target, async () => {
        ran.push('third');
      }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(IMAGE_TARGET_WAIT_MS);
      expect(isImageBusyError(await third)).toBe(true);
      expect(ran).toEqual([]);

      // 待っているあいだに前の処理が終われば、後続が実行される
      const fourth = withImageTargetLock(target, async () => {
        ran.push('fourth');
        return 'fourth';
      });
      await vi.advanceTimersByTimeAsync(IMAGE_TARGET_WAIT_MS / 2);
      expect(ran).toEqual([]);
      finishFirst();
      await first;
      expect(await fourth).toBe('fourth');
      expect(ran).toEqual(['fourth']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('順番待ちの打ち切りだけを混雑と判定する', () => {
    expect(isImageBusyError(new SerialQueueTimeoutError('k'))).toBe(true);
    expect(isImageBusyError(new Error('other'))).toBe(false);
  });
});

describe('deleteImageUnlessReferenced', () => {
  it('記録が指していない画像は消す', async () => {
    const blobs = store();
    await deleteImageUnlessReferenced({
      blobs,
      key: 'areas/a1/old.webp',
      readCurrentKey: async () => 'areas/a1/new.webp',
      logSource: LOG,
      what: 'previous image',
    });
    expect(blobs.keys()).toEqual(['areas/a2/other.webp']);
  });

  // 記録が今その画像を指していれば、消さずにログに残す
  it('記録が指している画像は消さない', async () => {
    const blobs = store();
    await deleteImageUnlessReferenced({
      blobs,
      key: 'areas/a1/old.webp',
      readCurrentKey: async () => 'areas/a1/old.webp',
      logSource: LOG,
      what: 'previous image',
    });
    expect(blobs.keys()).toContain('areas/a1/old.webp');
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'image.delete_skipped',
        source: LOG,
        reason: 'still_referenced',
        target: 'previous image',
        key: 'areas/a1/old.webp',
      }),
    ]);
  });

  // 記録を読み直せなければ、使われているかもしれないので消さない
  it('記録を読み直せなければ消さない', async () => {
    const blobs = store();
    const failure = new Error('db down');
    await deleteImageUnlessReferenced({
      blobs,
      key: 'areas/a1/old.webp',
      readCurrentKey: async () => {
        throw failure;
      },
      logSource: LOG,
      what: 'previous image',
    });
    expect(blobs.keys()).toContain('areas/a1/old.webp');
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'image.delete_skipped',
        source: LOG,
        reason: 'reread_failed',
        target: 'previous image',
        key: 'areas/a1/old.webp',
        error: 'db down',
      }),
    ]);
  });

  it('削除に失敗したらログに残す（失敗を投げない）', async () => {
    const blobs = store();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    await deleteImageUnlessReferenced({
      blobs,
      key: 'areas/a1/old.webp',
      readCurrentKey: async () => undefined,
      logSource: LOG,
      what: 'previous image',
    });
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'image.delete_failed',
        source: LOG,
        target: 'previous image',
        key: 'areas/a1/old.webp',
        error: 'delete failed',
      }),
    ]);
  });

  it('Error でない削除の失敗も、内容を残す', async () => {
    const blobs = store();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce('raw failure');
    await deleteImageUnlessReferenced({
      blobs,
      key: 'areas/a1/old.webp',
      readCurrentKey: async () => undefined,
      logSource: LOG,
      what: 'previous image',
    });
    expect(logs).toEqual([expect.objectContaining({ event: 'image.delete_failed', error: 'raw failure' })]);
  });
});

describe('replaceStoredImage', () => {
  // 保存 → 記録の更新 → 古い画像の削除の順で行い、記録の更新の結果を返す
  it('新しい画像を保存し、記録を更新した後で古い画像を消す', async () => {
    const blobs = store();
    const db = record('areas/a1/old.webp');
    // 呼ばれた順を記録する（保存と削除は、順番を見るだけで中身は動かさない）
    const order: string[] = [];
    const put = vi.spyOn(blobs, 'put').mockImplementationOnce(async () => {
      order.push('put');
    });
    vi.spyOn(blobs, 'delete').mockImplementationOnce(async (key) => {
      order.push(`delete ${key}`);
    });
    const result = await replaceStoredImage({
      blobs,
      key: 'areas/a1/new.webp',
      image: IMAGE,
      previousKey: 'areas/a1/old.webp',
      readCurrentKey: db.read,
      commit: async () => {
        order.push('commit');
        db.set('areas/a1/new.webp');
        return 'updated';
      },
      logSource: LOG,
    });
    expect(result).toBe('updated');
    expect(order).toEqual(['put', 'commit', 'delete areas/a1/old.webp']);
    expect(put).toHaveBeenCalledWith('areas/a1/new.webp', IMAGE.bytes, {
      contentType: 'image/webp',
      cacheControl: VERSIONED_IMAGE_CACHE_CONTROL,
    });
  });

  it('古い画像が消え、新しい画像とほかの画像が残る', async () => {
    const blobs = store();
    const db = record('areas/a1/old.webp');
    await replaceStoredImage({
      blobs,
      key: 'areas/a1/new.webp',
      image: IMAGE,
      previousKey: 'areas/a1/old.webp',
      readCurrentKey: db.read,
      commit: async () => db.set('areas/a1/new.webp'),
      logSource: LOG,
    });
    expect(blobs.keys()).toEqual(['areas/a1/new.webp', 'areas/a2/other.webp']);
  });

  // 古い画像が無ければ、何も消さない
  it('古い画像が無ければ削除しない', async () => {
    const blobs = store();
    const del = vi.spyOn(blobs, 'delete');
    const db = record(undefined);
    await replaceStoredImage({
      blobs,
      key: 'areas/a3/new.webp',
      image: IMAGE,
      previousKey: undefined,
      readCurrentKey: db.read,
      commit: async () => db.set('areas/a3/new.webp'),
      logSource: LOG,
    });
    expect(del).not.toHaveBeenCalled();
  });

  // 中身が同じ画像の登録し直し（同じキー）では、何も消さない
  it('同じキーなら削除しない', async () => {
    const blobs = store();
    const del = vi.spyOn(blobs, 'delete');
    const db = record('areas/a1/old.webp');
    await replaceStoredImage({
      blobs,
      key: 'areas/a1/old.webp',
      image: IMAGE,
      previousKey: 'areas/a1/old.webp',
      readCurrentKey: db.read,
      commit: async () => undefined,
      logSource: LOG,
    });
    expect(del).not.toHaveBeenCalled();
    expect(blobs.keys()).toContain('areas/a1/old.webp');
  });

  // 保存に失敗したら、記録は更新せずに失敗を投げる
  it('保存に失敗したら記録を更新しない', async () => {
    const blobs = store();
    vi.spyOn(blobs, 'put').mockRejectedValueOnce(new Error('put failed'));
    const commit = vi.fn(async () => undefined);
    await expect(
      replaceStoredImage({
        blobs,
        key: 'areas/a1/new.webp',
        image: IMAGE,
        previousKey: 'areas/a1/old.webp',
        readCurrentKey: async () => 'areas/a1/old.webp',
        commit,
        logSource: LOG,
      }),
    ).rejects.toThrow('put failed');
    expect(commit).not.toHaveBeenCalled();
    expect(blobs.keys()).toEqual(['areas/a1/old.webp', 'areas/a2/other.webp']);
  });

  // 記録の更新に失敗したら、古い画像は残し、新しい画像は消して失敗を投げる
  it('記録の更新に失敗したら、新しい画像を消して古い画像は残す', async () => {
    const blobs = store();
    await expect(
      replaceStoredImage({
        blobs,
        key: 'areas/a1/new.webp',
        image: IMAGE,
        previousKey: 'areas/a1/old.webp',
        readCurrentKey: async () => 'areas/a1/old.webp',
        commit: async () => {
          throw new Error('db failed');
        },
        logSource: LOG,
      }),
    ).rejects.toThrow('db failed');
    expect(blobs.keys()).toEqual(['areas/a1/old.webp', 'areas/a2/other.webp']);
  });

  // 同じキーで記録の更新に失敗したときは、記録が指したままの画像なので消さない
  it('同じキーで記録の更新に失敗しても、画像を消さない', async () => {
    const blobs = store();
    const del = vi.spyOn(blobs, 'delete');
    await expect(
      replaceStoredImage({
        blobs,
        key: 'areas/a1/old.webp',
        image: IMAGE,
        previousKey: 'areas/a1/old.webp',
        readCurrentKey: async () => 'areas/a1/old.webp',
        commit: async () => {
          throw new Error('db failed');
        },
        logSource: LOG,
      }),
    ).rejects.toThrow('db failed');
    expect(del).not.toHaveBeenCalled();
  });

  // 片付けの削除にも失敗したら、ログに残して、もとの失敗（記録の更新の失敗）を投げる
  it('新しい画像を消せなければログに残し、記録の更新の失敗を投げる', async () => {
    const blobs = store();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    await expect(
      replaceStoredImage({
        blobs,
        key: 'areas/a1/new.webp',
        image: IMAGE,
        previousKey: 'areas/a1/old.webp',
        readCurrentKey: async () => 'areas/a1/old.webp',
        commit: async () => {
          throw new Error('db failed');
        },
        logSource: LOG,
      }),
    ).rejects.toThrow('db failed');
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'image.delete_failed',
        source: LOG,
        target: 'the new image after the record update failed',
        key: 'areas/a1/new.webp',
        error: 'delete failed',
      }),
    ]);
  });

  // 古い画像の削除の失敗はログに残すだけで、成功として結果を返す
  it('古い画像を消せなくても成功にする', async () => {
    const blobs = store();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    const result = await replaceStoredImage({
      blobs,
      key: 'areas/a1/new.webp',
      image: IMAGE,
      previousKey: 'areas/a1/old.webp',
      readCurrentKey: async () => 'areas/a1/new.webp',
      commit: async () => 'updated',
      logSource: LOG,
    });
    expect(result).toBe('updated');
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'image.delete_failed',
        source: LOG,
        target: 'previous image',
        key: 'areas/a1/old.webp',
        error: 'delete failed',
      }),
    ]);
  });

  // 競合 1：同じ中身（同じキー K）の 2 つの登録。B は A より前に記録を読んだので「前の画像」は K0。
  // A が記録を K に更新した後、B の記録の更新が失敗しても、B は記録が指している K を消さない
  it('同じ中身の登録で、片方の記録の更新が失敗しても、記録が指す画像は残る', async () => {
    const blobs = store();
    const db = record('areas/a1/old.webp');
    const key = 'areas/a1/same.webp';
    // A：成功する
    await replaceStoredImage({
      blobs,
      key,
      image: IMAGE,
      previousKey: 'areas/a1/old.webp',
      readCurrentKey: db.read,
      commit: async () => db.set(key),
      logSource: LOG,
    });
    // B：古い「前の画像」を持ったまま、記録の更新に失敗する
    await expect(
      replaceStoredImage({
        blobs,
        key,
        image: IMAGE,
        previousKey: 'areas/a1/old.webp',
        readCurrentKey: db.read,
        commit: async () => {
          throw new Error('db failed');
        },
        logSource: LOG,
      }),
    ).rejects.toThrow('db failed');
    expect(db.state.key).toBe(key);
    expect(blobs.keys()).toContain(key);
  });

  // 競合 2：A が K0 から K1 に更新した後、K0 を消す前に、B が記録を K0 に戻した。A は K0 を消さない
  it('古い版に戻す登録が割り込んでも、記録が指す画像は残る', async () => {
    const blobs = createMemoryBlobStore({ 'areas/a1/k0.webp': { body: 'k0', contentType: 'image/webp' } });
    const db = record('areas/a1/k0.webp');
    await replaceStoredImage({
      blobs,
      key: 'areas/a1/k1.webp',
      image: IMAGE,
      previousKey: 'areas/a1/k0.webp',
      readCurrentKey: db.read,
      commit: async () => {
        db.set('areas/a1/k1.webp');
        // A が古い画像を消す前に、B の登録（K0 に戻す）が記録の更新まで終わる
        db.set('areas/a1/k0.webp');
      },
      logSource: LOG,
    });
    expect(db.state.key).toBe('areas/a1/k0.webp');
    expect(blobs.keys()).toContain('areas/a1/k0.webp');
  });
});
