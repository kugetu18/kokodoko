/**
 * 管理者が登録した画像（マップ・スポットの画像）を、保存の前に WebP へ変換する。
 *
 * - 読み込める形式は PNG・JPEG・WebP だけ。申告された MIME は見ず、先頭のバイト（署名）で判定する。
 *   あわせて sharp（libvips）の側でも、この 3 つ以外の読み込みを止める。SVG や HEIF の読み込み部品には
 *   過去に重大な脆弱性があったため、署名の確認をすり抜けても読ませない二重の守りにする。
 * - EXIF の向きを直してから書き出し、付帯情報（EXIF・位置情報・XMP・ICC など）は残さない。透過は保つ。
 *   アニメーションは 1 枚目だけを使う。
 * - 用途ごとに長辺の上限まで縦横比を保って縮める（拡大はしない）。ピンの位置は 0〜1 の割合で持つので、
 *   縦横比を保てば位置はずれない。
 * - 失敗は 2 種類に分ける。ImageInputError（利用者の誤り。登録の API は 400 で返す）と
 *   ImageConversionError（サーバー側の失敗。500 で返す）。変換に失敗したときに元の形式で保存する逃げ道は持たない
 *   （容量の大きい元の画像が残ると、軽くする目的に反するため）。
 * - 品質・上限はすべてこのファイルの定数。環境ごとに変える値ではないので、環境変数にはしない。
 */
import sharp, { type Metadata, type OutputInfo, type WebpOptions } from 'sharp';
import { SerialQueueTimeoutError, runSerially } from './serial';

export type ImagePurpose = 'map' | 'spot';

export const WEBP_CONTENT_TYPE = 'image/webp';

export interface ImageProfile {
  /** 長辺の上限（px）。これより大きければ縦横比を保って縮める。 */
  maxLongEdge: number;
  /** 非可逆 WebP の品質（1〜100）。 */
  quality: number;
  /** 色の間引きを賢く行い、細い色付きの線や文字の縁のにじみを抑える（書き出しは少し遅くなる）。 */
  smartSubsample: boolean;
  /** 可逆の WebP でも書き出し、非可逆より小さければそちらを使う。 */
  tryLossless: boolean;
}

/**
 * 用途ごとの書き出しの設定。
 * - マップは文字と細い線の多い図版。2000×2800 の地図を品質 75〜90 で書き出し、小さい文字・細い線・
 *   点線のある場所を 4 倍以上に拡大して PNG と見比べた。75 では淡い細い線（草の印・駐車場の白線）が
 *   消えかけたので、差が気にならない範囲でいちばん軽い 80 にした（約 2.4MB の PNG が約 0.77MB）。
 *   長辺 4096px は、来館者画面で 4 倍まで拡大しても粗さが目立たない大きさ。
 * - スポットの画像は写真や絵。表示は高さ 240px・幅 384px までで、元より縮めて見せるので、マップほど
 *   細部の劣化が目に付かない。看板の絵（1200×800）を 3 倍に拡大して比べ、文字の縁に差が見えない
 *   75 にした（70 は灰色の面にむらが出始め、容量も 3% ほどしか減らない）。
 *   画素の密度が 3 倍の画面でも長辺 1280px で足りる。
 *   単色の多い絵では、可逆の WebP のほうが非可逆より小さかった（看板の絵 4 枚で、非可逆 22〜45KB に対し
 *   可逆 13〜34KB）。写真では逆に非可逆がずっと小さいので、両方で書き出して小さい方を使う。
 *   1280px 以内なら、可逆の書き出しも 1 秒未満で終わる。
 * - マップは可逆にすると大きくなる（地図で約 1.4MB。非可逆の約 1.8 倍）うえ、書き出しに時間がかかるので試さない。
 */
export const IMAGE_PROFILES: Readonly<Record<ImagePurpose, Readonly<ImageProfile>>> = {
  map: { maxLongEdge: 4096, quality: 80, smartSubsample: true, tryLossless: false },
  spot: { maxLongEdge: 1280, quality: 75, smartSubsample: false, tryLossless: true },
};

/**
 * 読み込む画像の画素数の上限（幅×高さ）。サーバーはメモリ 1GiB なので、展開して 4 色で約 160MB に収まる
 * 4,000 万画素で止める（sharp の既定は 2 億 6,800 万画素で、展開すると 1GiB を超えうる）。
 */
export const MAX_INPUT_PIXELS = 40_000_000;

/**
 * 時間切れ。変換の順番待ち（最長 15 秒）と変換そのもの（下の 3 つ）を合わせて約 32 秒を目安にし、サーバーの要求の
 * 打ち切り（60 秒）までに、登録の API の同じ対象の順番待ち（最長 10 秒）と保存・記録の更新・古い画像の削除に
 * 使える時間を残す。数字は目安で、要求全体が 60 秒に収まることを保証するものではない。最初の記録の読み取り・
 * 受け取ったファイルの読み込み・保存先と記録の呼び出しの時間は含まず、それらの呼び出しには時間切れが無い
 * （同じ対象の処理には持ち時間も無く、終わるまで次に番を渡さない。upload.ts を参照）。
 * - ヘッダーの読み取り（ミリ秒）：sharp の timeout() は画素を展開する処理にしか効かず、metadata() には
 *   付けられない。そこで待つ側で打ち切る（ネイティブの処理そのものは止められないが、ヘッダーだけの読み取りなので
 *   短い）。
 * - 展開〜縮小（秒）：4,000 万画素の展開と縮小でも、手元で 1 秒未満。
 * - 書き出し（秒）：4096×4096 の細かい画像の非可逆の書き出しが、手元で約 6 秒。非可逆と可逆の 2 つを
 *   書き出すときは、この秒数を 2 つで分け合う（それぞれ 5 秒。スポットの画像は 1280px までなので 1 秒未満）。
 */
export const HEADER_TIMEOUT_MS = 2_000;
export const DECODE_TIMEOUT_SECONDS = 5;
export const ENCODE_TIMEOUT_SECONDS = 10;

/**
 * 変換は、サーバーの中で 1 件ずつ順番に行う。大きな画像の変換が同時に走ると、展開した画素だけで
 * 数百 MB になり、メモリ 1GiB を使い切りうるため。
 * - 順番を待つのは最長 15 秒。過ぎたら変換せずに ImageConversionBusyError（混雑。サーバー側の失敗）にする。
 * - 1 件の変換が 20 秒を過ぎても終わらないときは、次の変換に番を渡す（上の時間切れで、通常はそれより前に終わる）。
 */
export const CONVERT_QUEUE_WAIT_MS = 15_000;
export const CONVERT_HOLD_LIMIT_MS = 20_000;
/** 変換の順番待ちのキー（試験で順番を塞ぐために公開する）。 */
export const CONVERT_QUEUE_KEY = 'image-convert';

/** 読み込みを許す libvips の読み込み部品。下位の Buffer 版・File 版などもまとめて許される。 */
const ALLOWED_LOADERS = ['VipsForeignLoadPng', 'VipsForeignLoadJpeg', 'VipsForeignLoadWebp'];

export type SourceFormat = 'png' | 'jpeg' | 'webp';

export interface ConvertedImage {
  /** 書き出した WebP のバイト列（もとが WebP でも、必ず展開して書き出し直したもの）。 */
  bytes: Buffer;
  /** 向きを直し、縮めた後の実寸。 */
  width: number;
  height: number;
  contentType: typeof WEBP_CONTENT_TYPE;
}

/** 利用者の誤りによる失敗の基底（登録の API は 400 で返す）。 */
export class ImageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageInputError';
  }
}

/** PNG・JPEG・WebP のどれでもない（SVG・GIF・HEIF・画像でないバイトを含む）。 */
export class UnsupportedImageFormatError extends ImageInputError {
  constructor() {
    super('ファイルの中身が PNG / JPEG / WebP の画像ではありません');
    this.name = 'UnsupportedImageFormatError';
  }
}

/** 形式の署名はあるが、画像として読めない（壊れている・途中で切れている・署名と中身が違う）。 */
export class InvalidImageError extends ImageInputError {
  readonly cause: unknown;
  constructor(cause?: unknown) {
    super('画像を読み込めませんでした（ファイルが壊れている可能性があります）');
    this.name = 'InvalidImageError';
    this.cause = cause;
  }
}

/** 画素数が MAX_INPUT_PIXELS を超える。 */
export class ImageTooLargeError extends ImageInputError {
  constructor() {
    super(`画像の画素数が大きすぎます（幅×高さ ${MAX_INPUT_PIXELS.toLocaleString('en-US')} 画素以下にしてください）`);
    this.name = 'ImageTooLargeError';
  }
}

/** サーバー側の失敗（書き出しの失敗・想定外の失敗。登録の API は 500 で返す）。 */
export class ImageConversionError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ImageConversionError';
    this.cause = cause;
  }
}

/** 時間切れ。サーバー側の失敗として扱う。 */
export class ImageConversionTimeoutError extends ImageConversionError {
  constructor(cause?: unknown) {
    super('画像の変換が時間内に終わりませんでした', cause);
    this.name = 'ImageConversionTimeoutError';
  }
}

/** 変換の順番待ちが長すぎて、変換しなかった（混雑）。サーバー側の失敗として扱う。 */
export class ImageConversionBusyError extends ImageConversionError {
  constructor(cause?: unknown) {
    super('画像の変換の順番待ちが時間内に終わりませんでした', cause);
    this.name = 'ImageConversionBusyError';
  }
}

/** 先頭のバイトから形式を判定する。PNG・JPEG・WebP 以外は null。 */
export function detectImageFormat(input: Uint8Array): SourceFormat | null {
  const startsWith = (bytes: number[], offset = 0) =>
    input.length >= offset + bytes.length && bytes.every((b, i) => input[offset + i] === b);
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'jpeg';
  // "RIFF" <4 バイトの長さ> "WEBP"
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  return null;
}

/**
 * sharp の設定を、変換のたびにかけ直す。sharp の設定はプロセス全体で 1 つなので、同じ設定をほかの処理が
 * 変えても、読み込みの部品の制限が外れないようにするため（Next の画像最適化〔/_next/image〕は無効にしてあるが、
 * 1 回かけるだけでは、ほかの処理による上書きを防げない）。並列 1 とキャッシュなしは、1 vCPU・メモリ 1GiB の
 * サーバーで来館者の要求を妨げず、変換の後にメモリを抱え込まないため。
 * この制限はプロセス全体に効くので、同じプロセスで sharp を使うほかの処理が読める形式も、この 3 つに狭まる。
 */
function configureSharp(): void {
  sharp.block({ operation: ['VipsForeignLoad'] });
  sharp.unblock({ operation: ALLOWED_LOADERS });
  sharp.concurrency(1);
  sharp.cache(false);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 画像の中身が壊れている・途中で切れている・対応しないと分かる、sharp（libvips）の実物の文言。
 * 試験で、壊れた画像を作って実際に出る文言を確かめてある（convert.test.ts の「壊れた画像の文言」）。
 * - "Input buffer has corrupt header: …"：ヘッダーが読めない（PNG の寸法 0・JPEG の不正な精度・WebP の不正な塊など）
 * - "vipspng: libpng read error"：PNG の本文が途中で切れている・壊れている
 * - "VipsJpeg: premature end of JPEG image" など：JPEG が途中で切れている・壊れている
 * - "webp2vips: unable to read pixels"：WebP の画素の塊が壊れている
 * ここに無い文言は、利用者の誤りと確かめられないので、サーバー側の失敗にする。
 */
const CORRUPT_INPUT_PATTERNS: readonly RegExp[] = [
  /^Input buffer has corrupt header/,
  /^vipspng: libpng read error/m,
  /^VipsJpeg: (premature end of JPEG image|Corrupt JPEG data|Bogus marker length|Empty JPEG image|Unsupported JPEG data precision)/m,
  /^VipsJpeg: (Quantization|Huffman) table 0x[0-9a-f]+ was not defined/m,
  /^webp\d?vips: unable to read pixels/m,
];

/** sharp の読み込みの部品が、対応しない中身（止めた形式を含む）のときに出す文言。 */
const UNSUPPORTED_INPUT_MESSAGE = 'Input buffer contains unsupported image format';

/** メモリの確保の失敗。中身に関係なくサーバー側の障害なので、ほかの判定より先に見る。 */
const MEMORY_FAILURE_PATTERN = /memory|alloc/i;

/**
 * sharp の失敗を、どの段で起きたかと文言から、利用者の誤りかサーバー側の失敗かに分ける。
 * - 時間切れ（"timeout: NN% complete"）・メモリの確保の失敗：どの段でもサーバー側の失敗
 * - 画素数の上限（"Input image exceeds pixel limit"）：利用者の誤り
 * - 書き出しの段のそれ以外：サーバー側の失敗
 * - 読み込みの段：対応しない中身・壊れた画像と分かる文言だけを利用者の誤りにし、それ以外
 *   （libvips の内部の障害など、判定が確かでないもの）はサーバー側の失敗にする
 */
export function classifySharpError(stage: 'decode' | 'encode', err: unknown): Error {
  const message = errorMessage(err);
  if (message.startsWith('timeout')) return new ImageConversionTimeoutError(err);
  if (MEMORY_FAILURE_PATTERN.test(message)) return new ImageConversionError('画像の変換でメモリが足りませんでした', err);
  if (message.includes('pixel limit')) return new ImageTooLargeError();
  if (stage === 'encode') return new ImageConversionError('WebP への書き出しに失敗しました', err);
  if (message.startsWith(UNSUPPORTED_INPUT_MESSAGE)) return new UnsupportedImageFormatError();
  if (CORRUPT_INPUT_PATTERNS.some((pattern) => pattern.test(message))) return new InvalidImageError(err);
  return new ImageConversionError('画像の読み込みで想定外の失敗が起きました', err);
}

/** 入力の共通の設定。画素数の上限は、ヘッダーを読む段（展開の前）と展開の段の両方で効く。 */
const INPUT_OPTIONS = {
  limitInputPixels: MAX_INPUT_PIXELS,
  // 途中で切れた・壊れたデータは失敗にする。'warning' より緩いのは、携帯電話の写真などで
  // 表示に支障のない警告（JPEG の末尾の余分なバイトなど）まで失敗にしないため
  failOn: 'error',
  // アニメーションは 1 枚目だけを読む（sharp の既定と同じだが、意図として明示する）
  pages: 1,
} as const;

/**
 * 画像を用途に合った WebP に変換する。もとが WebP でも、必ず展開して書き出し直す（付帯情報や想定外の塊、
 * 後ろに足されたデータを、公開の保存先に残さないため）。
 * 変換はサーバーの中で 1 件ずつ行い、順番待ちが長すぎるときは ImageConversionBusyError にする。
 */
export async function convertImage(input: Uint8Array, purpose: ImagePurpose): Promise<ConvertedImage> {
  return convertWithProfile(input, IMAGE_PROFILES[purpose]);
}

/** convertImage の本体。品質を比べる作業で、設定を差し替えて同じ処理を通すために分けてある。 */
export async function convertWithProfile(
  input: Uint8Array,
  profile: Readonly<ImageProfile>,
): Promise<ConvertedImage> {
  // 署名の確認は軽いので、順番待ちに並ぶ前に済ませる
  const format = detectImageFormat(input);
  if (!format) throw new UnsupportedImageFormatError();
  try {
    return await runSerially(CONVERT_QUEUE_KEY, () => convertNow(input, format, profile), {
      waitTimeoutMs: CONVERT_QUEUE_WAIT_MS,
      holdLimitMs: CONVERT_HOLD_LIMIT_MS,
    });
  } catch (err) {
    if (err instanceof SerialQueueTimeoutError) throw new ImageConversionBusyError(err);
    throw err;
  }
}

/** ヘッダーだけを読む。sharp の timeout() が効かないので、待つ側で HEADER_TIMEOUT_MS で打ち切る。 */
async function readHeader(source: Buffer): Promise<Metadata> {
  const reading = sharp(source, INPUT_OPTIONS).metadata();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ImageConversionTimeoutError()), HEADER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([reading, timedOut]);
  } catch (err) {
    if (err instanceof ImageConversionTimeoutError) {
      // 打ち切った後に読み取りが失敗しても、未処理の失敗として扱われないようにする
      reading.catch(() => undefined);
      throw err;
    }
    throw classifySharpError('decode', err);
  } finally {
    clearTimeout(timer);
  }
}

/** 順番が来た後の変換の本体。 */
async function convertNow(
  input: Uint8Array,
  format: SourceFormat,
  profile: Readonly<ImageProfile>,
): Promise<ConvertedImage> {
  configureSharp();
  const source = Buffer.from(input.buffer, input.byteOffset, input.byteLength);

  // 1. ヘッダーだけを読み、形式と画素数を確かめる（展開する前に巨大な画像を止める）。
  //    画素数の上限は、ヘッダーを読む時点で sharp が limitInputPixels で確かめ、超えれば ImageTooLargeError になる
  const metadata = await readHeader(source);
  // 署名で判定した形式と、libvips が読んだ形式が一致すること
  if (metadata.format !== format) throw new InvalidImageError();

  // 2. 展開・向きの補正・縮小までを行い、生の画素にする
  let pixels: { data: Buffer; info: OutputInfo };
  try {
    pixels = await sharp(source, INPUT_OPTIONS)
      .autoOrient()
      .resize({
        width: profile.maxLongEdge,
        height: profile.maxLongEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .raw({ depth: 'uchar' })
      .timeout({ seconds: DECODE_TIMEOUT_SECONDS })
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    throw classifySharpError('decode', err);
  }
  const { width, height, channels } = pixels.info;

  // 3. WebP に書き出す。生の画素から作るので、付帯情報は何も引き継がれない。
  //    可逆も試す用途では両方を書き出し、小さい方を使う（時間切れの秒数は 2 つで分け合う）
  const seconds = profile.tryLossless ? ENCODE_TIMEOUT_SECONDS / 2 : ENCODE_TIMEOUT_SECONDS;
  const encode = (option: WebpOptions) =>
    sharp(pixels.data, { raw: { width, height, channels } }).webp(option).timeout({ seconds }).toBuffer();
  let encoded: Buffer;
  try {
    encoded = await encode({ quality: profile.quality, smartSubsample: profile.smartSubsample });
    if (profile.tryLossless) {
      const lossless = await encode({ lossless: true });
      if (lossless.length < encoded.length) encoded = lossless;
    }
  } catch (err) {
    throw classifySharpError('encode', err);
  }
  return { bytes: encoded, width, height, contentType: WEBP_CONTENT_TYPE };
}
