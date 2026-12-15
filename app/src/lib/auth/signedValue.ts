/**
 * サーバーが発行する署名付きの値（Cookie に入れる）。
 *
 * 形: `v1.<base64url(JSON)>.<base64url(HMAC-SHA256)>`
 *   - 鍵は ADMIN_SESSION_SECRET の UTF-8 バイト列
 *   - HMAC の入力は「用途の接頭辞 + payload の base64url」。用途ごとに接頭辞を変え、
 *     ある用途の値を別の用途の Cookie に入れ替えても署名が合わないようにする
 *
 * 検証はどれも例外を投げず、不正な値は null を返す。
 */
// 名前付き import でなく既定の import にするのは、テストで timingSafeEqual を spy できるようにするため
// （ESM の名前空間は書き換えられないが、既定の import は書き換えられる CJS のオブジェクト）。
import crypto from 'node:crypto';

const FORMAT_VERSION = 'v1';
// HMAC-SHA256 の出力長。これと違う長さの署名は比べるまでもなく不正
const SIGNATURE_BYTES = 32;
// base64url（パディングなし）の文字だけ
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function hmac(purpose: string, payloadB64: string, secret: string): Buffer {
  return crypto
    .createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(`${purpose}${payloadB64}`, 'utf8')
    .digest();
}

/**
 * base64url を厳密に読む。Buffer.from(…, 'base64url') は不正な文字や半端な末尾を黙って読み飛ばすので、
 * 文字の形を検査し、エンコードし直して入力と一致するものだけを受け付ける（別の綴りで同じ値が通らないようにする）。
 */
export function decodeBase64UrlStrict(value: string): Buffer | null {
  if (!BASE64URL.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) return null;
  return bytes;
}

/** payload を JSON にして署名し、Cookie に入れられる文字列にする */
export function signValue(purpose: string, payload: unknown, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = hmac(purpose, payloadB64, secret).toString('base64url');
  return `${FORMAT_VERSION}.${payloadB64}.${signature}`;
}

/** 署名を確かめ、正しければ JSON を読んだ値を返す。形・署名・JSON のどれかが不正なら null */
export function verifySignedValue(purpose: string, value: string, secret: string): unknown {
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [version, payloadB64, signatureB64] = parts;
  if (version !== FORMAT_VERSION) return null;

  // 署名の比較（長さが違う時点で不正。同じ長さなら定数時間で比べる）
  const given = decodeBase64UrlStrict(signatureB64);
  if (given === null || given.length !== SIGNATURE_BYTES) return null;
  const payloadBytes = decodeBase64UrlStrict(payloadB64);
  if (payloadBytes === null) return null;
  if (!crypto.timingSafeEqual(given, hmac(purpose, payloadB64, secret))) return null;

  // 署名が合っても、壊れた JSON は受け付けない
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes)) as unknown;
  } catch {
    return null;
  }
}

/** 文字列を定数時間で比べる。長さの差も時間に出さないよう、先に SHA-256 で 32 バイトに揃える */
export function constantTimeEqual(a: string, b: string): boolean {
  const digest = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/** 秒単位の整数か（NaN・Infinity・小数・数値以外を弾く） */
export function isEpochSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** 現在時刻（秒） */
export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
