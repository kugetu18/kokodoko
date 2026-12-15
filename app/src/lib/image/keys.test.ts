import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertValidBlobKey } from '@/lib/blob/types';
import { generateId } from '@/lib/id';
import { InvalidImageOwnerIdError, isValidImageOwnerId, isVersionedImageKey, versionedImageKey } from './keys';

// 保存する内容の見本（中身は何でもよい。キーは内容の SHA-256 から作られる）
const BYTES = Buffer.from('converted webp bytes');
const VERSION = createHash('sha256').update(BYTES).digest('hex').slice(0, 16);

describe('versionedImageKey', () => {
  // エリアは areas/、スポットは spots/ の下に、内容の SHA-256 の先頭 16 桁で作る
  it('エリアとスポットのキーを作る', () => {
    expect(versionedImageKey('area', 'area_abc123', BYTES)).toBe(`areas/area_abc123/${VERSION}.webp`);
    expect(versionedImageKey('spot', 'spot_abc123', BYTES)).toBe(`spots/spot_abc123/${VERSION}.webp`);
  });

  // 同じ内容なら同じキー、内容が 1 バイトでも違えば別のキー
  it('内容が同じなら同じキー、違えば別のキー', () => {
    const a = versionedImageKey('area', 'a1', Buffer.from('x'));
    expect(versionedImageKey('area', 'a1', new Uint8Array(Buffer.from('x')))).toBe(a);
    expect(versionedImageKey('area', 'a1', Buffer.from('y'))).not.toBe(a);
  });

  // 採番した ID・試験用の短い ID・上限ちょうどの ID で作ったキーは、保存先のキーの検証と版つきの判定を通る
  it.each([generateId('area'), generateId('spot'), 'a1', 'eval-park', 'A', 'x'.repeat(64)])(
    'ID %s で作ったキーは検証と判定を通る',
    (id) => {
      for (const kind of ['area', 'spot'] as const) {
        expect(isValidImageOwnerId(id)).toBe(true);
        const key = versionedImageKey(kind, id, BYTES);
        expect(() => assertValidBlobKey(key)).not.toThrow();
        expect(isVersionedImageKey(key)).toBe(true);
      }
    },
  );

  // 想定外の文字を含む ID では、文字を置き換えずに失敗させる（別の ID と同じキーになるのを防ぐ）
  it.each<[string, string]>([
    ['空文字', ''],
    ['区切りを含む', 'a/b'],
    ['..', '..'],
    ['.', '.'],
    ['先頭が _', '_global'],
    ['先頭が -', '-x'],
    ['空白を含む', 'a 1'],
    ['末尾の改行', 'a1\n'],
    ['NUL を含む', 'a\u0000b'],
    ['バックスラッシュ', 'a\\b'],
    ['全角', 'エリア'],
    ['上限 + 1 文字', 'x'.repeat(65)],
  ])('%s の ID は InvalidImageOwnerIdError', (_label, id) => {
    expect(isValidImageOwnerId(id)).toBe(false);
    expect(() => versionedImageKey('area', id, BYTES)).toThrow(InvalidImageOwnerIdError);
    expect(() => versionedImageKey('spot', id, BYTES)).toThrow(InvalidImageOwnerIdError);
  });

  it('エラーに ID を持たせる', () => {
    // 投げられたエラーを受け取って中身を確かめる
    let error: unknown;
    try {
      versionedImageKey('area', 'a/b', BYTES);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(InvalidImageOwnerIdError);
    expect((error as InvalidImageOwnerIdError).id).toBe('a/b');
    expect((error as Error).message).toContain('"a/b"');
  });
});

describe('isVersionedImageKey', () => {
  it.each([`areas/area_1/${VERSION}.webp`, `spots/spot-1/${VERSION}.webp`, 'areas/a/0123456789abcdef.webp'])(
    '%s は版つき',
    (key) => {
      expect(isVersionedImageKey(key)).toBe(true);
    },
  );

  // 長いキャッシュを誤って付けないよう、ID の階層が無いキー・ほかの頭・形の崩れたものはすべて版つきにしない
  it.each<[string, string]>([
    ['ID の階層が無い PNG', 'areas/area_1.png'],
    ['ID の階層が無い WebP', 'areas/area_1.webp'],
    ['ID の階層が無いスポットの JPEG', 'spots/spot_1.jpg'],
    ['ほかの頭（knowledge）', 'knowledge/area_1/0123456789abcdef.webp'],
    ['頭の大文字', 'Areas/area_1/0123456789abcdef.webp'],
    ['頭が単数形', 'area/area_1/0123456789abcdef.webp'],
    ['先頭の /', '/areas/area_1/0123456789abcdef.webp'],
    ['階層が深い', 'areas/area_1/knowledge/0123456789abcdef.webp'],
    ['ID が無い', 'areas/0123456789abcdef.webp'],
    ['ID が空', 'areas//0123456789abcdef.webp'],
    ['ID が ..', 'areas/../0123456789abcdef.webp'],
    ['ID の先頭が _', 'areas/_x/0123456789abcdef.webp'],
    ['ID が 65 文字', `areas/${'x'.repeat(65)}/0123456789abcdef.webp`],
    ['版が 15 桁', 'areas/area_1/0123456789abcde.webp'],
    ['版が 17 桁', 'areas/area_1/0123456789abcdef0.webp'],
    ['版に大文字', 'areas/area_1/0123456789ABCDEF.webp'],
    ['版に 16 進でない文字', 'areas/area_1/0123456789abcdeg.webp'],
    ['拡張子が png', 'areas/area_1/0123456789abcdef.png'],
    ['拡張子が無い', 'areas/area_1/0123456789abcdef'],
    ['拡張子の後ろに文字', 'areas/area_1/0123456789abcdef.webp.bak'],
    ['末尾の改行', 'areas/area_1/0123456789abcdef.webp\n'],
    ['末尾の /', 'areas/area_1/0123456789abcdef.webp/'],
    ['空文字', ''],
  ])('%s は版つきでない', (_label, key) => {
    expect(isVersionedImageKey(key)).toBe(false);
  });
});
