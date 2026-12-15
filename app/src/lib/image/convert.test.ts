import sharp, { type Color, type Metadata, type Sharp } from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONVERT_QUEUE_KEY,
  CONVERT_QUEUE_WAIT_MS,
  HEADER_TIMEOUT_MS,
  IMAGE_PROFILES,
  ImageConversionBusyError,
  ImageConversionError,
  ImageConversionTimeoutError,
  ImageInputError,
  ImageTooLargeError,
  InvalidImageError,
  MAX_INPUT_PIXELS,
  UnsupportedImageFormatError,
  WEBP_CONTENT_TYPE,
  classifySharpError,
  convertImage,
  detectImageFormat,
} from './convert';
import { runSerially } from './serial';

// 試験の画像は、すべて sharp でその場に作る本物の画像（偽のバイトでは展開の失敗を試せないため）

/** 単色の画像を作る。 */
function solid(width: number, height: number, background: Color = '#cc3333', channels: 3 | 4 = 3) {
  return sharp({ create: { width, height, channels, background } });
}

/** 圧縮の効きにくい雑音の画像を作る（WebP の大きさを比べる試験と、途中で切る試験に使う）。 */
function noise(width: number, height: number) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#808080',
      noise: { type: 'gaussian', mean: 128, sigma: 60 },
    },
  });
}

/** 書き出した結果を読み直して、形式・寸法・付帯情報を確かめるための情報。 */
async function inspect(bytes: Uint8Array) {
  return sharp(Buffer.from(bytes)).metadata();
}

/** 左上の 1 画素の値（RGBA）。 */
async function topLeftPixel(bytes: Uint8Array) {
  const { data } = await sharp(Buffer.from(bytes))
    .ensureAlpha()
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

/** WebP の塊の種類の並び（RIFF の入れ物を順に読む）。 */
function webpChunks(bytes: Buffer): string[] {
  const chunks: string[] = [];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    chunks.push(bytes.toString('latin1', offset, offset + 4));
    const size = bytes.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  return chunks;
}

/**
 * 書き出した WebP に、画素と透過の塊しか無く、RIFF の後ろに足されたデータも無いこと
 * （付帯情報の塊（EXIF・XMP・ICCP）やアニメーションの塊が残っていないこと）。
 */
function expectCleanWebp(bytes: Buffer) {
  expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
  for (const chunk of webpChunks(bytes)) {
    expect(['VP8 ', 'VP8L', 'VP8X', 'ALPH']).toContain(chunk);
  }
}

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>',
);
/** 1×1 の GIF。 */
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

describe('detectImageFormat', () => {
  // 先頭のバイトだけで 3 形式を見分け、それ以外は null
  it('PNG・JPEG・WebP を見分ける', async () => {
    expect(detectImageFormat(await solid(2, 2).png().toBuffer())).toBe('png');
    expect(detectImageFormat(await solid(2, 2).jpeg().toBuffer())).toBe('jpeg');
    expect(detectImageFormat(await solid(2, 2).webp().toBuffer())).toBe('webp');
  });

  it.each<[string, Uint8Array]>([
    ['空', new Uint8Array()],
    ['SVG', SVG],
    ['GIF', GIF],
    ['テキスト', Buffer.from('hello, world')],
    ['RIFF だが WEBP でない（WAV）', Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1')],
    ['PNG の署名の途中まで', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
  ])('%s は null', (_label, bytes) => {
    expect(detectImageFormat(bytes)).toBeNull();
  });
});

describe('convertImage：変換できる場合', () => {
  // PNG から WebP になり、寸法と Content-Type が返る
  it('PNG を WebP にする', async () => {
    const png = await solid(40, 20).png().toBuffer();
    const result = await convertImage(png, 'map');
    expect(result.contentType).toBe(WEBP_CONTENT_TYPE);
    expect(result.width).toBe(40);
    expect(result.height).toBe(20);
    const meta = await inspect(result.bytes);
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([40, 20]);
  });

  it('JPEG を WebP にする', async () => {
    const jpeg = await solid(30, 50).jpeg().toBuffer();
    const result = await convertImage(jpeg, 'spot');
    expect((await inspect(result.bytes)).format).toBe('webp');
    expect([result.width, result.height]).toEqual([30, 50]);
  });

  // 書き出し直した方が小さい WebP は、書き出し直した結果を使う
  it('WebP を書き出し直す（小さくなる場合）', async () => {
    const lossless = await noise(64, 64).webp({ lossless: true }).toBuffer();
    const result = await convertImage(lossless, 'spot');
    expect(result.bytes.length).toBeLessThan(lossless.length);
    expect((await inspect(result.bytes)).format).toBe('webp');
    expect([result.width, result.height]).toEqual([64, 64]);
  });

  // 半透明の画素が、透過を保ったまま WebP になる
  it('透過を保つ', async () => {
    const png = await solid(16, 16, { r: 0, g: 0, b: 255, alpha: 0.5 }, 4).png().toBuffer();
    const result = await convertImage(png, 'map');
    const meta = await inspect(result.bytes);
    expect(meta.hasAlpha).toBe(true);
    const [, , blue, alpha] = await topLeftPixel(result.bytes);
    expect(blue).toBeGreaterThan(200);
    expect(alpha).toBeGreaterThan(110);
    expect(alpha).toBeLessThan(145);
  });

  // 透過の無い画像に、余計な透過の塊を足さない
  it('透過の無い画像は透過なしのまま', async () => {
    const result = await convertImage(await solid(16, 16).png().toBuffer(), 'map');
    expect((await inspect(result.bytes)).hasAlpha).toBe(false);
  });

  // 16 ビットの PNG・白黒の PNG も、色を保ったまま 8 ビットの WebP にする
  it('16 ビットの PNG と白黒の PNG も変換できる', async () => {
    const png16 = await solid(8, 8, '#ff0000').toColourspace('rgb16').png().toBuffer();
    expect((await inspect(png16)).depth).toBe('ushort');
    const [red, green] = await topLeftPixel((await convertImage(png16, 'map')).bytes);
    expect(red).toBeGreaterThan(240);
    expect(green).toBeLessThan(20);

    const grey = await solid(8, 8, '#777777').greyscale().png().toBuffer();
    const result = await convertImage(grey, 'map');
    expect((await inspect(result.bytes)).format).toBe('webp');
  });

  // 展開した生の画素を書き出しの段へ渡すときに、色の値の段階や色の空間を取り違えないこと
  it('16 ビットの中間の灰色は、8 ビットの中間の値になる', async () => {
    const png16 = await solid(8, 8, '#808080').toColourspace('rgb16').png().toBuffer();
    expect((await inspect(png16)).depth).toBe('ushort');
    const [red, green, blue] = await topLeftPixel((await convertImage(png16, 'map')).bytes);
    for (const value of [red, green, blue]) {
      expect(value).toBeGreaterThan(118);
      expect(value).toBeLessThan(138);
    }
  });

  it('CMYK の JPEG は、色を保ったまま RGB の WebP になる', async () => {
    const cmyk = await solid(16, 16, '#3366cc').toColourspace('cmyk').jpeg().toBuffer();
    expect((await inspect(cmyk)).space).toBe('cmyk');
    const result = await convertImage(cmyk, 'map');
    const meta = await inspect(result.bytes);
    expect(meta.channels).toBe(3);
    expect(meta.hasAlpha).toBe(false);
    // CMYK への変換の往復そのものでも色はずれるので、sharp で直接 RGB にした値を基準にし、差は 10 まで許す
    const expected = await topLeftPixel(await sharp(cmyk).png().toBuffer());
    const actual = await topLeftPixel(result.bytes);
    for (let i = 0; i < 3; i += 1) {
      expect(Math.abs(actual[i] - expected[i])).toBeLessThan(10);
    }
  });

  it('白黒＋透過の PNG は、透過を保つ', async () => {
    const greyAlpha = await solid(8, 8, { r: 100, g: 100, b: 100, alpha: 0.5 }, 4).toColourspace('b-w').png().toBuffer();
    expect((await inspect(greyAlpha)).channels).toBe(2);
    const result = await convertImage(greyAlpha, 'map');
    expect((await inspect(result.bytes)).hasAlpha).toBe(true);
    const [red, green, blue, alpha] = await topLeftPixel(result.bytes);
    for (const value of [red, green, blue]) {
      expect(Math.abs(value - 100)).toBeLessThan(10);
    }
    expect(Math.abs(alpha - 128)).toBeLessThan(15);
  });

  // EXIF の向き（6 = 右に 90 度）を直すので、縦横が入れ替わる。付帯情報（位置情報・XMP・ICC）は残らない
  it('EXIF の向きを直し、付帯情報を残さない', async () => {
    const jpeg = await solid(40, 20)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({
        IFD0: { Copyright: 'MARKER-EXIF' },
        // IFD3 は位置情報（GPS）の領域
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35/1 41/1 0/1' },
      })
      .withXmp(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
          '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="MARKER-XMP"/></rdf:RDF></x:xmpmeta>',
      )
      .withIccProfile('p3')
      .toBuffer();
    // 前提：作った画像に向き・EXIF・XMP・ICC が入っている
    const source = await inspect(jpeg);
    expect(source.orientation).toBe(6);
    expect(source.exif).toBeDefined();
    expect(source.xmp).toBeDefined();
    expect(source.icc).toBeDefined();

    const result = await convertImage(jpeg, 'map');
    expect([result.width, result.height]).toEqual([20, 40]);
    const meta = await inspect(result.bytes);
    expect([meta.width, meta.height]).toEqual([20, 40]);
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(result.bytes.includes('MARKER-EXIF')).toBe(false);
    expect(result.bytes.includes('MARKER-XMP')).toBe(false);
    expectCleanWebp(result.bytes);
  });

  // 長辺が上限を超えると、縦横比を保って上限まで縮める
  it.each<['map' | 'spot', number, number, number, number]>([
    ['map', 5000, 2500, 4096, 2048],
    ['map', 1000, 6000, 683, 4096],
    ['spot', 3000, 1500, 1280, 640],
    ['spot', 900, 1800, 640, 1280],
  ])('%s：%i×%i は %i×%i に縮む', async (purpose, width, height, expectedWidth, expectedHeight) => {
    expect(Math.max(expectedWidth, expectedHeight)).toBe(IMAGE_PROFILES[purpose].maxLongEdge);
    const png = await solid(width, height).png().toBuffer();
    const result = await convertImage(png, purpose);
    expect([result.width, result.height]).toEqual([expectedWidth, expectedHeight]);
    const meta = await inspect(result.bytes);
    expect([meta.width, meta.height]).toEqual([expectedWidth, expectedHeight]);
    // 縦横比のずれは丸めの 1px 分まで
    expect(Math.abs(result.width / result.height - width / height)).toBeLessThan(1 / Math.min(expectedWidth, expectedHeight));
  });

  // 上限ちょうどと小さい画像は、拡大も縮小もしない
  it.each<['map' | 'spot', number, number]>([
    ['map', 4096, 100],
    ['spot', 1280, 1280],
    ['spot', 10, 5],
  ])('%s：%i×%i はそのままの大きさ', async (purpose, width, height) => {
    const result = await convertImage(await solid(width, height).png().toBuffer(), purpose);
    expect([result.width, result.height]).toEqual([width, height]);
  });

  // アニメーションの WebP は 1 枚目（赤）だけを使う。2 枚目は青
  it('アニメーションは 1 枚目だけを使う', async () => {
    const frames = Buffer.alloc(10 * 20 * 3);
    for (let i = 0; i < 10 * 10; i += 1) frames[i * 3] = 255; // 1 枚目：赤
    for (let i = 10 * 10; i < 10 * 20; i += 1) frames[i * 3 + 2] = 255; // 2 枚目：青
    const animated = await sharp(frames, { raw: { width: 10, height: 20, channels: 3, pageHeight: 10 } })
      .webp({ loop: 0, delay: [100, 100], lossless: true })
      .toBuffer();
    expect((await inspect(animated)).pages).toBe(2);

    const result = await convertImage(animated, 'spot');
    expect([result.width, result.height]).toEqual([10, 10]);
    const meta = await inspect(result.bytes);
    expect(meta.pages ?? 1).toBe(1);
    const [red, , blue] = await topLeftPixel(result.bytes);
    expect(red).toBeGreaterThan(200);
    expect(blue).toBeLessThan(50);
  });

  // 画素数の上限ちょうどは通る（展開してから縮めるので、時間がかかる）
  it('画素数の上限ちょうどは通る', { timeout: 60_000 }, async () => {
    const png = await solid(8000, MAX_INPUT_PIXELS / 8000).png({ compressionLevel: 1 }).toBuffer();
    const result = await convertImage(png, 'spot');
    expect([result.width, result.height]).toEqual([1280, 800]);
  });
});

/** WebP の画素の塊の種類（VP8L なら可逆、VP8 なら非可逆）。 */
function webpCodec(bytes: Buffer): 'lossless' | 'lossy' {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourCC = bytes.toString('latin1', offset, offset + 4);
    if (fourCC === 'VP8L') return 'lossless';
    if (fourCC === 'VP8 ') return 'lossy';
    const size = bytes.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  throw new Error('no image chunk');
}

/** 単色の面が多い絵（看板の絵に近いもの）。背景に色の違う四角を 2 つ置く。 */
async function flatIllustration(width: number, height: number, background: Color = '#f6efe0', channels: 3 | 4 = 3) {
  const box = (color: string, w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
  return solid(width, height, background, channels)
    .composite([
      { input: await box('#e8486a', Math.floor(width / 2), Math.floor(height / 4)), left: 10, top: 10 },
      { input: await box('#1f4d2e', Math.floor(width / 3), Math.floor(height / 3)), left: 20, top: Math.floor(height / 2) },
    ])
    .png()
    .toBuffer();
}

/** 生の画素（RGBA）を取り出す。 */
async function rgba(bytes: Buffer) {
  return sharp(bytes).ensureAlpha().raw().toBuffer();
}

describe('convertImage：可逆と非可逆の選び方', () => {
  // スポットの画像：単色の多い絵では可逆の方が小さいので可逆を選び、画素は元と完全に一致する
  it('スポットの画像で単色の多い絵は、可逆を選ぶ', async () => {
    const png = await flatIllustration(300, 200);
    const result = await convertImage(png, 'spot');
    expect(webpCodec(result.bytes)).toBe('lossless');
    expect([result.width, result.height]).toEqual([300, 200]);
    expect((await rgba(result.bytes)).equals(await rgba(png))).toBe(true);
    expectCleanWebp(result.bytes);
  });

  // スポットの画像：写真のような（細かい変化の多い）画像では、非可逆の方が小さいので非可逆を選ぶ
  it('スポットの画像で写真のような画像は、非可逆を選ぶ', async () => {
    const png = await noise(300, 200).png().toBuffer();
    const result = await convertImage(png, 'spot');
    expect(webpCodec(result.bytes)).toBe('lossy');
    expect([result.width, result.height]).toEqual([300, 200]);
    expectCleanWebp(result.bytes);
  });

  // 可逆を選んだときも、透過は保たれる
  it('スポットの画像で透過のある単色の絵は、透過を保った可逆になる', async () => {
    const png = await flatIllustration(300, 200, { r: 0, g: 0, b: 0, alpha: 0 }, 4);
    const result = await convertImage(png, 'spot');
    expect(webpCodec(result.bytes)).toBe('lossless');
    expect((await inspect(result.bytes)).hasAlpha).toBe(true);
    expect((await topLeftPixel(result.bytes))[3]).toBe(0);
    expect((await rgba(result.bytes)).equals(await rgba(png))).toBe(true);
  });

  // 可逆を選んだときも、向きを直し、付帯情報は残らず、上限で縮む
  it('スポットの画像で可逆を選んでも、向きを直し、付帯情報を残さず、上限で縮む', async () => {
    const jpeg = await sharp(await flatIllustration(2000, 1000))
      .jpeg({ quality: 100 })
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Copyright: 'MARKER-EXIF' }, IFD3: { GPSLatitudeRef: 'N' } })
      .withIccProfile('p3')
      .toBuffer();
    const result = await convertImage(jpeg, 'spot');
    expect([result.width, result.height]).toEqual([640, 1280]);
    const meta = await inspect(result.bytes);
    expect([meta.width, meta.height]).toEqual([640, 1280]);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(result.bytes.includes('MARKER-EXIF')).toBe(false);
    expectCleanWebp(result.bytes);
  });

  // マップは、可逆の方が小さい絵でも非可逆だけを使う
  it('マップは単色の多い絵でも非可逆にする', async () => {
    const result = await convertImage(await flatIllustration(300, 200), 'map');
    expect(webpCodec(result.bytes)).toBe('lossy');
  });
});

describe('convertImage：もとが WebP の場合', () => {
  /** 品質 1 で書いた雑音の WebP。品質 75 で書き出し直すと、元より大きくなる。 */
  async function lowQualityWebp(width = 64, height = 64) {
    return noise(width, height).webp({ quality: 1 }).toBuffer();
  }

  // 書き出し直すと元より大きくなる WebP でも、元のバイトのまま保存せず、必ず展開して書き出し直す
  it('元より大きくなっても、必ず書き出し直す', async () => {
    const webp = await lowQualityWebp();
    const result = await convertImage(webp, 'spot');
    expect(result.bytes.equals(webp)).toBe(false);
    expect(result.bytes.length).toBeGreaterThan(webp.length);
    expect([result.width, result.height]).toEqual([64, 64]);
    expect(result.contentType).toBe(WEBP_CONTENT_TYPE);
    expectCleanWebp(result.bytes);
  });

  // EXIF・XMP・ICC（位置情報を含む）は、書き出し直して消す
  it('付帯情報のある WebP は、付帯情報を消して書き出し直す', async () => {
    const webp = await noise(64, 64)
      .webp({ quality: 1 })
      .withExif({ IFD0: { Copyright: 'MARKER-EXIF' }, IFD3: { GPSLatitudeRef: 'N' } })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>')
      .withIccProfile('p3')
      .toBuffer();
    expect(webpChunks(webp)).toEqual(expect.arrayContaining(['EXIF', 'XMP ', 'ICCP']));
    const result = await convertImage(webp, 'spot');
    const meta = await inspect(result.bytes);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(result.bytes.includes('MARKER-EXIF')).toBe(false);
    expectCleanWebp(result.bytes);
  });

  // RIFF の後ろに足されたデータと、未知の塊は、書き出し直して消す
  it('後ろにデータが足された WebP と未知の塊は、書き出し直して消す', async () => {
    const appended = Buffer.concat([await lowQualityWebp(), Buffer.from('MARKER-APPENDED')]);
    const appendedResult = await convertImage(appended, 'spot');
    expect(appendedResult.bytes.includes('MARKER-APPENDED')).toBe(false);
    expectCleanWebp(appendedResult.bytes);

    // 画素の塊の後ろに、未知の塊（ZZZZ）を足して RIFF の長さも直したもの
    const plain = await lowQualityWebp();
    const unknownChunk = Buffer.concat([Buffer.from('ZZZZ', 'latin1'), Buffer.from([16, 0, 0, 0]), Buffer.from('MARKER-UNKNOWN!!')]);
    const withUnknown = Buffer.concat([plain, unknownChunk]);
    withUnknown.writeUInt32LE(withUnknown.length - 8, 4);
    expect((await inspect(withUnknown)).format).toBe('webp');
    const unknownResult = await convertImage(withUnknown, 'spot');
    expect(unknownResult.bytes.includes('MARKER-UNKNOWN')).toBe(false);
    expectCleanWebp(unknownResult.bytes);
  });

  // 長辺の上限を超える WebP は、縮めて書き出し直す
  it('上限を超える WebP は縮めて書き出し直す', async () => {
    const webp = await lowQualityWebp(1600, 800);
    const result = await convertImage(webp, 'spot');
    expect([result.width, result.height]).toEqual([1280, 640]);
    expect(result.bytes.equals(webp)).toBe(false);
  });
});

describe('convertImage：失敗する場合', () => {
  // 署名が 3 形式のどれでもないものは、sharp に渡す前に「対応しない形式」で止める
  it.each<[string, Uint8Array]>([
    ['空のバイト', new Uint8Array()],
    ['画像でないバイト', Buffer.from('this is not an image')],
    ['SVG', SVG],
    ['GIF', GIF],
  ])('%s は UnsupportedImageFormatError', async (_label, bytes) => {
    const error = await convertImage(bytes, 'map').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnsupportedImageFormatError);
    expect(error).toBeInstanceOf(ImageInputError);
  });

  it('HEIF（AVIF）は UnsupportedImageFormatError', async () => {
    const avif = await solid(8, 8).avif().toBuffer();
    await expect(convertImage(avif, 'map')).rejects.toBeInstanceOf(UnsupportedImageFormatError);
  });

  // 署名はあるが、壊れている・途中で切れている・署名と中身が違うものは「画像として読めない」
  it('ヘッダーの途中で切れた PNG は InvalidImageError', async () => {
    const png = await noise(64, 64).png().toBuffer();
    await expect(convertImage(png.subarray(0, 40), 'map')).rejects.toBeInstanceOf(InvalidImageError);
  });

  it.each<['png' | 'jpeg']>([['png'], ['jpeg']])('本文の途中で切れた %s は InvalidImageError', async (format) => {
    const full = await noise(300, 300).toFormat(format).toBuffer();
    const cut = full.subarray(0, Math.floor(full.length * 0.6));
    const error = await convertImage(cut, 'map').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidImageError);
    expect(error).toBeInstanceOf(ImageInputError);
  });

  it('途中で切れた WebP は InvalidImageError', async () => {
    const full = await noise(300, 300).webp().toBuffer();
    await expect(convertImage(full.subarray(0, Math.floor(full.length * 0.6)), 'map')).rejects.toBeInstanceOf(
      InvalidImageError,
    );
  });

  // PNG の署名の後ろに JPEG の中身を付けたもの（申告や署名と中身が違う）
  it('PNG の署名で中身が JPEG のものは InvalidImageError', async () => {
    const jpeg = await solid(16, 16).jpeg().toBuffer();
    const disguised = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), jpeg]);
    await expect(convertImage(disguised, 'map')).rejects.toBeInstanceOf(InvalidImageError);
  });

  // 署名の形式と、libvips が読んだ形式が食い違うときも「画像として読めない」
  it('署名と libvips の読んだ形式が違えば InvalidImageError', async () => {
    const png = await solid(8, 8).png().toBuffer();
    // 食い違いは本物の画像では作りにくいので、ヘッダーの読み取り結果だけを差し替える
    const original = sharp.prototype.metadata;
    vi.spyOn(sharp.prototype, 'metadata').mockImplementationOnce(function (this: Sharp) {
      return original.call(this).then((meta: Metadata) => ({ ...meta, format: 'jpeg' }));
    } as typeof original);
    await expect(convertImage(png, 'map')).rejects.toBeInstanceOf(InvalidImageError);
  });

  // 画素数の上限を 1 行分超えると、ヘッダーを読んだ時点（展開する前）で止める
  it.each<['png' | 'jpeg' | 'webp']>([['png'], ['jpeg'], ['webp']])(
    '画素数の上限を超える %s は ImageTooLargeError',
    { timeout: 60_000 },
    async (format) => {
      const image = await solid(8000, MAX_INPUT_PIXELS / 8000 + 1).toFormat(format).toBuffer();
      const error = await convertImage(image, 'map').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImageTooLargeError);
      expect(error).toBeInstanceOf(ImageInputError);
    },
  );

  // 書き出しの段の失敗（時間切れを含む）は、サーバー側の失敗として分ける。
  // マップは 2 回目（非可逆の書き出し）、スポットは 3 回目（可逆の書き出し）で失敗させる
  it.each<[string, 'map' | 'spot', number, Error, new (...args: never[]) => Error]>([
    ['マップの書き出しの失敗', 'map', 1, new Error('webpsave: unable to encode'), ImageConversionError],
    ['マップの書き出しの時間切れ', 'map', 1, new Error('timeout: 50% complete'), ImageConversionTimeoutError],
    ['スポットの可逆の書き出しの失敗', 'spot', 2, new Error('webpsave: unable to encode'), ImageConversionError],
    ['スポットの可逆の書き出しの時間切れ', 'spot', 2, new Error('timeout: 10% complete'), ImageConversionTimeoutError],
  ])('%s は失敗にする', async (_label, purpose, realCalls, failure, expected) => {
    const png = await solid(8, 8).png().toBuffer();
    // 決めた回数までは本物を通し、その次の 1 回だけを失敗させる
    const original = sharp.prototype.toBuffer;
    const spy = vi.spyOn(sharp.prototype, 'toBuffer');
    for (let i = 0; i < realCalls; i += 1) {
      spy.mockImplementationOnce(function (this: Sharp, ...args: unknown[]) {
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof original);
    }
    spy.mockImplementationOnce((() => Promise.reject(failure)) as typeof original);
    const error = await convertImage(png, purpose).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(expected);
    expect(error).not.toBeInstanceOf(ImageInputError);
    expect((error as ImageConversionError).cause).toBe(failure);
  });
});

describe('sharp 側の読み込みの制限', () => {
  // 一度変換を通した後は、署名の確認を通らずに sharp を直接使っても、3 形式以外は読めない
  it('SVG・HEIF・GIF は sharp でも読めず、PNG・JPEG・WebP は読める', async () => {
    const avif = await solid(8, 8).avif().toBuffer();
    const png = await solid(8, 8).png().toBuffer();
    await convertImage(png, 'map');

    for (const blocked of [SVG, avif, GIF]) {
      await expect(sharp(blocked).toBuffer()).rejects.toThrow(/unsupported image format/);
    }
    for (const allowed of [png, await solid(8, 8).jpeg().toBuffer(), await solid(8, 8).webp().toBuffer()]) {
      await expect(sharp(allowed).toBuffer()).resolves.toBeInstanceOf(Buffer);
    }
  });

  // ほかの部品（Next の画像最適化など）が制限を外しても、次の変換でかけ直す
  it('制限を外されても、次の変換でかけ直す', async () => {
    sharp.unblock({ operation: ['VipsForeignLoadSvg'] });
    await expect(sharp(SVG).toBuffer()).resolves.toBeInstanceOf(Buffer);
    await convertImage(await solid(8, 8).png().toBuffer(), 'map');
    await expect(sharp(SVG).toBuffer()).rejects.toThrow(/unsupported image format/);
    expect(sharp.concurrency()).toBe(1);
  });
});

describe('classifySharpError', () => {
  // 利用者の誤り（400）に分ける文言は、下の「壊れた画像の文言」の試験で、本物の壊れた画像から出ることを確かめたもの
  it.each<[string, 'decode' | 'encode', unknown, new (...args: never[]) => Error]>([
    ['展開の時間切れ', 'decode', new Error('timeout: 36% complete\nVipsImage: killed'), ImageConversionTimeoutError],
    ['書き出しの時間切れ', 'encode', new Error('timeout: 10% complete'), ImageConversionTimeoutError],
    ['画素数の上限', 'decode', new Error('Input image exceeds pixel limit'), ImageTooLargeError],
    ['止めた形式・対応しない中身', 'decode', new Error('Input buffer contains unsupported image format'), UnsupportedImageFormatError],
    ['ヘッダーが壊れている', 'decode', new Error('Input buffer has corrupt header: webp: unable to parse image'), InvalidImageError],
    ['PNG の本文が壊れている', 'decode', new Error('vipspng: libpng read error'), InvalidImageError],
    ['JPEG が途中で切れている', 'decode', new Error('VipsJpeg: premature end of JPEG image'), InvalidImageError],
    [
      'JPEG の表が無い（複数行の文言）',
      'decode',
      new Error('VipsJpeg: Corrupt JPEG data: 67 extraneous bytes before marker 0xdb\nVipsJpeg: Quantization table 0x00 was not defined'),
      InvalidImageError,
    ],
    ['JPEG の表が無い（その行だけ）', 'decode', new Error('VipsJpeg: Huffman table 0x01 was not defined'), InvalidImageError],
    ['WebP の画素が壊れている', 'decode', new Error('webp2vips: unable to read pixels'), InvalidImageError],
    ['書き出しの失敗', 'encode', new Error('webpsave: failure'), ImageConversionError],
  ])('%s', (_label, stage, err, expected) => {
    expect(classifySharpError(stage, err)).toBeInstanceOf(expected);
  });

  // 判定が確かでないもの・サーバーの障害は、利用者の誤りにせずサーバー側の失敗（500）にする
  it.each<[string, unknown]>([
    // PNG の IHDR の検査値が違う画像で、実際に出る文言（壊れた画像だが、文言からは確かめられない）
    ['文言からは分からない失敗', new Error('Unknown error')],
    ['libvips の内部の失敗', new Error('VipsRegion: unable to prepare region')],
    ['メモリの確保の失敗', new Error('VipsJpeg: Insufficient memory (case 4)')],
    ['ヘッダーの段のメモリの失敗', new Error('Input buffer has corrupt header: out of memory')],
    ['Error でない値', 'unexpected'],
  ])('%s はサーバー側の失敗', (_label, err) => {
    const classified = classifySharpError('decode', err);
    expect(classified).toBeInstanceOf(ImageConversionError);
    expect(classified).not.toBeInstanceOf(ImageInputError);
    expect((classified as ImageConversionError).cause).toBe(err);
  });

  // 時間切れは、展開の段で起きてもサーバー側の失敗（利用者の誤りにしない）
  it('時間切れは利用者の誤りに分けない', () => {
    expect(classifySharpError('decode', new Error('timeout: 1% complete'))).not.toBeInstanceOf(ImageInputError);
  });
});

describe('壊れた画像の文言（sharp の実物）', () => {
  /** 本物の画像の一部を壊したものを作る。 */
  async function corrupt(format: 'png' | 'jpeg' | 'webp', damage: (bytes: Buffer) => Buffer) {
    return damage(Buffer.from(await noise(200, 200).toFormat(format).toBuffer()));
  }
  /** 先頭から offset バイトを、0xff で上書きする。 */
  const overwrite = (offset: number, length: number) => (bytes: Buffer) => {
    bytes.fill(0xff, offset, offset + length);
    return bytes;
  };
  const cut = (fraction: number) => (bytes: Buffer) => bytes.subarray(0, Math.floor(bytes.length * fraction));
  /**
   * WebP の画素のデータ（VP8 の最初の区画より後ろ）だけを半分で切り、RIFF と VP8 の塊の長さを切った後に合わせる。
   * 入れ物とヘッダーは正しいまま画素のデータだけが足りないので、復号は必ず途中でデータが尽きて失敗する
   * （切る前と同じバイトを同じ順に読むので、元の画像を最後まで復号するのに要るデータが無くなる）。
   * 画素のデータの途中を上書きするだけだと、非可逆の WebP には検査値が無いため、雑音の画像によっては
   * 崩れた画素のまま最後まで読めてしまい、失敗にならない回がある（雑音は毎回違うので、数パーセントの回で起きる）。
   */
  const truncatePixels = (bytes: Buffer) => {
    // 単純な非可逆の WebP（RIFF の中が VP8 の塊 1 つだけ）で、キーフレームであることを確かめてから切る
    expect(webpChunks(bytes)).toEqual(['VP8 ']);
    const vp8Start = 20; // RIFF の見出し 12 バイトと、塊の見出し 8 バイトの後ろ
    expect(bytes[vp8Start] & 1).toBe(0);
    // フレームの見出し（3 バイト）の上位 19 ビットが最初の区画（ヘッダーの区画）の長さ。
    // その後ろにキーフレームの印と寸法の 7 バイトが続き、最初の区画の後ろが画素のデータ
    const firstPartitionSize = bytes.readUIntLE(vp8Start, 3) >> 5;
    const pixelStart = vp8Start + 10 + firstPartitionSize;
    let end = pixelStart + Math.floor((bytes.length - pixelStart) / 2);
    end -= end % 2; // RIFF の塊の長さを偶数にそろえる（奇数だと詰め物の 1 バイトが要る）
    expect(end).toBeGreaterThan(pixelStart);
    const truncated = Buffer.from(bytes.subarray(0, end));
    truncated.writeUInt32LE(end - 8, 4);
    truncated.writeUInt32LE(end - vp8Start, 16);
    return truncated;
  };

  // 本物の sharp が出す文言で、利用者の誤り（400）に分かれること
  it.each<[string, 'png' | 'jpeg' | 'webp', (bytes: Buffer) => Buffer, RegExp]>([
    ['PNG のヘッダーが壊れている', 'png', overwrite(12, 28), /^Input buffer has corrupt header/],
    ['PNG が途中で切れている', 'png', cut(0.5), /^vipspng: libpng read error/],
    ['JPEG が途中で切れている', 'jpeg', cut(0.5), /^VipsJpeg: premature end of JPEG image/],
    ['JPEG が先頭だけ', 'jpeg', (bytes) => bytes.subarray(0, 3), /^Input buffer has corrupt header: VipsJpeg/],
    ['WebP が途中で切れている', 'webp', cut(0.5), /^Input buffer has corrupt header: webp: unable to parse image/],
    // 入れ物の長さを合わせてあるので、上の「途中で切れている」と違い、ヘッダーは読めて画素の復号で失敗する
    ['WebP の画素が壊れている', 'webp', truncatePixels, /^webp\dvips: unable to read pixels/],
  ])('%s は 400 の側', async (_label, format, damage, expectedMessage) => {
    const broken = await corrupt(format, damage);
    const error = await convertImage(broken, 'map').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidImageError);
    expect(((error as InvalidImageError).cause as Error).message).toMatch(expectedMessage);
  });

  // 検査値の違う PNG は、sharp が "Unknown error" としか言わないので、確かめられない側（500）に倒す
  it('PNG の IHDR の検査値が違うものは 500 の側', async () => {
    const png = Buffer.from(await solid(64, 64).png().toBuffer());
    png[29] ^= 0xff;
    const error = await convertImage(png, 'map').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImageConversionError);
    expect(((error as ImageConversionError).cause as Error).message).toBe('Unknown error');
  });
});

describe('変換の順番待ちと時間切れ', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // 同時に頼まれた変換は、1 件ずつ順番に行う（sharp の処理が重ならない）
  it('同時の変換は重ならない', async () => {
    const images = await Promise.all([solid(300, 200).png().toBuffer(), noise(300, 200).png().toBuffer(), solid(200, 300, '#00ff00').jpeg().toBuffer()]);
    // sharp の書き出し（toBuffer）の実行中の数を数える（中身は本物のまま）
    const original = sharp.prototype.toBuffer;
    let active = 0;
    let maxActive = 0;
    vi.spyOn(sharp.prototype, 'toBuffer').mockImplementation(function (this: Sharp, ...args: unknown[]) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const result = (original as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      return result.finally(() => {
        active -= 1;
      });
    } as typeof original);
    const results = await Promise.all(images.map((image) => convertImage(image, 'spot')));
    expect(results).toHaveLength(3);
    expect(maxActive).toBe(1);
  });

  // 前の変換が長く終わらず、順番待ちが上限（15 秒）を過ぎたら、変換せずに混雑の失敗にする
  it('順番待ちが長すぎたら ImageConversionBusyError', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // 変換の順番を、ほかの変換で塞いでおく
    let release!: () => void;
    const blocker = runSerially(CONVERT_QUEUE_KEY, () => new Promise<void>((resolve) => { release = resolve; }), {
      waitTimeoutMs: 60_000,
      holdLimitMs: 60_000,
    });
    const waiting = convertImage(await solid(8, 8).png().toBuffer(), 'map').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CONVERT_QUEUE_WAIT_MS);
    const error = await waiting;
    expect(error).toBeInstanceOf(ImageConversionBusyError);
    expect(error).toBeInstanceOf(ImageConversionError);
    expect(error).not.toBeInstanceOf(ImageInputError);
    release();
    await blocker;
  });

  // ヘッダーの読み取りが返らないときは、HEADER_TIMEOUT_MS で打ち切り、次の変換に番を渡す
  it('ヘッダーの読み取りが返らなければ時間切れにする', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // 返らない読み取りの代わりに、打ち切った後で失敗する読み取りにする（未処理の失敗にならないことも確かめる）
    let failLater!: (error: Error) => void;
    vi.spyOn(sharp.prototype, 'metadata').mockImplementationOnce((() =>
      new Promise((_, reject) => {
        failLater = reject;
      })) as unknown as typeof sharp.prototype.metadata);
    const png = await solid(8, 8).png().toBuffer();
    const pending = convertImage(png, 'map').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS);
    const error = await pending;
    expect(error).toBeInstanceOf(ImageConversionTimeoutError);
    failLater(new Error('late failure'));
    vi.useRealTimers();
    // 打ち切った後も、次の変換はふつうに通る
    await expect(convertImage(png, 'map')).resolves.toMatchObject({ width: 8, height: 8 });
  });
});
