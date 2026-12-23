import { builtinModules } from "node:module";
import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import vitest from "@vitest/eslint-plugin";

const __dirname = dirname(fileURLToPath(import.meta.url));

// create-next-app 15.5 と同じ方式で Next.js の共有設定(eslintrc 形式)を読み込む。
// next/typescript は typescript-eslint を二重登録してしまうため読み込まない。
const compat = new FlatCompat({
  baseDirectory: __dirname,
  recommendedConfig: js.configs.recommended,
});

const tsFiles = ["**/*.ts", "**/*.tsx"];
const nonTypedFiles = ["**/*.js", "**/*.mjs", "**/*.cjs", "**/*.mts"];
const testFiles = ["src/**/*.test.ts", "scripts/**/*.test.ts"];

// 境界(Repository / BlobStore / LlmProvider / KnowledgeSearch)を機械的に守るための import 制限。
// 許可ファイル以外から GCP / Gemini の SDK を直接 import させない。サブパス、動的 import(import('...') と
// テンプレートリテラルの import(`...`))、require('...')(.js / .cjs / .mjs 向け。TS でも検出する)も同じ扱い。
// 変数を渡す import(name) / require(name) は静的に判定できないので対象外。
// 系統ごとに「制限の表」に 1 行ずつ書き、restrictionsExcept() で no-restricted-imports と no-restricted-syntax を生成する。
//   - firestore: firebase-admin と @google-cloud/firestore(firebase-admin の推移的依存)。src/lib/admin/** と Firestore アダプタだけ。
//   - gcs: @google-cloud/storage。GCS アダプタだけ。
//   - genai: @google/genai。Gemini アダプタだけ。
//   - openai: openai。OpenAI アダプタだけ。
//   - anthropic: @anthropic-ai/sdk。Anthropic アダプタだけ。
//   - discoveryengine: @google-cloud/discoveryengine。どのファイルにも許さない(import が無く、依存は削除済みで再導入しないため)。
//   - googleAuth: google-auth-library。Vertex アダプタと Cloud Logging のログ照会アダプタだけ。
//   - logging: @google-cloud/logging。どのファイルにも許さない(import が無く、依存は削除済みで再導入しないため)。
//   - productionImpls / testDoubles: SDK ではなく自作モジュールの制限。画面と API(src/app/**, src/components/**, src/middleware.ts。
//     試験ファイルを除く)だけに掛け、他のファイルには掛けない(index が実装を選ぶために import する必要があるため)。
//     画面と API は各入口(@/lib/data など)の index 経由でだけ実装を得る。

// 動的 import と require(静的 import 用の no-restricted-imports では検出できない)。
// pattern はパッケージ名の先頭に当てる正規表現(esquery の /.../ 形式)。テンプレートリテラルは先頭の固定部分(quasis[0])で照合する。
const syntaxSelectors = (pattern, message) =>
  [
    `ImportExpression[source.value=${pattern}]`,
    `ImportExpression[source.type='TemplateLiteral'][source.quasis.0.value.cooked=${pattern}]`,
    `CallExpression[callee.type='Identifier'][callee.name='require'][arguments.0.value=${pattern}]`,
    `CallExpression[callee.type='Identifier'][callee.name='require'][arguments.0.type='TemplateLiteral'][arguments.0.quasis.0.value.cooked=${pattern}]`,
  ].map((selector) => ({ selector, message }));

const firestoreHint =
  "src/lib/admin/** と src/lib/data/firestoreRepositories.ts だけが import できます。@/lib/data の getRepositories() を使ってください。";
const gcsHint =
  "src/lib/blob/gcsBlobStore.ts だけが import できます。@/lib/blob の getBlobStore() を使ってください。";
const genaiHint =
  "src/lib/llm/geminiLlmProvider.ts と src/lib/embedding/geminiEmbeddingClient.ts だけが import できます。LLM は @/lib/llm の getLlmProvider()、埋め込みは @/lib/embedding の getEmbeddingClient() を使ってください。";
const openaiHint =
  "src/lib/llm/openAiLlmProvider.ts だけが import できます。@/lib/llm の getLlmProvider() を使ってください。";
const anthropicHint =
  "src/lib/llm/anthropicLlmProvider.ts だけが import できます。@/lib/llm の getLlmProvider() を使ってください。";
const discoveryEngineHint =
  "どのファイルからも import できません(依存は削除済み。再導入しない)。@/lib/search の getKnowledgeSearch() を使ってください。";
const googleAuthHint =
  "src/lib/search/vertexKnowledgeSearch.ts と src/lib/ops/cloudLoggingChatLogQuery.ts だけが import できます。検索は @/lib/search、ログ照会は @/lib/ops を使ってください。";
const loggingHint =
  "どのファイルからも import できません(依存は削除済み。再導入しない。ログの書き込みは stdout の JSON)。ログ照会は @/lib/ops の getChatLogQuery() を使ってください。";

// 画面と API から直接 import させない自作モジュール。src/lib/ からの相対パス(拡張子なし)で書く。
// 相対パス(../../lib/data/memory など)や拡張子付きでも検出するため、照合は「.../lib/<パス>」の形で行う。
//   - 本番用の実装: 入口(index)の裏にあるアダプタと、そのアダプタ専用の補助モジュール。
//     ops/none は本番でも使うが、画面と API が使う場所は無く、入口(@/lib/ops の getChatLogQuery())経由で得るべきなので含める。
//     blob/http(HTTP 変換の補助)と各 types、アダプタを跨いで使う純粋な補助(search/rrf, llm/effort など)は対象外。
//   - テスト用の実装: メモリ実装、fake、テスト用の補助。
const productionImplModules = [
  "admin",
  "data/firestoreRepositories",
  "blob/gcsBlobStore",
  "search/hybridKnowledgeSearch",
  "search/vertexKnowledgeSearch",
  "search/vertexFilter",
  "llm/geminiLlmProvider",
  "llm/openAiLlmProvider",
  "llm/openAiResponses",
  "llm/anthropicLlmProvider",
  "llm/anthropicMessages",
  "llm/prefixCache",
  "llm/strictJsonSchema",
  "embedding/geminiEmbeddingClient",
  "ops/cloudLoggingChatLogQuery",
  "ops/cloudLoggingParse",
  "ops/none",
];
const testDoubleModules = [
  "data/memory",
  "blob/memory",
  "search/memory",
  "search/testing",
  "llm/fake",
  "embedding/fake",
  "ops/fake",
  "auth/testing",
];

// no-restricted-imports 用(gitignore 形式)。ファイル(拡張子付きも)とディレクトリ配下の両方に当てる。
const moduleGlobs = (modules) =>
  modules.flatMap((m) => [`**/lib/${m}`, `**/lib/${m}.*`, `**/lib/${m}/**`]);
// 動的 import / require 用。"lib/<パス>" の直前が先頭か "/"、直後が拡張子・"/"・末尾のいずれか。
// (esquery の正規表現はパターン中の "/" を終端と解釈するので、"/" は \x2f で書く)
const moduleRegex = (modules) =>
  `/(^|\\x2f)lib\\x2f(${modules.map((m) => m.replaceAll("/", "\\x2f")).join("|")})(\\.[cm]?[jt]sx?)?(\\x2f|$)/`;

// lib/ の外にある試験用の補助(フックの試験で共有する偽物)。同じフォルダからの "./testing" と、"…/hooks/testing" の
// どちらの書き方(別名・相対)も拾う。
const uiTestHelperPattern = "(^\\./|(^|/)hooks/)testing(\\.[cm]?[jt]sx?)?$";

const productionImplsHint =
  "本番用の実装は直接 import できません。各入口の index(@/lib/data の getRepositories()、@/lib/blob の getBlobStore()、@/lib/search の getKnowledgeSearch()、@/lib/llm の getLlmProvider()、@/lib/embedding の getEmbeddingClient()、@/lib/ops の getChatLogQuery())経由で得てください(動的 import と require も同じ)。";
const testDoublesHint =
  "テスト用の実装(メモリ実装・fake・testing)は画面と API から import できません。試験ファイル(*.test.ts / *.test.tsx)から使うか、各入口の index 経由で得てください(動的 import と require も同じ)。";

// 制限の表。paths / patterns は no-restricted-imports に、dynamic(動的 import と require)は no-restricted-syntax に入る。
const restrictionGroups = {
  firestore: {
    paths: [
      { name: "firebase-admin", message: `firebase-admin は ${firestoreHint}` },
      { name: "@google-cloud/firestore", message: `@google-cloud/firestore は ${firestoreHint}` },
    ],
    patterns: [
      { group: ["firebase-admin/*"], message: `firebase-admin/* は ${firestoreHint}` },
      { group: ["@google-cloud/firestore/*"], message: `@google-cloud/firestore/* は ${firestoreHint}` },
    ],
    dynamic: syntaxSelectors(
      "/^(firebase-admin|@google-cloud\\/firestore)/",
      "firebase-admin と @google-cloud/firestore は src/lib/admin/** と src/lib/data/firestoreRepositories.ts だけが import できます(動的 import と require も同じ)。@/lib/data の getRepositories() を使ってください。",
    ),
  },
  gcs: {
    paths: [{ name: "@google-cloud/storage", message: `@google-cloud/storage は ${gcsHint}` }],
    patterns: [{ group: ["@google-cloud/storage/*"], message: `@google-cloud/storage/* は ${gcsHint}` }],
    dynamic: syntaxSelectors(
      "/^@google-cloud\\/storage/",
      "@google-cloud/storage は src/lib/blob/gcsBlobStore.ts だけが import できます(動的 import と require も同じ)。@/lib/blob の getBlobStore() を使ってください。",
    ),
  },
  genai: {
    paths: [{ name: "@google/genai", message: `@google/genai は ${genaiHint}` }],
    patterns: [{ group: ["@google/genai/*"], message: `@google/genai/* は ${genaiHint}` }],
    dynamic: syntaxSelectors(
      "/^@google\\/genai/",
      `@google/genai は動的 import と require も同じく ${genaiHint}`,
    ),
  },
  openai: {
    paths: [{ name: "openai", message: `openai は ${openaiHint}` }],
    patterns: [{ group: ["openai/*"], message: `openai/* は ${openaiHint}` }],
    dynamic: syntaxSelectors(
      "/^openai($|\\/)/",
      `openai は動的 import と require も同じく ${openaiHint}`,
    ),
  },
  anthropic: {
    paths: [{ name: "@anthropic-ai/sdk", message: `@anthropic-ai/sdk は ${anthropicHint}` }],
    patterns: [{ group: ["@anthropic-ai/sdk/*"], message: `@anthropic-ai/sdk/* は ${anthropicHint}` }],
    dynamic: syntaxSelectors(
      "/^@anthropic-ai\\/sdk($|\\/)/",
      `@anthropic-ai/sdk は動的 import と require も同じく ${anthropicHint}`,
    ),
  },
  discoveryengine: {
    paths: [
      {
        name: "@google-cloud/discoveryengine",
        message: `@google-cloud/discoveryengine は ${discoveryEngineHint}`,
      },
    ],
    patterns: [
      {
        group: ["@google-cloud/discoveryengine/*"],
        message: `@google-cloud/discoveryengine/* は ${discoveryEngineHint}`,
      },
    ],
    dynamic: syntaxSelectors(
      "/^@google-cloud\\/discoveryengine/",
      `@google-cloud/discoveryengine は動的 import と require も同じく ${discoveryEngineHint}`,
    ),
  },
  logging: {
    paths: [{ name: "@google-cloud/logging", message: `@google-cloud/logging は ${loggingHint}` }],
    patterns: [{ group: ["@google-cloud/logging/*"], message: `@google-cloud/logging/* は ${loggingHint}` }],
    dynamic: syntaxSelectors(
      "/^@google-cloud\\/logging/",
      `@google-cloud/logging は動的 import と require も同じく ${loggingHint}`,
    ),
  },
  googleAuth: {
    paths: [{ name: "google-auth-library", message: `google-auth-library は ${googleAuthHint}` }],
    patterns: [
      { group: ["google-auth-library/*"], message: `google-auth-library/* は ${googleAuthHint}` },
    ],
    dynamic: syntaxSelectors(
      "/^google-auth-library/",
      `google-auth-library は動的 import と require も同じく ${googleAuthHint}`,
    ),
  },
  productionImpls: {
    uiOnly: true,
    paths: [],
    patterns: [{ group: moduleGlobs(productionImplModules), message: productionImplsHint }],
    dynamic: syntaxSelectors(moduleRegex(productionImplModules), productionImplsHint),
  },
  testDoubles: {
    uiOnly: true,
    paths: [],
    patterns: [
      { group: moduleGlobs(testDoubleModules), message: testDoublesHint },
      { regex: uiTestHelperPattern, message: testDoublesHint },
    ],
    dynamic: [
      ...syntaxSelectors(moduleRegex(testDoubleModules), testDoublesHint),
      ...syntaxSelectors(`/${uiTestHelperPattern.replaceAll("/", "\\x2f")}/`, testDoublesHint),
    ],
  },
};

// 許可された系統を除いた制限を、両ルールの設定として返す。
// (flat config では同じルールの設定は後勝ちで丸ごと置き換わるため、許可ファイル向けの override でも
//  「許可しない系統」をすべて並べ直す必要がある。それをこの関数で一箇所にまとめる)
// uiOnly の系統(自作モジュールの制限)は includeUiOnly を指定したときだけ含める。
function buildRestrictions(allowedGroups, includeUiOnly) {
  for (const name of allowedGroups) {
    if (!(name in restrictionGroups)) throw new Error(`unknown restriction group: ${name}`);
  }
  const groups = Object.entries(restrictionGroups)
    .filter(([name, group]) => !allowedGroups.includes(name) && (includeUiOnly || !group.uiOnly))
    .map(([, group]) => group);
  return {
    "no-restricted-imports": [
      "error",
      {
        paths: groups.flatMap((g) => g.paths),
        patterns: groups.flatMap((g) => g.patterns),
      },
    ],
    "no-restricted-syntax": ["error", ...groups.flatMap((g) => g.dynamic)],
  };
}

// 全ファイル向け: SDK の制限だけ(許可ファイルは該当系統を除く)。
const restrictionsExcept = (...allowedGroups) => buildRestrictions(allowedGroups, false);
// 画面と API 向け: SDK の制限に自作モジュールの制限を足したもの。
const uiRestrictions = () => buildRestrictions([], true);

// 画面と API(試験ファイルを除く)。SDK の許可ファイルは src/lib 配下だけなので、ここと重ならない。
// 拡張子は、この設定ファイルの上の方で実際に lint の対象にしているもの(tsFiles と nonTypedFiles)に揃える。
// .jsx と .cts は、どの設定ブロックの files にも入っておらず ESLint が「対応する設定が無い」として読み飛ばすため、
// ここに足しても検査できない(足すと解析設定の無いまま lint されて壊れるので、足さない)。
const uiExtensions = ["ts", "tsx", "js", "mjs", "cjs", "mts"];
const uiFiles = [
  ...["src/app", "src/components"].flatMap((dir) => uiExtensions.map((ext) => `${dir}/**/*.${ext}`)),
  ...uiExtensions.map((ext) => `src/middleware.${ext}`),
];
const uiIgnoredFiles = uiExtensions.map((ext) => `**/*.test.${ext}`);

// 紹介ページ(/)。ログインなしで開けるので、データベース・AI・秘密の値・要求の中身・外への通信に触れないことを機械的に守る。
// 画面向けの制限(uiRestrictions)にも当たるファイルなので、同じルールは後勝ちで丸ごと置き換わることに注意し、
// landingRestrictions() は uiRestrictions() の中身に紹介ページ用の制限を足した形で返す。
//   - 読み込みは許可の一覧に合うものだけ(一覧に無いものはすべて落とす。禁止の一覧だと新しい読み口が抜けるため)。
//     許すもの: 同じフォルダのファイル(./x)、番号のピン・現在地のピン・ロゴの部品、@/components/landing/*、
//     @/styles/ の CSS、next と react の本体(型と JSX のため。next/headers・next/server などの下の階層は、下の 2 つの例外のほかは許さない)。
//     画面の部品を許すと、@/lib/* を書かなくても通信する部品(来館者画面の本体や検索欄)が入り込むため、部品は名指しで許す。
//   - 「..」を含む読み込みは、別名(@/...)でも相対でも落とす(許したパスの後ろに ../ を付けて外へ出られないように)。
//   - @/lib/* は読み込めない。公開元 URL(APP_ORIGIN)だけは要るので、読み口を landingOrigin.ts の 1 ファイルに閉じ、
//     そのファイルだけが @/lib/env の env と @/lib/auth/config の isValidAppOrigin を名前を指定して読み込める。
//     env は秘密の値(OAuth のクライアントシークレット・セッションの鍵など)の getter も持つので、
//     そのファイルでも env.appOrigin 以外の使い方(ほかの getter・分割代入・別名・受け渡し)を落とす。
//   - 外部の部品は読み込めない。QR コードを作る qrcode だけは要るので、landingQr.ts の 1 ファイルに閉じ、
//     そのファイルだけが qrcode の create を名前を指定して読み込める(qrcode の入口はファイルを書く toFile なども持つため、ほかの名前は落とす)。
//   - 要求ヘッダーは読めない。middleware が渡す 2 つのヘッダー(アクセス解析を使うかと nonce)だけは要るので、
//     読み口を landingRequest.ts の 1 ファイルに閉じ、そのファイルだけが next/headers の headers を名前を指定して読み込める。
//     要求ヘッダーには Cookie や Host も入っているので、そのファイルでも (await headers()).get('決めた名前') 以外の使い方を落とす。
//   - 外の script は読み込めない。アクセス解析のタグだけは要るので、next/script は LandingAnalytics.tsx の 1 ファイルに閉じ、
//     そのファイルでも <Script> として描くほかの使い方(別名・再輸出・受け渡し)を落とす。
//   - Node の組み込みの部品(node:http・node:net・node:child_process・node:fs など。node: を付けない書き方も)は読み込めない。
//   - 動的 import と require、'use server'(外から呼べる口ができる)は使わない。
//   - 通信・実行の口になるグローバル(fetch・WebSocket・process・document(Cookie を読める)・globalThis・eval など)は参照できない。
//     globalThis・window・self を丸ごと禁じるので、globalThis["fetch"] のような迂回もできない。
const landingFiles = [
  "src/app/page.tsx",
  "src/app/landingMetadata.ts",
  ...uiExtensions.map((ext) => `src/components/landing/**/*.${ext}`),
];
// 公開元 URL の読み口。紹介ページのファイルのうち、ここだけが @/lib の 2 つの名前を読み込める
const landingOriginFile = "src/components/landing/landingOrigin.ts";
// QR コードの形を作るファイル。紹介ページのファイルのうち、ここだけが qrcode の create を読み込める
const landingQrFile = "src/components/landing/landingQr.ts";
// 要求ヘッダーの読み口。紹介ページのファイルのうち、ここだけが next/headers の headers を読み込める
const landingRequestFile = "src/components/landing/landingRequest.ts";
// アクセス解析のタグ。紹介ページのファイルのうち、ここだけが next/script を読み込める
const landingAnalyticsFile = "src/components/landing/LandingAnalytics.tsx";
const landingHint =
  "紹介ページ(src/app/page.tsx・landingMetadata.ts・src/components/landing/**)は、データベース・AI・秘密の値・通信に触れないよう、読み込めるものを絞っています。";
// 読み込みを許す形。正規表現の否定先読みに入れ、どれにも合わないものを落とす
const landingAllowedImports = [
  "\\./[^/]+",
  "@/components/(visitor/NumberedPin|visitor/CurrentLocationPin|brand/Logo|landing/[^/]+)",
  "@/styles/[^]+\\.css",
  "next",
  "react",
];
// Node の組み込みの部品の名前(node: を付けても付けなくても落とす)
const nodeBuiltinNames = builtinModules
  .filter((name) => !name.startsWith("_"))
  .map((name) => name.replace(/^node:/, "").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
const landingImportPatterns = (allowedImports) => [
  {
    regex: `^(?!(${allowedImports.join("|")})$)`,
    message: `${landingHint} 読み込めるのは、同じフォルダのファイル・番号のピン・現在地のピン・ロゴ・@/components/landing/*・@/styles/ の CSS・next・react だけです(公開元 URL は ./landingOrigin から得てください)。`,
  },
  {
    regex: "(^|/)\\.\\.(/|$)",
    message: `${landingHint} 「..」を含む読み込みはできません。`,
  },
  {
    regex: `^node:|^(${[...new Set(nodeBuiltinNames)].join("|")})(/|$)`,
    message: `${landingHint} Node の組み込みの部品(通信・ファイル・プロセスなど)は読み込めません。`,
  },
  // 許可の一覧に名指しで足したもの(読み口のファイルだけ)は除く
  {
    regex: `^(?!(${allowedImports.join("|")})$)next/`,
    message: `${landingHint} next の下の階層(next/headers・next/server など。要求の Host や Cookie を読める)は読み込めません。`,
  },
];
const landingRestrictedGlobals = [
  "fetch",
  "XMLHttpRequest",
  "EventSource",
  "WebSocket",
  "WebTransport",
  "RTCPeerConnection",
  "Worker",
  "SharedWorker",
  "navigator",
  "document",
  "process",
  "globalThis",
  "window",
  "self",
  "eval",
  "Function",
].map((name) => ({ name, message: `${landingHint} ${name} は使えません。` }));
const landingSyntax = [
  { selector: "ImportExpression", message: `${landingHint} 動的 import は使えません。` },
  {
    selector: "CallExpression[callee.type='Identifier'][callee.name='require']",
    message: `${landingHint} require は使えません。`,
  },
  {
    selector: "ExpressionStatement[directive='use server']",
    message: `${landingHint} 'use server' は使えません(外から呼べる口ができるため)。`,
  },
];
// 公開元 URL の読み口のファイルだけに足す制限: env は env.appOrigin の形でだけ使う
const landingOriginSyntax = [
  {
    selector:
      "Identifier[name='env']:not(MemberExpression[computed=false][property.name='appOrigin'] > Identifier.object, ImportSpecifier > Identifier)",
    message: `${landingHint} env は env.appOrigin の形でだけ使えます(ほかの getter には秘密の値があるため)。`,
  },
  {
    selector: "ImportSpecifier[local.name!=/^(env|isValidAppOrigin)$/]",
    message: `${landingHint} env と isValidAppOrigin は別名を付けずに読み込んでください。`,
  },
];
// 要求ヘッダーの読み口のファイルだけに足す制限: headers は (await headers()).get('決めた名前') の形でだけ使う
const landingRequestSyntax = [
  {
    selector:
      "Identifier[name='headers']:not(CallExpression[arguments.length=1] > MemberExpression.callee[computed=false][property.name='get'] > AwaitExpression.object > CallExpression.argument[arguments.length=0] > Identifier.callee, ImportSpecifier > Identifier)",
    message: `${landingHint} headers は (await headers()).get('…') の形でだけ使えます(要求ヘッダーには Cookie や Host もあるため)。`,
  },
  {
    selector: "CallExpression[callee.property.name='get']:not([arguments.0.value=/^(x-nonce|x-landing-analytics)$/])",
    message: `${landingHint} 読める要求ヘッダーは、middleware が渡す x-nonce と x-landing-analytics だけです(名前は文字のまま書きます)。`,
  },
  {
    selector: "ImportSpecifier[local.name!='headers']",
    message: `${landingHint} headers は別名を付けずに読み込んでください。`,
  },
];
// アクセス解析のタグのファイルだけに足す制限: next/script は <Script> として描くだけにする
const landingScriptSyntax = [
  {
    selector: "Identifier[name='Script']:not(ImportDefaultSpecifier > Identifier)",
    message: `${landingHint} Script は <Script> として描くだけにしてください(ほかのファイルへ渡さないため)。`,
  },
  {
    selector: "ImportDeclaration[source.value='next/script'] > ImportDefaultSpecifier[local.name!='Script']",
    message: `${landingHint} next/script は Script という名前で読み込んでください。`,
  },
  {
    selector: "ExportNamedDeclaration[source.value='next/script']",
    message: `${landingHint} next/script は再輸出できません。`,
  },
];
function landingRestrictions({
  allowAppOrigin = false,
  allowQrCreate = false,
  allowRequestHeaders = false,
  allowScript = false,
} = {}) {
  const ui = uiRestrictions();
  const [, uiImports] = ui["no-restricted-imports"];
  const allowedImports = [
    ...landingAllowedImports,
    ...(allowAppOrigin ? ["@/lib/env", "@/lib/auth/config"] : []),
    ...(allowQrCreate ? ["qrcode"] : []),
    ...(allowRequestHeaders ? ["next/headers"] : []),
    ...(allowScript ? ["next/script"] : []),
  ];
  // 公開元 URL の読み口でも、@/lib の 2 つは名前を指定して読み込む(名前空間での読み込みや、ほかの名前は落とす)
  const originPaths = allowAppOrigin
    ? [
        { name: "@/lib/env", allowImportNames: ["env"], message: `${landingHint} @/lib/env から読み込めるのは env だけです。` },
        {
          name: "@/lib/auth/config",
          allowImportNames: ["isValidAppOrigin"],
          message: `${landingHint} @/lib/auth/config から読み込めるのは isValidAppOrigin だけです。`,
        },
      ]
    : [];
  // QR の読み口でも、qrcode は create だけを名前を指定して読み込む(既定の読み込み・名前空間・ほかの名前は落とす)
  const qrPaths = allowQrCreate
    ? [{ name: "qrcode", allowImportNames: ["create"], message: `${landingHint} qrcode から読み込めるのは create だけです。` }]
    : [];
  // 要求ヘッダーの読み口でも、next/headers は headers だけ(cookies や draftMode は落とす)
  const headersPaths = allowRequestHeaders
    ? [
        {
          name: "next/headers",
          allowImportNames: ["headers"],
          message: `${landingHint} next/headers から読み込めるのは headers だけです。`,
        },
      ]
    : [];
  // アクセス解析のタグでも、next/script は部品(既定の読み込み)だけ(直接 script を足す関数は落とす)
  const scriptPaths = allowScript
    ? [
        {
          name: "next/script",
          allowImportNames: ["default"],
          message: `${landingHint} next/script から読み込めるのは、既定の Script だけです。`,
        },
      ]
    : [];
  return {
    "no-restricted-imports": [
      "error",
      {
        paths: [...uiImports.paths, ...originPaths, ...qrPaths, ...headersPaths, ...scriptPaths],
        patterns: [...uiImports.patterns, ...landingImportPatterns(allowedImports)],
      },
    ],
    "no-restricted-syntax": [
      ...ui["no-restricted-syntax"],
      ...landingSyntax,
      ...(allowAppOrigin ? landingOriginSyntax : []),
      ...(allowRequestHeaders ? landingRequestSyntax : []),
      ...(allowScript ? landingScriptSyntax : []),
    ],
    "no-restricted-globals": ["error", ...landingRestrictedGlobals],
  };
}

// 許可ファイルの表。各行の files には、その系統を直接 import してよいファイル(アダプタのテストも含む)を書く。
// 同じファイルが 2 行に当たると後の行が勝つので、行どうしの files は重ねない(重なるなら 1 行にまとめ、allow に両方を書く)。
const boundaryAllowances = [
  {
    allow: ["firestore"],
    files: [
      "src/lib/admin/**",
      "src/lib/data/firestoreRepositories.ts",
      "src/lib/data/firestoreRepositories.test.ts",
      "src/lib/data/repositories.contract.test.ts",
    ],
  },
  {
    allow: ["gcs"],
    files: ["src/lib/blob/gcsBlobStore.ts", "src/lib/blob/gcsBlobStore.test.ts"],
  },
  {
    allow: ["genai"],
    files: [
      "src/lib/llm/geminiLlmProvider.ts",
      "src/lib/llm/geminiLlmProvider.test.ts",
      "src/lib/embedding/geminiEmbeddingClient.ts",
      "src/lib/embedding/geminiEmbeddingClient.test.ts",
    ],
  },
  {
    allow: ["openai"],
    files: ["src/lib/llm/openAiLlmProvider.ts", "src/lib/llm/openAiLlmProvider.test.ts"],
  },
  {
    allow: ["anthropic"],
    files: ["src/lib/llm/anthropicLlmProvider.ts", "src/lib/llm/anthropicLlmProvider.test.ts"],
  },
  {
    allow: ["googleAuth"],
    files: [
      "src/lib/search/vertexKnowledgeSearch.ts",
      "src/lib/search/vertexKnowledgeSearch.test.ts",
      "src/lib/ops/cloudLoggingChatLogQuery.ts",
      "src/lib/ops/cloudLoggingChatLogQuery.test.ts",
    ],
  },
];

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "out/**",
      "build/**",
      "node_modules/**",
      "next-env.d.ts",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
  },

  ...compat.extends("next/core-web-vitals"),

  // ESLint 標準の recommended(TS 向けは typescript-eslint の eslint-recommended が重複ルールを無効化する)
  js.configs.recommended,

  // TypeScript: recommended + 型情報を使うルール
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: tsFiles,
  })),
  {
    files: tsFiles,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: __dirname,
        // eslint-config-next 由来の Babel 向け globalReturn: true を typescript-eslint に流さない
        ecmaFeatures: { jsx: true, globalReturn: false },
      },
    },
  },

  // JS / MJS / MTS は型情報を使わない
  // (vitest.config.mts は tsconfig の include 外のため projectService の対象にしない)
  {
    files: nonTypedFiles,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: false,
        ecmaFeatures: { jsx: true, globalReturn: false },
      },
    },
  },
  {
    ...tseslint.configs.disableTypeChecked,
    files: nonTypedFiles,
  },

  // プロジェクト共通のルール方針
  {
    files: [...tsFiles, ...nonTypedFiles],
    rules: {
      // error
      "react-hooks/rules-of-hooks": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-debugger": "error",
      "no-console": "error",

      // warn
      "react-hooks/exhaustive-deps": "warn",
      "@next/next/no-img-element": "warn",
      "import/no-anonymous-default-export": "warn",
    },
  },
  // 構造化ロガーだけは、stdout への書き込みに失敗したときの逃げ道として console.error を使う
  {
    files: ["src/lib/logger.ts"],
    rules: {
      "no-console": ["error", { allow: ["error"] }],
    },
  },
  {
    files: tsFiles,
    rules: {
      // error (型情報を使うルール)
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": "error",

      // warn
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      "@typescript-eslint/consistent-type-imports": "warn",
    },
  },

  // 境界の強制: GCP / Gemini の SDK の直接 import を全ファイルで禁止し、許可ファイルだけ override で該当系統を外す。
  {
    files: [...tsFiles, ...nonTypedFiles],
    rules: restrictionsExcept(),
  },
  {
    files: uiFiles,
    ignores: uiIgnoredFiles,
    rules: uiRestrictions(),
  },
  // 紹介ページ: 画面向けの制限に、紹介ページ用の制限を足したもの(画面向けのブロックより後に置き、後勝ちで置き換える)
  {
    files: landingFiles,
    ignores: uiIgnoredFiles,
    rules: landingRestrictions(),
  },
  // 公開元 URL の読み口(紹介ページのファイルのうち、ここだけ @/lib の 2 つの名前を読み込める。上より後に置き、後勝ちで置き換える)
  {
    files: [landingOriginFile],
    rules: landingRestrictions({ allowAppOrigin: true }),
  },
  // QR の読み口(紹介ページのファイルのうち、ここだけ qrcode の create を読み込める。紹介ページのブロックより後に置き、後勝ちで置き換える)
  {
    files: [landingQrFile],
    rules: landingRestrictions({ allowQrCreate: true }),
  },
  // 要求ヘッダーの読み口(紹介ページのファイルのうち、ここだけ next/headers の headers を読み込める。紹介ページのブロックより後に置き、後勝ちで置き換える)
  {
    files: [landingRequestFile],
    rules: landingRestrictions({ allowRequestHeaders: true }),
  },
  // アクセス解析のタグ(紹介ページのファイルのうち、ここだけ next/script を読み込める。紹介ページのブロックより後に置き、後勝ちで置き換える)
  {
    files: [landingAnalyticsFile],
    rules: landingRestrictions({ allowScript: true }),
  },
  ...boundaryAllowances.map(({ allow, files }) => ({
    files,
    rules: restrictionsExcept(...allow),
  })),

  // テストファイル
  {
    ...vitest.configs.recommended,
    files: testFiles,
    rules: {
      ...vitest.configs.recommended.rules,
      "vitest/no-focused-tests": "error",
      "vitest/expect-expect": "error",
      "vitest/valid-expect": "error",
      "vitest/no-identical-title": "error",
      "vitest/no-disabled-tests": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
];

export default eslintConfig;
