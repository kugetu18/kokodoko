import { NextRequest, NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import {
  PLAIN_VISITOR_COOKIE,
  SECURE_VISITOR_COOKIE,
  applyVisitorCookie,
  isValidVisitorId,
  resolveChatVisitor,
  visitorCookieSettings,
} from './visitorCookie';

// 試験で使う正しい番号（小文字の v4 UUID）と、発行のたびに返す固定の番号
const VALID_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ISSUED_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
// 日本時間 2026-12-11 の昼（次の日本時間 0 時まで 12 時間）
const NOON = Date.parse('2026-12-11T03:00:00.000Z');

// Cookie ヘッダー付きの要求を作る
function requestWithCookie(cookie?: string) {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST',
    headers: cookie === undefined ? {} : { cookie },
  });
}

// 番号の形の検査
describe('isValidVisitorId', () => {
  it('小文字の v4 UUID だけを受け付ける', () => {
    expect(isValidVisitorId(VALID_ID)).toBe(true);
    expect(isValidVisitorId(crypto.randomUUID())).toBe(true);
  });

  it.each([
    ['大文字', VALID_ID.toUpperCase()],
    ['v1 の形', '0f8fad5b-d9cb-169f-a165-70867728950e'],
    ['variant が違う', '0f8fad5b-d9cb-469f-c165-70867728950e'],
    ['前後に余分な文字', ` ${VALID_ID}`],
    ['空文字', ''],
    ['短い', '0f8fad5b'],
  ])('%s は受け付けない', (_label, value) => {
    expect(isValidVisitorId(value)).toBe(false);
  });

  it('文字列でなければ受け付けない', () => {
    expect(isValidVisitorId(undefined)).toBe(false);
    expect(isValidVisitorId(123)).toBe(false);
  });
});

// APP_ORIGIN からの名前と Secure の決定
describe('visitorCookieSettings', () => {
  it('https なら __Host- 付きの名前で Secure', () => {
    expect(visitorCookieSettings('https://app.example.com')).toEqual({ name: SECURE_VISITOR_COOKIE, secure: true });
    expect(SECURE_VISITOR_COOKIE).toBe('__Host-kokodoko_visitor');
  });

  it('http・未設定なら Secure なしで http 用の名前', () => {
    expect(visitorCookieSettings('http://localhost:3000')).toEqual({ name: PLAIN_VISITOR_COOKIE, secure: false });
    expect(visitorCookieSettings(undefined)).toEqual({ name: PLAIN_VISITOR_COOKIE, secure: false });
    expect(PLAIN_VISITOR_COOKIE).toBe('kokodoko_visitor');
  });
});

// 要求の Cookie から来館者を決める
describe('resolveChatVisitor', () => {
  const http = visitorCookieSettings(undefined);
  const https = visitorCookieSettings('https://app.example.com');
  const createId = () => ISSUED_ID;

  it('正しい番号の Cookie があればその番号を使い、発行しない', () => {
    const visitor = resolveChatVisitor(requestWithCookie(`${PLAIN_VISITOR_COOKIE}=${VALID_ID}`), http, createId);
    expect(visitor).toEqual({ id: VALID_ID, issued: false });
  });

  it.each([
    ['Cookie が無い', undefined],
    ['形が違う', `${PLAIN_VISITOR_COOKIE}=not-a-uuid`],
    ['大文字の UUID', `${PLAIN_VISITOR_COOKIE}=${VALID_ID.toUpperCase()}`],
    ['空', `${PLAIN_VISITOR_COOKIE}=`],
  ])('%s なら新しい番号を発行する', (_label, cookie) => {
    expect(resolveChatVisitor(requestWithCookie(cookie), http, createId)).toEqual({ id: ISSUED_ID, issued: true });
  });

  it('今の scheme の名前の Cookie だけを読む（https で http 用の名前は読まない）', () => {
    const plainOnly = requestWithCookie(`${PLAIN_VISITOR_COOKIE}=${VALID_ID}`);
    expect(resolveChatVisitor(plainOnly, https, createId)).toEqual({ id: ISSUED_ID, issued: true });
    const secure = requestWithCookie(`${SECURE_VISITOR_COOKIE}=${VALID_ID}`);
    expect(resolveChatVisitor(secure, https, createId)).toEqual({ id: VALID_ID, issued: false });
  });

  it('createId を渡さなければ crypto.randomUUID() の番号を発行する', () => {
    const visitor = resolveChatVisitor(requestWithCookie(), http);
    expect(visitor.issued).toBe(true);
    expect(isValidVisitorId(visitor.id)).toBe(true);
  });
});

// 応答への Set-Cookie の付与
describe('applyVisitorCookie', () => {
  it('発行したときだけ、HttpOnly・SameSite=Lax・Path=/・次の日本時間 0 時までの Max-Age で付ける（http）', () => {
    const response = applyVisitorCookie(
      NextResponse.json({}),
      { id: ISSUED_ID, issued: true },
      visitorCookieSettings(undefined),
      NOON,
    );
    const header = response.headers.get('set-cookie') ?? '';
    expect(header).toContain(`${PLAIN_VISITOR_COOKIE}=${ISSUED_ID}`);
    expect(header).toContain('Path=/');
    expect(header).toContain('HttpOnly');
    expect(header).toMatch(/SameSite=lax/i);
    expect(header).toContain(`Max-Age=${12 * 60 * 60}`);
    expect(header).not.toMatch(/Secure/i);
    expect(header).not.toMatch(/Domain=/i);
  });

  it('https では __Host- 付きの名前で Secure を付ける', () => {
    const response = applyVisitorCookie(
      NextResponse.json({}),
      { id: ISSUED_ID, issued: true },
      visitorCookieSettings('https://app.example.com'),
      NOON,
    );
    const header = response.headers.get('set-cookie') ?? '';
    expect(header).toContain(`${SECURE_VISITOR_COOKIE}=${ISSUED_ID}`);
    expect(header).toContain('Secure');
    expect(header).toContain('Path=/');
  });

  it('日本時間 0 時の 1 秒前に発行すると、Max-Age は 1 秒（その日の終わりまで）', () => {
    const midnight = Date.parse('2026-12-11T15:00:00.000Z');
    const response = applyVisitorCookie(
      NextResponse.json({}),
      { id: ISSUED_ID, issued: true },
      visitorCookieSettings(undefined),
      midnight - 1000,
    );
    expect(response.headers.get('set-cookie')).toContain('Max-Age=1;');
  });

  it('正しい Cookie があった（発行していない）ときは付けない', () => {
    const response = applyVisitorCookie(
      NextResponse.json({}),
      { id: VALID_ID, issued: false },
      visitorCookieSettings(undefined),
      NOON,
    );
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
