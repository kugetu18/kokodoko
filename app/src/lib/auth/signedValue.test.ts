import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  constantTimeEqual,
  decodeBase64UrlStrict,
  isEpochSeconds,
  nowSeconds,
  signValue,
  verifySignedValue,
} from './signedValue';

const SECRET = 'signed-value-secret-0123456789abcdef';
const PURPOSE = 'test.v1.';

/** 署名を自前で計算する（形式の仕様どおりかを外から確かめる） */
function expectedSignature(purpose: string, payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${purpose}${payloadB64}`).digest('base64url');
}

describe('signValue', () => {
  it('v1.<base64url(JSON)>.<base64url(HMAC)> の形で、HMAC の入力は接頭辞 + payload', () => {
    const value = signValue(PURPOSE, { a: 1 }, SECRET);
    const [version, payloadB64, signature] = value.split('.');
    expect(version).toBe('v1');
    expect(JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))).toEqual({ a: 1 });
    expect(signature).toBe(expectedSignature(PURPOSE, payloadB64, SECRET));
  });
});

describe('verifySignedValue', () => {
  it('正しい値は payload を返す', () => {
    expect(verifySignedValue(PURPOSE, signValue(PURPOSE, { a: 'x' }, SECRET), SECRET)).toEqual({ a: 'x' });
  });

  it('鍵が違えば null', () => {
    expect(verifySignedValue(PURPOSE, signValue(PURPOSE, { a: 1 }, SECRET), `${SECRET}-other`)).toBeNull();
  });

  it('用途の接頭辞が違えば null（別の用途の値を入れ替えさせない）', () => {
    expect(verifySignedValue('other.v1.', signValue(PURPOSE, { a: 1 }, SECRET), SECRET)).toBeNull();
  });

  it('payload を書き換えれば null', () => {
    const [, , signature] = signValue(PURPOSE, { email: 'a@example.com' }, SECRET).split('.');
    const forged = Buffer.from(JSON.stringify({ email: 'b@example.com' })).toString('base64url');
    expect(verifySignedValue(PURPOSE, `v1.${forged}.${signature}`, SECRET)).toBeNull();
  });

  it.each([
    ['空', ''],
    ['区切りが 2 つ', 'v1.abc'],
    ['区切りが 4 つ', 'v1.a.b.c'],
    ['版が違う', 'v2.e30.AAAA'],
  ])('形が不正なら null: %s', (_label, value) => {
    expect(verifySignedValue(PURPOSE, value, SECRET)).toBeNull();
  });

  it('32 バイトでない署名は比べる前に null（timingSafeEqual を呼ばない）', () => {
    const spy = vi.spyOn(crypto, 'timingSafeEqual');
    const [, payloadB64, signature] = signValue(PURPOSE, { a: 1 }, SECRET).split('.');
    const short = Buffer.from(signature, 'base64url').subarray(0, 31).toString('base64url');
    expect(verifySignedValue(PURPOSE, `v1.${payloadB64}.${short}`, SECRET)).toBeNull();
    expect(verifySignedValue(PURPOSE, `v1.${payloadB64}.${signature}AA`, SECRET)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('base64url でない文字・正規形でない綴りは null', () => {
    const [, payloadB64, signature] = signValue(PURPOSE, { a: 1 }, SECRET).split('.');
    expect(verifySignedValue(PURPOSE, `v1.${payloadB64}.${signature}=`, SECRET)).toBeNull();
    expect(verifySignedValue(PURPOSE, `v1.${payloadB64}+.${signature}`, SECRET)).toBeNull();
  });

  it('署名が合っていても JSON として壊れていれば null', () => {
    const payloadB64 = Buffer.from('{not json').toString('base64url');
    const value = `v1.${payloadB64}.${expectedSignature(PURPOSE, payloadB64, SECRET)}`;
    expect(verifySignedValue(PURPOSE, value, SECRET)).toBeNull();
  });
});

describe('decodeBase64UrlStrict', () => {
  it('正規形だけを読む', () => {
    expect(decodeBase64UrlStrict('YWJj')?.toString()).toBe('abc');
    expect(decodeBase64UrlStrict('YWI')?.toString()).toBe('ab');
    // 末尾の余りのビットが 0 でない綴りは、同じバイト列の別の綴りなので弾く
    expect(decodeBase64UrlStrict('YWJ')).toBeNull();
    expect(decodeBase64UrlStrict('')).toBeNull();
    expect(decodeBase64UrlStrict('YW/j')).toBeNull();
  });
});

describe('constantTimeEqual / isEpochSeconds / nowSeconds', () => {
  it('constantTimeEqual は長さが違っても例外を投げずに比べる', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });

  it('isEpochSeconds は整数だけを受け付ける', () => {
    expect(isEpochSeconds(1)).toBe(true);
    expect(isEpochSeconds(0)).toBe(true);
    expect(isEpochSeconds(1.5)).toBe(false);
    expect(isEpochSeconds(Number.NaN)).toBe(false);
    expect(isEpochSeconds(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isEpochSeconds('1')).toBe(false);
    expect(isEpochSeconds(undefined)).toBe(false);
  });

  it('nowSeconds は Date.now() の秒（切り捨て）', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_999);
    expect(nowSeconds()).toBe(1_700_000_000);
  });
});
