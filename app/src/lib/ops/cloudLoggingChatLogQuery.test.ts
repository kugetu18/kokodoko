import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCountFilter, buildErrorFilter, buildNoHitFilter, buildRecentFilter } from './cloudLoggingParse';
import {
  createCloudLoggingChatLogQuery,
  createDefaultCloudLoggingChatLogQuery,
  LOGGING_ENDPOINT,
} from './cloudLoggingChatLogQuery';
import type { FetchLike } from './cloudLoggingChatLogQuery';
import { ChatLogQueryError } from './types';

const authMock = vi.hoisted(() => ({
  ctor: vi.fn(),
  getClient: vi.fn(),
  getRequestHeaders: vi.fn(),
}));

vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    constructor(options: unknown) {
      authMock.ctor(options);
    }
    getClient() {
      return authMock.getClient();
    }
  },
}));

const SINCE = new Date('2026-10-07T00:00:00.000Z');
const SECRET_BODY = '{"error":{"message":"projects/proj-1 internal detail"}}';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = { url: string; init: RequestInit | undefined };

function setup(responder: (call: Call, index: number) => Response) {
  const calls: Call[] = [];
  const fetchMock = vi.fn<FetchLike>(async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return responder(call, calls.length - 1);
  });
  const getRequestHeaders = vi.fn(async () => ({ Authorization: 'Bearer tok-1' }));
  const query = createCloudLoggingChatLogQuery({
    projectId: 'proj-1',
    serviceName: 'svc',
    getRequestHeaders,
    fetch: fetchMock,
  });
  return { query, calls, fetchMock, getRequestHeaders };
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
}

let logs: Array<Record<string, unknown>>;

beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    logs.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
});

describe('createCloudLoggingChatLogQuery: 送る内容', () => {
  it('recentChats: entries:list に POST し、認証ヘッダと本文（resourceNames・filter・orderBy・pageSize）を送る', async () => {
    const { query, calls, getRequestHeaders } = setup(() =>
      json({
        entries: [
          {
            insertId: 'a',
            timestamp: '2026-10-14T00:00:00.000Z',
            severity: 'INFO',
            jsonPayload: { event: 'chat.answer_generated', estimatedCostJpy: 0.5 },
          },
        ],
        nextPageToken: 'ignored',
      }),
    );
    const result = await query.recentChats({ limit: 10 });

    expect(getRequestHeaders).toHaveBeenCalledWith(LOGGING_ENDPOINT);
    expect(calls).toHaveLength(1); // ページングしない
    expect(calls[0].url).toBe('https://logging.googleapis.com/v2/entries:list');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({
      Authorization: 'Bearer tok-1',
      'content-type': 'application/json',
    });
    expect(bodyOf(calls[0])).toEqual({
      resourceNames: ['projects/proj-1'],
      filter: buildRecentFilter('svc'),
      orderBy: 'timestamp desc',
      pageSize: 10,
    });
    expect(result).toEqual({
      supported: true,
      value: [
        {
          insertId: 'a',
          timestamp: new Date('2026-10-14T00:00:00.000Z'),
          severity: 'INFO',
          event: 'chat.answer_generated',
          estimatedCostJpy: 0.5,
        },
      ],
    });
  });

  it('noHitChats / errorChats: since を含むフィルタと limit を送る。errorChats は errorMessage も取り出す', async () => {
    const { query, calls } = setup((call) =>
      bodyOf(call).filter === buildErrorFilter('svc', SINCE)
        ? json({ entries: [{ insertId: 'e', jsonPayload: { event: 'chat.failed', error: 'boom' } }] })
        : json({}),
    );
    const noHit = await query.noHitChats({ limit: 5, since: SINCE });
    const errors = await query.errorChats({ limit: 7, since: SINCE });

    expect(bodyOf(calls[0])).toMatchObject({ filter: buildNoHitFilter('svc', SINCE), pageSize: 5 });
    expect(bodyOf(calls[1])).toMatchObject({ filter: buildErrorFilter('svc', SINCE), pageSize: 7 });
    expect(noHit).toEqual({ supported: true, value: [] });
    expect(errors).toEqual({
      supported: true,
      value: [{ insertId: 'e', timestamp: new Date(0), severity: '', event: 'chat.failed', errorMessage: 'boom' }],
    });
  });
});

describe('createCloudLoggingChatLogQuery: countChats のページ巡回', () => {
  it('nextPageToken を pageToken に載せて巡回し、件数を数える', async () => {
    const pages = [
      { entries: [{ insertId: '1' }, { insertId: '2' }], nextPageToken: 'p2' },
      { entries: [{ insertId: '3' }], nextPageToken: 'p3' },
      { entries: [{ insertId: '4' }] },
    ];
    const { query, calls } = setup((_call, i) => json(pages[i]));
    const result = await query.countChats({ since: SINCE });

    expect(result).toEqual({ supported: true, value: { count: 4, truncated: false } });
    expect(calls).toHaveLength(3);
    expect(bodyOf(calls[0])).toEqual({
      resourceNames: ['projects/proj-1'],
      filter: buildCountFilter('svc', SINCE),
      orderBy: 'timestamp desc',
      pageSize: 1000,
    });
    expect(bodyOf(calls[1]).pageToken).toBe('p2');
    expect(bodyOf(calls[2]).pageToken).toBe('p3');
  });

  it('10 ページ読んでもまだ次があれば打ち切って truncated: true', async () => {
    const { query, calls } = setup((_call, i) => json({ entries: [{ insertId: String(i) }], nextPageToken: `p${i + 1}` }));
    const result = await query.countChats({ since: SINCE });

    expect(calls).toHaveLength(10);
    expect(result).toEqual({ supported: true, value: { count: 10, truncated: true } });
  });

  it('ちょうど 10 ページ目で終われば truncated: false', async () => {
    const { query, calls } = setup((_call, i) =>
      json(i < 9 ? { entries: [{ insertId: String(i) }], nextPageToken: `p${i + 1}` } : { entries: [{ insertId: '9' }] }),
    );
    const result = await query.countChats({ since: SINCE });

    expect(calls).toHaveLength(10);
    expect(result).toEqual({ supported: true, value: { count: 10, truncated: false } });
  });

  it('entries が無い応答は 0 件', async () => {
    const { query } = setup(() => json({}));
    expect(await query.countChats({ since: SINCE })).toEqual({ supported: true, value: { count: 0, truncated: false } });
  });
});

describe('createCloudLoggingChatLogQuery: 失敗', () => {
  it('非 2xx は ChatLogQueryError。message に応答本文を含めず、本文（500 文字まで）は cause と warn ログにだけ出す', async () => {
    const longBody = SECRET_BODY + 'x'.repeat(1000);
    const { query } = setup(() => new Response(longBody, { status: 403 }));
    const err = await query.recentChats({ limit: 10 }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ChatLogQueryError);
    const e = err as ChatLogQueryError;
    expect(e.operation).toBe('recentChats');
    expect(e.message).toBe('ログの照会に失敗しました');
    expect(e.message).not.toContain('proj-1');
    expect(e.cause).toBeInstanceOf(Error);
    const causeMessage = (e.cause as Error).message;
    expect(causeMessage).toContain('403');
    expect(causeMessage).toContain('projects/proj-1 internal detail');
    expect(causeMessage).toBe(`Cloud Logging API 403: ${longBody.slice(0, 500)}`);

    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'ops.log_query_failed',
        operation: 'recentChats',
        error: causeMessage,
      }),
    ]);
  });

  it('countChats の途中のページで失敗しても ChatLogQueryError（operation: countChats）', async () => {
    const { query } = setup((_call, i) =>
      i === 0 ? json({ entries: [{}], nextPageToken: 'p2' }) : new Response('err', { status: 500 }),
    );
    await expect(query.countChats({ since: SINCE })).rejects.toMatchObject({
      name: 'ChatLogQueryError',
      operation: 'countChats',
    });
  });

  it('認証ヘッダの取得や fetch 自体の失敗も ChatLogQueryError に包む', async () => {
    const { query, getRequestHeaders } = setup(() => json({}));
    getRequestHeaders.mockRejectedValueOnce(new Error('no credentials'));
    const err = (await query.noHitChats({ limit: 1, since: SINCE }).catch((e: unknown) => e)) as ChatLogQueryError;
    expect(err).toBeInstanceOf(ChatLogQueryError);
    expect(err.operation).toBe('noHitChats');
    expect((err.cause as Error).message).toBe('no credentials');

    const failing = createCloudLoggingChatLogQuery({
      projectId: 'p',
      serviceName: 's',
      getRequestHeaders: async () => ({}),
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(failing.errorChats({ limit: 1, since: SINCE })).rejects.toMatchObject({
      name: 'ChatLogQueryError',
      operation: 'errorChats',
    });
  });
});

describe('createDefaultCloudLoggingChatLogQuery', () => {
  beforeEach(() => {
    authMock.ctor.mockReset();
    authMock.getClient.mockReset();
    authMock.getRequestHeaders.mockReset();
    authMock.getRequestHeaders.mockResolvedValue({ Authorization: 'Bearer tok-default' });
    authMock.getClient.mockResolvedValue({ getRequestHeaders: authMock.getRequestHeaders });
  });

  function create() {
    return createDefaultCloudLoggingChatLogQuery({ projectId: 'proj-1', serviceName: 'svc' });
  }

  it('生成時に GoogleAuth を logging.read スコープで 1 回だけ作り、最初の照会まで getClient を呼ばない', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ entries: [] }));
    const query = create();
    expect(authMock.ctor).toHaveBeenCalledTimes(1);
    expect(authMock.ctor).toHaveBeenCalledWith({ scopes: 'https://www.googleapis.com/auth/logging.read' });
    expect(authMock.getClient).not.toHaveBeenCalled();
    expect(authMock.getRequestHeaders).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    await query.recentChats({ limit: 5 });
    await query.recentChats({ limit: 5 });
    expect(authMock.ctor).toHaveBeenCalledTimes(1);
    expect(authMock.getClient).toHaveBeenCalledTimes(2);
    expect(authMock.getRequestHeaders).toHaveBeenCalledWith(LOGGING_ENDPOINT);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('getRequestHeaders で取得したヘッダーがリクエストに載る', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ entries: [] }));
    const result = await create().recentChats({ limit: 5 });
    expect(result).toEqual({ supported: true, value: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(LOGGING_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer tok-default', 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ resourceNames: ['projects/proj-1'] });
  });

  it('getRequestHeaders が WHATWG の Headers を返しても、ヘッダーがリクエストに載る', async () => {
    authMock.getRequestHeaders.mockResolvedValue(new Headers({ Authorization: 'Bearer tok-headers' }));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ entries: [] }));
    const result = await create().recentChats({ limit: 5 });
    expect(result).toEqual({ supported: true, value: [] });
    const init = fetchMock.mock.calls[0][1];
    expect(init?.headers).toMatchObject({ authorization: 'Bearer tok-headers', 'content-type': 'application/json' });
  });

  it('認証の取得に失敗したら ChatLogQueryError（fetch は呼ばない）', async () => {
    authMock.getClient.mockRejectedValue(new Error('no credentials'));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ entries: [] }));
    await expect(create().countChats({ since: SINCE })).rejects.toBeInstanceOf(ChatLogQueryError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
