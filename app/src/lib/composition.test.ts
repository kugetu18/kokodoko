/**
 * 6 つの入口（data / blob / search / llm / embedding / ops）を、本番と同じ形の設定一式で組み立てる横断の試験。
 *
 * 基準の行（本番の設定一式で 6 入口すべてが組み上がる）から 1 つだけ変えて、止まるべきところで止まり、
 * それ以外の入口は組み上がったままであることを表で確かめる。止まる行は「どの変数で止まったか」が分かる
 * 文言まで照合する（別の理由で止まっても通ってしまう試験にしないため）。
 *
 * この試験の設定で生成される SDK（firebase-admin、@google-cloud/storage、@google/genai、google-auth-library）は
 * vi.mock で差し替える。OpenAI と Anthropic の SDK は、どの行の設定でも LLM_PROVIDER が gemini か不正な値で
 * 生成されないので差し替えていない。
 * 外部への通信が起きないことは 2 つの経路で確かめる。global の fetch は spy にして呼ばれた回数を数える。
 * SDK が fetch を通らずに通信する場合（http / https を直接使う GCS や認証ライブラリなど）に備えて、
 * TCP の接続と名前解決もこのファイルの間だけ差し替え、試みられたら記録したうえで必ず失敗させる（外へは出さない）。
 */
import dns from 'node:dns';
import net from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// 差し替える SDK は static import せず vi.hoisted の spy と vi.mock だけで扱う（ESLint の境界制限のため）。
const sdk = vi.hoisted(() => ({
  initializeApp: vi.fn(),
  getApps: vi.fn(),
  getApp: vi.fn(),
  getFirestore: vi.fn(),
  storageCtor: vi.fn(),
  bucket: vi.fn(),
  file: vi.fn(),
  download: vi.fn(),
  genaiCtor: vi.fn(),
  authCtor: vi.fn(),
}));

// firebase-admin/app: 実際のアプリ初期化を避け、initializeApp の引数と呼ばれ方を spy で照合する。
vi.mock('firebase-admin/app', () => ({
  initializeApp: sdk.initializeApp,
  getApps: sdk.getApps,
  getApp: sdk.getApp,
}));
// firebase-admin/firestore: getFirestore だけ差し替え、ほかの export は本物のまま使う（接続を作らせないため）。
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFirestore: sdk.getFirestore,
}));
// @google-cloud/storage: Storage の生成と bucket → file → download の経路を spy にして、GCS へ接続せずに呼ばれ方を照合する。
vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    constructor(...args: unknown[]) {
      sdk.storageCtor(...args);
    }
    bucket(name: string) {
      return sdk.bucket(name);
    }
  },
}));
// @google/genai: GoogleGenAI の生成だけ spy に記録する。本物のクライアントは作らず、渡された接続設定を後で照合する。
vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  GoogleGenAI: class {
    models = {};
    constructor(options: unknown) {
      sdk.genaiCtor(options);
    }
  },
}));
// google-auth-library: GoogleAuth の生成を記録するだけにする。認証情報の探索を走らせず、作られた回数を照合する。
vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    constructor(options: unknown) {
      sdk.authCtor(options);
    }
  },
}));

// 本番と同じ形の設定一式（値はダミー）。必須の変数と、既定値の無い選択（EMBEDDING_PROVIDER）をすべて含み、
// 各行はここから 1 つだけ変える。
// プロジェクト ID とバケット名は、GCP の命名規則に反する形（英大文字と下線を含む）にする。万一差し替えが効かずに
// 本物の SDK が通信しても、実在しうる他人のプロジェクト・バケットには当たらない（実装側は空でないことしか検証しない）。
const BASELINE_ENV = {
  NODE_ENV: 'production',
  FIRESTORE_PROJECT_ID: 'INVALID_DUMMY_FIRESTORE',
  GCS_BUCKET: 'INVALID_DUMMY_BUCKET',
  KNOWLEDGE_SEARCH: 'hybrid',
  EMBEDDING_PROVIDER: 'gemini',
  EMBEDDING_MODEL: 'gemini-embedding-001',
  GEMINI_PROJECT_ID: 'INVALID_DUMMY_GEMINI',
  GEMINI_LOCATION: 'global',
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LOG_GCP_PROJECT_ID: 'INVALID_DUMMY_LOGGING',
  LOG_SERVICE_NAME: 'dummy-service',
} as const;

// 本番では未設定（既定値の firestore / gcs / gemini / cloud-logging が使われる）。
// 組み立ての途中で読まれる任意の変数も、実行環境の値を持ち込まないよう未設定にする。
const UNSET_ENV = [
  'DATA_STORE',
  'BLOB_STORE',
  'LLM_PROVIDER',
  'LOG_QUERY',
  'LLM_EFFORT',
  'EMBEDDING_DIMENSIONS',
] as const;

// 基準の設定一式への上書き。値が undefined の変数は「未設定」にする（vi.stubEnv の仕様）。
type EnvOverrides = Record<string, string | undefined>;

// 基準の設定一式を入れ、既定値を使う変数を未設定にしたうえで、overrides を最後に適用して 1 つだけ変える。
function stubProductionEnv(overrides: EnvOverrides = {}): void {
  for (const [name, value] of Object.entries(BASELINE_ENV)) vi.stubEnv(name, value);
  for (const name of UNSET_ENV) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries(overrides)) vi.stubEnv(name, value);
}

// 6 入口を同じモジュール登録簿から読み込む（キャッシュ・差し替えの状態を試験ごとに切り離す）。
async function loadEntries() {
  vi.resetModules();
  // 入口は動的 import で読む。resetModules の後に読み直さないと、前の試験で生成・キャッシュされた実装が残る。
  // 並行に読まず（Promise.all にせず）、1 つずつ順に読む。vitest は vi.mock の対象をファイルで最初のモジュール読み込みの
  // 時点でまとめて解決するが、その解決の最中に並行して始まった別の読み込みは解決の完了を待たない。並行に読むと、
  // 解決が遅い環境では先に SDK まで読み進んだ入口が本物の SDK を掴み、最初の試験だけ実際に通信してしまう。
  // 順に読めば、最初の 1 つの読み込みが差し替えの登録を終えてから、ほかの入口と SDK が読まれる。
  // （このファイルの node:net / node:dns の静的 import も読み込み時に解決を済ませるが、それに頼らずここで順序を保証する。）
  const data = await import('@/lib/data');
  const blob = await import('@/lib/blob');
  const search = await import('@/lib/search');
  const llm = await import('@/lib/llm');
  const embedding = await import('@/lib/embedding');
  const ops = await import('@/lib/ops');
  const { logger } = await import('@/lib/logger');
  // 検索の取り込みで本文が無いときの warn ログ（source_missing）と、検索実装の info ログを標準出力に流さない。
  vi.spyOn(logger, 'info').mockResolvedValue(undefined);
  vi.spyOn(logger, 'warn').mockResolvedValue(undefined);
  return { data, blob, search, llm, embedding, ops };
}

// loadEntries が返す 6 入口の型。assemble と probeSearchBlob の引数に使う。
type Entries = Awaited<ReturnType<typeof loadEntries>>;

// 外部への通信が起きないことの照合用。beforeEach で global の fetch に差し替え、assemble が呼ばれた回数を返す。
const fetchSpy = vi.fn();

// fetch を通らない通信の記録。差し替えた TCP の接続と名前解決が、試みられた接続先をここに積む（試験ごとに空にする）。
const networkAttempts: string[] = [];
// ファイルの終わりで元に戻すための、本物の接続と名前解決。
const originalConnect = net.Socket.prototype.connect;
const originalLookup = dns.lookup;

/**
 * net.Socket#connect の引数から接続先を取り出す。http / https / tls は正規化済みの配列（[options, callback]）で、
 * 直接の呼び出しは (options) か (port, host) で渡ってくる。path があればローカルのプロセス間通信なので外部ではない。
 */
function describeConnectTarget(args: unknown[]): { external: boolean; target: string } {
  const first: unknown = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  // オプションの形: path ならローカル、そうでなければ host と port を接続先にする。
  if (typeof first === 'object' && first !== null) {
    const options = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof options.path === 'string') return { external: false, target: options.path };
    return { external: true, target: `${String(options.host ?? 'localhost')}:${String(options.port)}` };
  }
  // (port, host) の形。
  const host = typeof args[1] === 'string' ? args[1] : 'localhost';
  return { external: true, target: `${host}:${String(first)}` };
}

// ファイル全体で TCP の接続と名前解決を差し替える。試験の終了後に残った非同期の通信も外へ出さないため、
// 試験ごと（restoreMocks で戻る vi.spyOn）ではなく、ファイルの最初と最後で付け外しする。
beforeAll(() => {
  // TCP の接続: 記録したうえで、接続を張らずに「拒否された」失敗として閉じる（SDK 側には通信の失敗として見える）。
  // ローカルのプロセス間通信（path 指定）は試験の実行基盤が使いうるので、そのまま通す。
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const { external, target } = describeConnectTarget(args);
    if (!external) return Reflect.apply(originalConnect, this, args) as net.Socket;
    networkAttempts.push(`connect ${target}`);
    const error = Object.assign(new Error(`試験中の外部への接続を遮断しました: ${target}`), { code: 'ECONNREFUSED' });
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof originalConnect;
  // 名前解決: 記録したうえで、問い合わせずに「見つからない」失敗を返す。
  dns.lookup = function guardedLookup(hostname: string, ...rest: unknown[]) {
    networkAttempts.push(`dns.lookup ${hostname}`);
    const callback = rest[rest.length - 1];
    const error = Object.assign(new Error(`試験中の名前解決を遮断しました: ${hostname}`), { code: 'ENOTFOUND' });
    if (typeof callback === 'function') process.nextTick(() => (callback as (e: Error) => void)(error));
  } as unknown as typeof dns.lookup;
});

// ファイルの終わりで本物の接続と名前解決に戻す（同じ実行プロセスで後に動くものに影響させない）。
afterAll(() => {
  net.Socket.prototype.connect = originalConnect;
  dns.lookup = originalLookup;
});

// 組み上がった（例外なし）ことを表す印。止まった入口には、代わりに例外の文言が入る。
const OK = 'ok';
// 検索の生成で止まったため、検索から blob の取得関数を呼ぶところまで進めなかった。
const NOT_REACHED = 'not reached';
// 検索の取り込みで読む本文のキー。GCS の download は 404 を返すので「本文がありません」で終わる。
const PROBE_KEY = 'knowledge/probe-area/probe-doc.txt';
// 取り込みが GCS（差し替え済み）まで届き、本文が無かったときの原因の文言。blob の生成が通ったことの印になる。
const SOURCE_MISSING = `本文がありません: ${PROBE_KEY}`;

// 例外の message を取り出す。Error 以外が投げられても、文字列にして照合できるようにする。
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 取得関数を 1 回呼び、組み上がれば OK、止まれば例外の文言を返す。例外で試験を落とさず、表で入口ごとの結果を並べるため。
function attempt(fn: () => unknown): string {
  // 取得関数が例外を投げたら、その文言を結果にする。
  try {
    fn();
    return OK;
  } catch (e) {
    return messageOf(e);
  }
}

/**
 * hybrid の検索は blob の取得関数を関数のまま受け取り、最初の取り込みで初めて呼ぶ。
 * 取り込みを 1 回実行して、そこで blob の生成が通ったか（GCS まで届いて本文が無い＝ OK）、
 * 止まったか（その理由の文言）を返す。取り込みの失敗は KnowledgeSearchError に包まれ、元の文言は cause に残る。
 */
async function probeSearchBlob(entries: Entries): Promise<string> {
  let search;
  // 検索の生成が止まったら blob まで進めなかったとして NOT_REACHED を返す（止まった理由は search の欄で照合する）。
  try {
    search = entries.search.getKnowledgeSearch();
  } catch {
    return NOT_REACHED;
  }
  // 本文の無い文書を 1 回取り込む。本文が無ければ必ず失敗するので、成功して返るのは想定外。
  try {
    await search.upsert({ docId: 'probe-doc', areaId: 'probe-area', source: { key: PROBE_KEY } });
    return 'unexpected: upsert resolved';
  } catch (e) {
    // KnowledgeSearchError 以外は想定外として文言ごと返す。包まれた元の例外（cause）の文言で、blob の生成が通ったかを判定する。
    if (!(e instanceof entries.search.KnowledgeSearchError)) return `unexpected: ${messageOf(e)}`;
    const cause = messageOf(e.cause);
    return cause === SOURCE_MISSING ? OK : cause;
  }
}

/** 6 入口の取得関数と、検索が遅延で呼ぶ blob の取得関数を呼び、それぞれ OK か止まった文言かを返す。 */
async function assemble(entries: Entries) {
  return {
    // 入口ごとに、組み上がれば OK、止まれば例外の文言。searchBlob は、検索が組み上がったときだけ blob の生成まで届く。
    data: attempt(() => entries.data.getRepositories()),
    blob: attempt(() => entries.blob.getBlobStore()),
    embedding: attempt(() => entries.embedding.getEmbeddingClient()),
    llm: attempt(() => entries.llm.getLlmProvider()),
    ops: attempt(() => entries.ops.getChatLogQuery()),
    search: attempt(() => entries.search.getKnowledgeSearch()),
    searchBlob: await probeSearchBlob(entries),
    // 組み立ての途中でも外部へは接続しない（生成される SDK は差し替え済み）。fetch の回数と、
    // fetch を通らない TCP の接続・名前解決の試みの両方で確かめる。
    fetchCalls: fetchSpy.mock.calls.length,
    networkAttempts: [...networkAttempts],
  };
}

// assemble の結果の型。
type Outcomes = Awaited<ReturnType<typeof assemble>>;
// 止まるはずの入口と、その文言に合う正規表現。fetchCalls と networkAttempts は常に「無し」を期待するので含めない。
type Stops = Partial<Record<Exclude<keyof Outcomes, 'fetchCalls' | 'networkAttempts'>, RegExp>>;

/** 期待値: stops に挙げた入口だけがその文言で止まり、ほかはすべて組み上がる。 */
function expectedOutcomes(stops: Stops): Record<keyof Outcomes, unknown> {
  // 止まる入口が無ければ、すべて OK で、fetch は 0 回、TCP の接続・名前解決の試みも無し。searchBlob は、検索が止まると blob まで進めないので NOT_REACHED。
  const expected: Record<keyof Outcomes, unknown> = {
    data: OK,
    blob: OK,
    embedding: OK,
    llm: OK,
    ops: OK,
    search: OK,
    searchBlob: stops.search ? NOT_REACHED : OK,
    fetchCalls: 0,
    networkAttempts: [],
  };
  // 止まる入口は OK ではなく、その文言に合う文字列を期待する。
  for (const [key, pattern] of Object.entries(stops) as Array<[keyof Outcomes, RegExp]>) {
    expected[key] = expect.stringMatching(pattern);
  }
  return expected;
}

// 試験ごとに spy の履歴と戻り値を初期状態に戻す。前の試験の呼び出し回数を持ち越さないため。
beforeEach(() => {
  // firebase-admin: 初期化済みのアプリが無い状態（getApps が空）にし、初期化と Firestore の取得が毎回起きるようにする。
  sdk.initializeApp.mockReset().mockReturnValue({ name: 'app', options: {} });
  sdk.getApps.mockReset().mockReturnValue([]);
  sdk.getApp.mockReset().mockReturnValue({ name: 'app', options: {} });
  sdk.getFirestore.mockReset().mockReturnValue({ collection: vi.fn() });
  // GCS: bucket → file → download の経路を作り、download は 404 で失敗させる。取り込みが「本文がありません」で終わるようにするため。
  sdk.storageCtor.mockReset();
  sdk.download.mockReset().mockRejectedValue(Object.assign(new Error('No such object'), { code: 404 }));
  sdk.file.mockReset().mockReturnValue({ download: sdk.download });
  sdk.bucket.mockReset().mockReturnValue({ file: sdk.file });
  // Gemini と認証の生成記録を空にし、fetch は新しい spy に差し替える（外部通信の回数を試験ごとに数え直す）。
  sdk.genaiCtor.mockReset();
  sdk.authCtor.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  // TCP の接続と名前解決の試みの記録も、試験ごとに数え直す。
  networkAttempts.length = 0;
});

// stubEnv と stubGlobal で変えた環境変数と fetch を元に戻し、次の試験へ持ち越さない。
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  // 外への接続・名前解決が試みられていたら、その試験を接続先つきで失敗させる。SDK が遮断を受けて再試行を続け、
  // 試験が時間切れで終わった場合や、assemble の照合の後に通信が試みられた場合も、原因が分かるようにするため。
  if (networkAttempts.length > 0) {
    throw new Error(`試験中に外部への通信が試みられました（遮断済み）: ${networkAttempts.join(', ')}`);
  }
});

// 基準の行。ここが通らないと、以降の表の「1 つだけ変える」の意味が失われる。
describe('基準: 本番と同じ形の設定一式', () => {
  it('6 入口すべてが組み上がり、検索が遅延で呼ぶ blob の取得関数も GCS まで届く', async () => {
    // 基準の設定一式で 6 入口を読み込む。
    stubProductionEnv();
    const entries = await loadEntries();

    // 6 入口すべてが OK で、外部通信（fetch、TCP の接続・名前解決）の試みは無い。
    expect(await assemble(entries)).toEqual(expectedOutcomes({}));

    // 既定値（DATA_STORE / BLOB_STORE / LLM_PROVIDER / LOG_QUERY 未設定）で本番の実装が選ばれ、ダミーの接続先が渡る。
    expect(sdk.initializeApp).toHaveBeenCalledWith({ projectId: BASELINE_ENV.FIRESTORE_PROJECT_ID });
    expect(sdk.getFirestore).toHaveBeenCalledTimes(1);
    expect(sdk.storageCtor).toHaveBeenCalledTimes(1);
    expect(sdk.bucket).toHaveBeenCalledWith(BASELINE_ENV.GCS_BUCKET);
    expect(sdk.file).toHaveBeenCalledWith(PROBE_KEY);
    expect(sdk.download).toHaveBeenCalledTimes(1);
    // LLM と埋め込みで 1 つずつ（検索は生成済みの埋め込みを使い回す）。
    expect(sdk.genaiCtor).toHaveBeenCalledTimes(2);
    // LLM と埋め込みの 2 回とも、同じ Vertex AI の接続設定で作られている。
    for (const [options] of sdk.genaiCtor.mock.calls) {
      expect(options).toEqual({ vertexai: true, project: BASELINE_ENV.GEMINI_PROJECT_ID, location: 'global' });
    }
    // GoogleAuth は、ログの照会（cloud-logging）の分だけ作られる。
    expect(sdk.authCtor).toHaveBeenCalledTimes(1);

    // 取得関数は生成した実装をキャッシュして返す。
    expect(entries.data.getRepositories()).toBe(entries.data.getRepositories());
    expect(entries.blob.getBlobStore()).toBe(entries.blob.getBlobStore());
    expect(entries.search.getKnowledgeSearch()).toBe(entries.search.getKnowledgeSearch());
    expect(entries.llm.getLlmProvider()).toBe(entries.llm.getLlmProvider());
    expect(entries.embedding.getEmbeddingClient()).not.toBeNull();
    expect(entries.ops.getChatLogQuery()).toBe(entries.ops.getChatLogQuery());
  });

  // 既定値があるので必須ではない（外しても本番の実装が選ばれる）。必須の一覧に漏れがないことの裏付け。
  it.each(['KNOWLEDGE_SEARCH', 'LOG_SERVICE_NAME'])('%s を外しても 6 入口すべてが組み上がる', async (name) => {
    stubProductionEnv({ [name]: undefined });
    const entries = await loadEntries();
    // 外しても止まる入口は無い（既定値が補う）。
    expect(await assemble(entries)).toEqual(expectedOutcomes({}));
  });
});

// 本番で memory を選んだときの文言（全文一致）。変数名と代替の指定まで含め、どの変数で止まったかを区別できるようにする。
const DEV_ONLY_DATA = /^DATA_STORE=memory は開発・テスト専用で、本番（NODE_ENV=production）では選べません。firestore を指定してください。$/;
const DEV_ONLY_BLOB = /^BLOB_STORE=memory は開発・テスト専用で、本番（NODE_ENV=production）では選べません。gcs を指定してください。$/;
const DEV_ONLY_SEARCH =
  /^KNOWLEDGE_SEARCH=memory は開発・テスト専用で、本番（NODE_ENV=production）では選べません。hybrid を指定してください。$/;

// 本番では開発・テスト専用の memory を選べない。選んだ入口だけが止まることを確かめる。
describe('テスト用の実装を 1 つ混ぜると止まる', () => {
  // 表: 基準に memory を 1 つ足した行と、その行で止まる入口・文言。
  it.each<{ env: EnvOverrides; stops: Stops }>([
    // 検索は data の取得関数を生成時に呼ぶので、検索の生成も同じ文言で止まる。
    { env: { DATA_STORE: 'memory' }, stops: { data: DEV_ONLY_DATA, search: DEV_ONLY_DATA } },
    // 検索は blob の取得関数を関数のまま受け取るので、検索の生成は通り、最初に blob を呼んだ時点で止まる。
    { env: { BLOB_STORE: 'memory' }, stops: { blob: DEV_ONLY_BLOB, searchBlob: DEV_ONLY_BLOB } },
    { env: { KNOWLEDGE_SEARCH: 'memory' }, stops: { search: DEV_ONLY_SEARCH } },
  ])('$env', async ({ env, stops }) => {
    stubProductionEnv(env);
    const entries = await loadEntries();
    // stops の入口だけが DEV_ONLY の文言で止まり、ほかは組み上がる。
    expect(await assemble(entries)).toEqual(expectedOutcomes(stops));
  });
});

// 必須の変数が無いときの文言（先頭の「<変数名> が未設定です。」だけ照合する）。
const missing = (name: string) => new RegExp(`^${name} が未設定です。`);

// 必須の変数を 1 つ外すと、それを使う入口だけが、その変数名を示して止まる。
describe('必須の設定を 1 つ欠くと止まる', () => {
  // 表: 外す変数と、その変数で止まる入口。変数を共有する入口（検索など）も一緒に止まる。
  it.each<{ name: string; stops: Stops }>([
    { name: 'FIRESTORE_PROJECT_ID', stops: { data: missing('FIRESTORE_PROJECT_ID'), search: missing('FIRESTORE_PROJECT_ID') } },
    // blob の欠落は、検索では生成時ではなく最初に blob を呼んだ時点で表に出る。
    { name: 'GCS_BUCKET', stops: { blob: missing('GCS_BUCKET'), searchBlob: missing('GCS_BUCKET') } },
    {
      name: 'EMBEDDING_PROVIDER',
      stops: {
        embedding: /^EMBEDDING_PROVIDER を指定してください（gemini \/ none）。/,
        search: /^EMBEDDING_PROVIDER を指定してください（gemini \/ none）。/,
      },
    },
    {
      name: 'EMBEDDING_MODEL',
      stops: { embedding: /^EMBEDDING_MODEL を指定してください$/, search: /^EMBEDDING_MODEL を指定してください$/ },
    },
    // LLM と埋め込みが同じ Gemini の接続先を使うので、両方（と埋め込みを即時に取る検索）が止まる。
    {
      name: 'GEMINI_PROJECT_ID',
      stops: {
        llm: missing('GEMINI_PROJECT_ID'),
        embedding: missing('GEMINI_PROJECT_ID'),
        search: missing('GEMINI_PROJECT_ID'),
      },
    },
    {
      name: 'GEMINI_LOCATION',
      stops: {
        llm: missing('GEMINI_LOCATION'),
        embedding: missing('GEMINI_LOCATION'),
        search: missing('GEMINI_LOCATION'),
      },
    },
    { name: 'LLM_MODEL', stops: { llm: missing('LLM_MODEL') } },
    { name: 'LOG_GCP_PROJECT_ID', stops: { ops: missing('LOG_GCP_PROJECT_ID') } },
  ])('$name を外す', async ({ name, stops }) => {
    stubProductionEnv({ [name]: undefined });
    const entries = await loadEntries();
    // 外した変数を使う入口だけが、その変数名を示す文言で止まる。
    expect(await assemble(entries)).toEqual(expectedOutcomes(stops));
  });
});

// llm / embedding / ops は環境変数で fake や memory を選べない。選ぼうとすると、値が不正として止まる。
describe('環境変数ではテスト用の実装を選べない入口（llm / embedding / ops）', () => {
  // 値が不正なときの文言（変数名と、引用符付きの値を含む）。
  const invalid = (name: string, value: string) => new RegExp(`^${name} の値が不正です（"${value}"）。`);

  // 表: 基準に不正な値（fake / memory）を 1 つ足した行と、止まる入口。EMBEDDING_PROVIDER は検索も一緒に止まる。
  it.each<{ env: EnvOverrides; stops: Stops }>([
    { env: { LLM_PROVIDER: 'fake' }, stops: { llm: invalid('LLM_PROVIDER', 'fake') } },
    { env: { LLM_PROVIDER: 'memory' }, stops: { llm: invalid('LLM_PROVIDER', 'memory') } },
    {
      env: { EMBEDDING_PROVIDER: 'fake' },
      stops: { embedding: invalid('EMBEDDING_PROVIDER', 'fake'), search: invalid('EMBEDDING_PROVIDER', 'fake') },
    },
    {
      env: { EMBEDDING_PROVIDER: 'memory' },
      stops: { embedding: invalid('EMBEDDING_PROVIDER', 'memory'), search: invalid('EMBEDDING_PROVIDER', 'memory') },
    },
    { env: { LOG_QUERY: 'fake' }, stops: { ops: invalid('LOG_QUERY', 'fake') } },
    { env: { LOG_QUERY: 'memory' }, stops: { ops: invalid('LOG_QUERY', 'memory') } },
  ])('不正な値 $env は止まる', async ({ env, stops }) => {
    stubProductionEnv(env);
    const entries = await loadEntries();
    // 不正な値を指定した入口だけが、値を示す文言で止まる。
    expect(await assemble(entries)).toEqual(expectedOutcomes(stops));
  });

  it('EMBEDDING_PROVIDER=none は本番でも通る（埋め込みは null、検索は埋め込みなしで組み上がる）', async () => {
    stubProductionEnv({ EMBEDDING_PROVIDER: 'none' });
    const entries = await loadEntries();
    // 埋め込みを使わなくても 6 入口は組み上がる。
    // 検索は埋め込みなしで組み上がり、埋め込みの取得関数は null を返す。
    expect(await assemble(entries)).toEqual(expectedOutcomes({}));
    expect(entries.embedding.getEmbeddingClient()).toBeNull();
    // LLM の分だけ（埋め込みのクライアントは作らない）。
    expect(sdk.genaiCtor).toHaveBeenCalledTimes(1);
  });

  it('LOG_QUERY=none は本番でも通る（ログの照会は「対応なし」を返し、GoogleAuth は作らない）', async () => {
    stubProductionEnv({ LOG_QUERY: 'none' });
    const entries = await loadEntries();
    // 全入口が組み上がり、GoogleAuth（cloud-logging 用）は作られない。
    expect(await assemble(entries)).toEqual(expectedOutcomes({}));
    expect(sdk.authCtor).not.toHaveBeenCalled();
    // ログの照会は「対応なし」を返す。
    await expect(entries.ops.getChatLogQuery().recentChats({ limit: 1 })).resolves.toEqual({ supported: false });
  });
});

// 差し替え関数は本番モードで throw し、取得関数は本番の実装を返し続ける（本番で偽物が混ざらない）。
describe('試験用の差し替え関数（__set…ForTest）は本番モードで throw し、本番の実装を返し続ける', () => {
  // 表: 入口ごとに、差し替えの例外文言と、run を持つ。run は偽物を作り、差し替えの呼び出し（inject）、取得関数（current）、偽物（fake）を返す。
  // 偽物は、その行の中で動的 import して作る。
  it.each<{
    entry: string;
    message: RegExp;
    run: (entries: Entries) => Promise<{ inject: () => void; current: () => unknown; fake: unknown }>;
  }>([
    {
      entry: 'llm',
      message: /^__setLlmProviderForTest must not be called in production$/,
      run: async (e) => {
        const { createFakeLlmProvider } = await import('@/lib/llm/fake');
        const fake = createFakeLlmProvider({ respond: () => 'fake' });
        return { inject: () => e.llm.__setLlmProviderForTest(fake), current: () => e.llm.getLlmProvider(), fake };
      },
    },
    {
      entry: 'embedding',
      message: /^__setEmbeddingClientForTest must not be called in production$/,
      run: async (e) => {
        const { createFakeEmbeddingClient } = await import('@/lib/embedding/fake');
        const fake = createFakeEmbeddingClient();
        return {
          inject: () => e.embedding.__setEmbeddingClientForTest(fake),
          current: () => e.embedding.getEmbeddingClient(),
          fake,
        };
      },
    },
    {
      entry: 'ops',
      message: /^__setChatLogQueryForTest must not be called in production$/,
      run: async (e) => {
        const { createFakeChatLogQuery } = await import('@/lib/ops/fake');
        const fake = createFakeChatLogQuery();
        return { inject: () => e.ops.__setChatLogQueryForTest(fake), current: () => e.ops.getChatLogQuery(), fake };
      },
    },
    {
      entry: 'data',
      message: /^__setRepositoriesForTest must not be called in production$/,
      run: async (e) => {
        const { createMemoryRepositories } = await import('@/lib/data/memory');
        const fake = createMemoryRepositories();
        return { inject: () => e.data.__setRepositoriesForTest(fake), current: () => e.data.getRepositories(), fake };
      },
    },
    {
      entry: 'blob',
      message: /^__setBlobStoreForTest は本番では使えません$/,
      run: async (e) => {
        const { createMemoryBlobStore } = await import('@/lib/blob/memory');
        const fake = createMemoryBlobStore();
        return { inject: () => e.blob.__setBlobStoreForTest(fake), current: () => e.blob.getBlobStore(), fake };
      },
    },
    {
      entry: 'search',
      message: /^__setKnowledgeSearchForTest must not be called in production$/,
      run: async (e) => {
        const { createMemoryKnowledgeSearch } = await import('@/lib/search/memory');
        const fake = createMemoryKnowledgeSearch();
        return {
          inject: () => e.search.__setKnowledgeSearchForTest(fake),
          current: () => e.search.getKnowledgeSearch(),
          fake,
        };
      },
    },
  ])('$entry', async ({ message, run }) => {
    stubProductionEnv();
    const entries = await loadEntries();
    const { inject, current, fake } = await run(entries);
    // 本番モードでは、差し替えが決まった文言で throw する。
    expect(inject).toThrow(message);
    // 差し替えは効いておらず、取得関数は偽物ではない実装を返す。
    expect(current()).not.toBe(fake);
    // 差し替えを試みた後も、6 入口は組み上がったまま（状態を壊していない）。
    expect(await assemble(entries)).toEqual(expectedOutcomes({}));
  });
});
