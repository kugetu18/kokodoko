// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVoiceInput } from './useVoiceInput';

afterEach(cleanup);

/** 音声認識の偽物。作られた順に instances に残り、試験が onresult・onerror・onend を呼ぶ。 */
function stubSpeechRecognition(name: 'SpeechRecognition' | 'webkitSpeechRecognition' = 'SpeechRecognition') {
  const instances: FakeRecognition[] = [];
  class FakeRecognition {
    lang = '';
    continuous = true;
    interimResults = true;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() {
      instances.push(this);
    }
  }
  vi.stubGlobal(name, FakeRecognition);
  return { instances, Ctor: FakeRecognition };
}

const result = (transcript: string) => ({ results: [[{ transcript, confidence: 1 }]] });

function mount(props: { onResult?: (text: string) => void; lang?: string } = {}) {
  const onResult = props.onResult ?? vi.fn();
  const view = renderHook((p: { onResult: (text: string) => void; lang?: string }) => useVoiceInput(p), {
    initialProps: { onResult, lang: props.lang },
  });
  return { ...view, onResult };
}

const failing = () => {
  throw new Error('InvalidStateError');
};

describe('対応の判定', () => {
  it.each(['SpeechRecognition', 'webkitSpeechRecognition'] as const)('%s があれば使える', (name) => {
    stubSpeechRecognition(name);
    expect(mount().result.current).toMatchObject({ isSupported: true, isRecording: false });
  });

  it('どちらも無ければ使えず、start を呼んでも何も起きない', () => {
    const view = mount();
    expect(view.result.current.isSupported).toBe(false);
    act(() => view.result.current.start());
    act(() => view.result.current.stop());
    expect(view.result.current.isRecording).toBe(false);
  });
});

describe('録音', () => {
  it('1 回分の確定した結果だけを受け取る設定で始める。言語の指定が無ければ日本語', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject({ lang: 'ja-JP', continuous: false, interimResults: false });
    expect(instances[0].start).toHaveBeenCalledTimes(1);
    expect(view.result.current.isRecording).toBe(true);
  });

  it('指定した言語で始める。録音中に言語が変わっても、その録音は変えず、次の録音から使う', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount({ lang: 'en-US' });
    act(() => view.result.current.start());
    view.rerender({ onResult: view.onResult, lang: 'ko-KR' });
    expect(instances[0].lang).toBe('en-US');
    act(() => view.result.current.start());
    expect(instances[1].lang).toBe('ko-KR');
  });

  it('認識した文を、その時点の受け取り先に渡す', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    const latest = vi.fn();
    view.rerender({ onResult: latest, lang: undefined });
    act(() => instances[0].onresult?.(result('トイレはどこ')));
    expect(latest).toHaveBeenCalledWith('トイレはどこ');
    expect(view.onResult).not.toHaveBeenCalled();
  });

  it.each([
    ['空の文', result('')],
    ['結果が無い', { results: [] }],
    ['候補が無い', { results: [[]] }],
  ])('%s は渡さない', (_label, event) => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => instances[0].onresult?.(event));
    expect(view.onResult).not.toHaveBeenCalled();
  });

  it('認識の失敗（無音・許可なしなど）で、録音中の表示を戻す', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => instances[0].onerror?.({ error: 'no-speech' }));
    expect(view.result.current.isRecording).toBe(false);
  });

  it('録音が終わると録音中の表示を戻し、そのあとの stop は何もしない', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => instances[0].onend?.());
    expect(view.result.current.isRecording).toBe(false);
    act(() => view.result.current.stop());
    expect(instances[0].stop).not.toHaveBeenCalled();
  });

  it('開始に失敗したら録音中にせず、stop も何もしない', () => {
    const { instances, Ctor } = stubSpeechRecognition();
    class Refusing extends Ctor {
      start = vi.fn(failing);
    }
    vi.stubGlobal('SpeechRecognition', Refusing);
    const view = mount();
    act(() => view.result.current.start());
    expect(view.result.current.isRecording).toBe(false);
    act(() => view.result.current.stop());
    expect(instances[0].stop).not.toHaveBeenCalled();
  });

  it('録音中にもう一度始めると、前の録音を打ち切ってから始める', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => view.result.current.start());
    expect(instances[0].abort).toHaveBeenCalledTimes(1);
    expect(instances[1].start).toHaveBeenCalledTimes(1);
    expect(view.result.current.isRecording).toBe(true);
  });

  // 打ち切った録音の通知は、実際のブラウザーでは新しい録音が始まったあとに届く
  it.each([
    ['終了', (old: { onend: (() => void) | null }) => old.onend?.()],
    ['失敗', (old: { onerror: ((e: unknown) => void) | null }) => old.onerror?.({ error: 'aborted' })],
  ])('打ち切った前の録音の%sの通知は、新しい録音の状態を変えない', (_label, notify) => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => view.result.current.start());
    act(() => notify(instances[0]));
    expect(view.result.current.isRecording).toBe(true);
    act(() => view.result.current.stop());
    expect(instances[1].stop).toHaveBeenCalledTimes(1);
  });

  it('打ち切った前の録音の結果は渡さず、新しい録音の結果は渡す', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => view.result.current.start());
    act(() => instances[0].onresult?.(result('前の録音の文')));
    expect(view.onResult).not.toHaveBeenCalled();
    act(() => instances[1].onresult?.(result('今の録音の文')));
    expect(view.onResult).toHaveBeenCalledExactlyOnceWith('今の録音の文');
  });

  it('前の録音の打ち切りが失敗しても、新しい録音を始める', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    instances[0].abort.mockImplementation(failing);
    act(() => view.result.current.start());
    expect(instances[1].start).toHaveBeenCalledTimes(1);
  });

  it('stop は、結果を確定させて終える方（stop）を呼ぶ', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => view.result.current.stop());
    expect(instances[0].stop).toHaveBeenCalledTimes(1);
    expect(instances[0].abort).not.toHaveBeenCalled();
  });

  it('stop が失敗しても例外にしない', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    instances[0].stop.mockImplementation(failing);
    expect(() => act(() => view.result.current.stop())).not.toThrow();
  });
});

describe('画面を離れるとき', () => {
  it('録音中なら打ち切る', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    view.unmount();
    expect(instances[0].abort).toHaveBeenCalledTimes(1);
  });

  it('打ち切りが失敗しても例外にしない', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    instances[0].abort.mockImplementation(failing);
    expect(() => view.unmount()).not.toThrow();
  });

  it('録音が終わっていれば、何も打ち切らない', () => {
    const { instances } = stubSpeechRecognition();
    const view = mount();
    act(() => view.result.current.start());
    act(() => instances[0].onend?.());
    view.unmount();
    expect(instances[0].abort).not.toHaveBeenCalled();
  });
});
