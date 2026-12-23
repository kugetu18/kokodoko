/**
 * 紹介ページ（/）の lint の制限が効いていることを、lint を別に動かさなくても見張る試験。
 *
 * 紹介ページはログインなしで開けるので、データベース・AI・秘密の値・要求の中身・外への通信に触れないことを
 * eslint.config.mjs で縛っている。設定の書き換えで制限が黙って外れないよう、禁じた書き方を紹介ページのファイルに
 * 書いたことにして lint し、落ちることを確かめる。今の紹介ページのファイルが通ることも確かめる。
 *
 * - 本物の設定ファイルを ESLint の API で読む（設定ファイルを直接 import すると Next の lint の設定の読み込みが失敗するため）。
 * - 書いたことにするファイルの名前は、実在する紹介ページのファイルにする（型情報を使う lint は、実在するファイルにしか当たらないため）。
 *   中身は lintText に渡した文字列が使われ、ディスクのファイルは変わらない。
 */
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

// app/ の直下（eslint.config.mjs がある所）と、書いたことにする紹介ページのファイル
const APP_DIR = join(__dirname, '..', '..', '..');
const LANDING_FILE = join(APP_DIR, 'src', 'components', 'landing', 'demoScript.ts');
const LANDING_PAGE = join(APP_DIR, 'src', 'app', 'page.tsx');
const ORIGIN_FILE = join(APP_DIR, 'src', 'components', 'landing', 'landingOrigin.ts');
const QR_FILE = join(APP_DIR, 'src', 'components', 'landing', 'landingQr.ts');
const REQUEST_FILE = join(APP_DIR, 'src', 'components', 'landing', 'landingRequest.ts');
const ANALYTICS_FILE = join(APP_DIR, 'src', 'components', 'landing', 'LandingAnalytics.tsx');

// 型情報を使う lint の準備（TypeScript のプログラムを作る）に数秒かかるので、待ち時間を長めにする
const LINT_TIMEOUT_MS = 60_000;

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: APP_DIR });
});

// 文字列を、指定したファイルに書いたことにして lint し、出た指摘のルール名を返す
async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => m.ruleId ?? `fatal: ${m.message}`);
}

describe('紹介ページのファイルで落ちる書き方', () => {
  // [説明, 紹介ページのファイルに書く文字列, 落とすルール]
  const cases: [string, string, string][] = [
    // @/lib はまるごと読み込めない（公開元 URL は landingOrigin の読み口から得る）
    ['データの入口', "import { getRepositories } from '@/lib/data';\nexport const a = getRepositories;", 'no-restricted-imports'],
    ['env を直接', "import { env } from '@/lib/env';\nexport const a = env;", 'no-restricted-imports'],
    ['認証の設定を直接', "import { isValidAppOrigin } from '@/lib/auth/config';\nexport const a = isValidAppOrigin;", 'no-restricted-imports'],
    ['env の再輸出', "export * from '@/lib/env';", 'no-restricted-imports'],
    // 許した別名の後ろに .. を付けて外へ出る
    ['別名の後ろの ..', "import { getRepositories } from '@/components/landing/../../lib/data';\nexport const a = getRepositories;", 'no-restricted-imports'],
    ['相対の ..', "import SearchBar from './../visitor/SearchBar';\nexport const a = SearchBar;", 'no-restricted-imports'],
    // 名指しで許していない画面の部品と、ほかの画面
    ['来館者画面の本体', "import VisitorView from '@/components/VisitorView';\nexport const a = VisitorView;", 'no-restricted-imports'],
    ['管理画面', "import * as admin from '@/app/admin/page';\nexport const a = admin;", 'no-restricted-imports'],
    // 要求の Host や Cookie を読める Next の読み口
    ['next/headers', "import { headers } from 'next/headers';\nexport const a = headers;", 'no-restricted-imports'],
    ['next/server', "import { NextRequest } from 'next/server';\nexport const a = NextRequest;", 'no-restricted-imports'],
    // 外の script を足せる Next の部品
    ['next/script', "import Script from 'next/script';\nexport const a = Script;", 'no-restricted-imports'],
    // Node の通信・プロセスの部品（node: の有無の両方）
    ['node:http', "import * as http from 'node:http';\nexport const a = http;", 'no-restricted-imports'],
    ['https', "import * as https from 'https';\nexport const a = https;", 'no-restricted-imports'],
    ['node:net', "import * as net from 'node:net';\nexport const a = net;", 'no-restricted-imports'],
    ['dgram', "import * as dgram from 'dgram';\nexport const a = dgram;", 'no-restricted-imports'],
    ['node:tls', "import * as tls from 'node:tls';\nexport const a = tls;", 'no-restricted-imports'],
    ['child_process', "import * as cp from 'child_process';\nexport const a = cp;", 'no-restricted-imports'],
    // 許していない外部の部品
    ['外部の部品', "import QRCode from 'qrcode';\nexport const a = QRCode;", 'no-restricted-imports'],
    // 動的 import・require・'use server'
    ['動的 import', "export const a = () => import('./demoScript');", 'no-restricted-syntax'],
    ['use server', "'use server';\nexport async function act() {\n  return 1;\n}", 'no-restricted-syntax'],
    // 通信・秘密の値・実行の口になるグローバル
    ['process.env', 'export const a = process.env.ADMIN_SESSION_SECRET;', 'no-restricted-globals'],
    ['fetch', "export const a = () => fetch('/api/x');", 'no-restricted-globals'],
    ['globalThis の名前の組み立て', "export const a = globalThis['fet' + 'ch'];", 'no-restricted-globals'],
    ['WebSocket', "export const a = () => new WebSocket('ws://example.com');", 'no-restricted-globals'],
    ['sendBeacon', "export const a = () => navigator.sendBeacon('/x');", 'no-restricted-globals'],
    ['document.cookie', 'export const a = () => document.cookie;', 'no-restricted-globals'],
    ['eval', "export const a = () => eval('1');", 'no-restricted-globals'],
  ];

  it.each(cases)(
    '%s',
    async (_name, code, rule) => {
      expect(await ruleIds(code, LANDING_FILE)).toContain(rule);
    },
    LINT_TIMEOUT_MS,
  );

  // page.tsx（.tsx）にも同じ制限が当たる
  it(
    'page.tsx でもデータの入口は落ちる',
    async () => {
      const code = "import { getRepositories } from '@/lib/data';\nexport const a = getRepositories;";
      expect(await ruleIds(code, LANDING_PAGE)).toContain('no-restricted-imports');
    },
    LINT_TIMEOUT_MS,
  );
});

describe('公開元 URL の読み口（landingOrigin.ts）で落ちる書き方', () => {
  // このファイルだけは @/lib/env の env と @/lib/auth/config の isValidAppOrigin を読み込めるが、それ以外は落とす
  const head = "import { env } from '@/lib/env';\n";
  const cases: [string, string, string][] = [
    ['env の名前空間での読み込み', "import * as all from '@/lib/env';\nexport const a = all;", 'no-restricted-imports'],
    ['認証の設定のほかの関数', "import { readAuthConfigState } from '@/lib/auth/config';\nexport const a = readAuthConfigState;", 'no-restricted-imports'],
    ['データの入口', "import { getRepositories } from '@/lib/data';\nexport const a = getRepositories;", 'no-restricted-imports'],
    ['env の別名', "import { env as e } from '@/lib/env';\nexport const a = e.appOrigin;", 'no-restricted-syntax'],
    ['秘密の getter', `${head}export const a = env.adminSessionSecret;`, 'no-restricted-syntax'],
    ['名前を組み立てた読み取り', `${head}export const a = env['appOrigin'];`, 'no-restricted-syntax'],
    ['分割代入', `${head}export const { adminOAuthClientSecret } = env;`, 'no-restricted-syntax'],
    ['env の受け渡し', `${head}export const a = env;`, 'no-restricted-syntax'],
    ['env の再輸出', "export { env } from '@/lib/env';", 'no-restricted-syntax'],
  ];

  it.each(cases)(
    '%s',
    async (_name, code, rule) => {
      expect(await ruleIds(code, ORIGIN_FILE)).toContain(rule);
    },
    LINT_TIMEOUT_MS,
  );
});

describe('QR の読み口（landingQr.ts）で落ちる書き方', () => {
  // このファイルだけは qrcode の create を読み込めるが、ほかの名前・読み込み方と、ほかの紹介ページの制限は今までどおり落とす
  const cases: [string, string, string][] = [
    ['qrcode の既定の読み込み', "import QRCode from 'qrcode';\nexport const a = QRCode;", 'no-restricted-imports'],
    ['qrcode の名前空間での読み込み', "import * as all from 'qrcode';\nexport const a = all;", 'no-restricted-imports'],
    ['ファイルを書く関数', "import { toFile } from 'qrcode';\nexport const a = toFile;", 'no-restricted-imports'],
    ['create と並べたほかの名前', "import { create, toString } from 'qrcode';\nexport const a = [create, toString];", 'no-restricted-imports'],
    ['qrcode の再輸出', "export * from 'qrcode';", 'no-restricted-imports'],
    ['qrcode の下の階層', "import QR from 'qrcode/lib/core/qrcode';\nexport const a = QR;", 'no-restricted-imports'],
    ['ほかの外部の部品', "import { create } from 'minisearch';\nexport const a = create;", 'no-restricted-imports'],
    ['env を直接', "import { env } from '@/lib/env';\nexport const a = env;", 'no-restricted-imports'],
    ['動的 import', "export const a = () => import('qrcode');", 'no-restricted-syntax'],
    ['fetch', "export const a = () => fetch('/api/x');", 'no-restricted-globals'],
  ];

  it.each(cases)(
    '%s',
    async (_name, code, rule) => {
      expect(await ruleIds(code, QR_FILE)).toContain(rule);
    },
    LINT_TIMEOUT_MS,
  );

  // create だけを名前を指定して読み込む書き方は通る（許すべきものまで落とさない）
  it(
    'qrcode の create だけの読み込みは通る',
    async () => {
      expect(await ruleIds("import { create } from 'qrcode';\nexport const a = create;", QR_FILE)).toEqual([]);
    },
    LINT_TIMEOUT_MS,
  );

  // 読み口の外の紹介ページのファイルでは、create だけでも今までどおり落とす
  it(
    'ほかの紹介ページのファイルでは create だけでも落ちる',
    async () => {
      const code = "import { create } from 'qrcode';\nexport const a = create;";
      expect(await ruleIds(code, LANDING_FILE)).toContain('no-restricted-imports');
      expect(await ruleIds(code, LANDING_PAGE)).toContain('no-restricted-imports');
      expect(await ruleIds(code, ORIGIN_FILE)).toContain('no-restricted-imports');
    },
    LINT_TIMEOUT_MS,
  );
});

describe('要求ヘッダーの読み口（landingRequest.ts）で落ちる書き方', () => {
  // このファイルだけは next/headers の headers を読み込めるが、読めるのは middleware が渡す 2 つのヘッダーだけ
  const head = "import { headers } from 'next/headers';\n";
  const cases: [string, string, string][] = [
    ['Cookie を読む関数', "import { cookies } from 'next/headers';\nexport const a = cookies;", 'no-restricted-imports'],
    ['headers と並べたほかの名前', "import { headers, cookies } from 'next/headers';\nexport const a = [headers, cookies];", 'no-restricted-imports'],
    ['next/headers の名前空間での読み込み', "import * as all from 'next/headers';\nexport const a = all;", 'no-restricted-imports'],
    ['next/headers の再輸出（すべて）', "export * from 'next/headers';", 'no-restricted-imports'],
    ['headers の再輸出', "export { headers } from 'next/headers';", 'no-restricted-syntax'],
    ['headers の別名', "import { headers as h } from 'next/headers';\nexport const a = async () => (await h()).get('x-nonce');", 'no-restricted-syntax'],
    ['headers の受け渡し', `${head}export const a = headers;`, 'no-restricted-syntax'],
    ['ヘッダー全体の受け渡し', `${head}export const a = async () => await headers();`, 'no-restricted-syntax'],
    ['Cookie のヘッダー', `${head}export const a = async () => (await headers()).get('cookie');`, 'no-restricted-syntax'],
    ['Host のヘッダー', `${head}export const a = async () => (await headers()).get('host');`, 'no-restricted-syntax'],
    ['変数で渡した名前', `${head}export const a = async (name: string) => (await headers()).get(name);`, 'no-restricted-syntax'],
    ['get のほかの読み方', `${head}export const a = async () => [...(await headers()).entries()];`, 'no-restricted-syntax'],
    // ほかの読み口に許したものと、ほかの紹介ページの制限は今までどおり落とす
    ['next/server', "import { NextRequest } from 'next/server';\nexport const a = NextRequest;", 'no-restricted-imports'],
    ['next/script', "import Script from 'next/script';\nexport const a = Script;", 'no-restricted-imports'],
    ['env を直接', "import { env } from '@/lib/env';\nexport const a = env;", 'no-restricted-imports'],
    ['fetch', "export const a = () => fetch('/api/x');", 'no-restricted-globals'],
  ];

  it.each(cases)(
    '%s',
    async (_name, code, rule) => {
      expect(await ruleIds(code, REQUEST_FILE)).toContain(rule);
    },
    LINT_TIMEOUT_MS,
  );
});

describe('アクセス解析のタグ（LandingAnalytics.tsx）で落ちる書き方', () => {
  // このファイルだけは next/script を読み込めるが、<Script> として描くほかの使い方と、ほかの紹介ページの制限は今までどおり落とす
  const cases: [string, string, string][] = [
    ['直接 script を足す関数', "import { handleClientScriptLoad } from 'next/script';\nexport const a = handleClientScriptLoad;", 'no-restricted-imports'],
    ['next/script の名前空間での読み込み', "import * as all from 'next/script';\nexport const a = all;", 'no-restricted-imports'],
    ['Script の受け渡し', "import Script from 'next/script';\nexport const a = Script;", 'no-restricted-syntax'],
    ['Script の別名', "import Other from 'next/script';\nexport const a = Other;", 'no-restricted-syntax'],
    ['next/script の再輸出', "export { default as Other } from 'next/script';", 'no-restricted-syntax'],
    ['next/headers', "import { headers } from 'next/headers';\nexport const a = headers;", 'no-restricted-imports'],
    ['env を直接', "import { env } from '@/lib/env';\nexport const a = env;", 'no-restricted-imports'],
    ['window', 'export const a = () => window.name;', 'no-restricted-globals'],
  ];

  it.each(cases)(
    '%s',
    async (_name, code, rule) => {
      expect(await ruleIds(code, ANALYTICS_FILE)).toContain(rule);
    },
    LINT_TIMEOUT_MS,
  );
});

describe('アクセス解析のために許した読み込みが、ほかの紹介ページのファイルへ広がらない', () => {
  // 読み口のファイルでなら通る書き方でも、ほかのファイルでは落とす
  const headersCode = "import { headers } from 'next/headers';\nexport const a = async () => (await headers()).get('x-nonce');";
  const scriptCode = 'import Script from \'next/script\';\nexport const a = <Script src="/x.js" />;';

  it(
    'それぞれの読み口のファイルでは通る',
    async () => {
      expect(await ruleIds(headersCode, REQUEST_FILE)).toEqual([]);
      expect(await ruleIds(scriptCode, ANALYTICS_FILE)).toEqual([]);
    },
    LINT_TIMEOUT_MS,
  );

  it.each([
    ['page.tsx', LANDING_PAGE],
    ['公開元 URL の読み口', ORIGIN_FILE],
    ['QR の読み口', QR_FILE],
    ['ほかの紹介ページのファイル', LANDING_FILE],
  ])(
    '%s では、どちらも落ちる',
    async (_name, filePath) => {
      expect(await ruleIds(headersCode, filePath)).toContain('no-restricted-imports');
      expect(await ruleIds("import Script from 'next/script';\nexport const a = Script;", filePath)).toContain('no-restricted-imports');
    },
    LINT_TIMEOUT_MS,
  );
});

describe('今の紹介ページのファイルは通る', () => {
  // 許すべきもの（今のコード）まで落とすと、制限を外したくなるので、指摘が 0 件であることを確かめる
  it(
    '紹介ページのファイルに lint の指摘が無い',
    async () => {
      const results = await eslint.lintFiles([
        'src/app/page.tsx',
        'src/app/landingMetadata.ts',
        'src/components/landing/*.ts',
        'src/components/landing/*.tsx',
      ]);
      const files = results.filter((r) => !r.filePath.endsWith('.test.ts'));
      expect(files.length).toBeGreaterThan(5);
      expect(files.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.ruleId}`))).toEqual([]);
    },
    LINT_TIMEOUT_MS,
  );
});
