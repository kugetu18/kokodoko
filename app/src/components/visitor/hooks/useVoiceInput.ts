'use client';

/**
 * Web Speech API を「押下中だけ録音」で薄くラップするフック。
 *
 *  - 対応チェック: window.SpeechRecognition または webkitSpeechRecognition があれば true
 *  - 未対応ブラウザでは isSupported=false → SearchBar 側でマイクボタンを描かない
 *  - start(): 録音開始（既に動いていたら一旦 abort してやり直す）
 *  - stop(): 録音停止依頼（確定結果が onresult → onend で届くのを待つ）
 *  - 言語は呼び出し側が渡す（来館者画面では画面の言語に合わせる）。録音中に言語が変わっても、その録音は始めたときの言語のまま
 *
 * 注意:
 *  - SpeechRecognition の型は lib.dom.d.ts に含まれないため最小限の宣言をここに置く。
 *  - onResult はクロージャ更新差分を吸収するため ref 経由で参照する。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

// Web Speech API の最小シェイプ宣言（実装で参照する分のみ）
interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResult {
  readonly length: number;
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEventLike extends Event {
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

export interface UseVoiceInputResult {
  // Web Speech API が使える環境か（SSR 中は false）
  isSupported: boolean;
  // 録音中（start 〜 onend）か
  isRecording: boolean;
  start: () => void;
  stop: () => void;
}

interface Options {
  // 認識結果（最終文）を 1 回分受け取るコールバック
  onResult: (transcript: string) => void;
  // 認識言語（BCP 47。ja-JP、en-US など）。デフォルト ja-JP
  lang?: string;
}

export function useVoiceInput({ onResult, lang = 'ja-JP' }: Options): UseVoiceInputResult {
  const [isSupported, setIsSupported] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // コールバックの最新参照を保つ（再生成のたびに rec を作り直さないため）
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  // 対応判定は CSR でのみ実施（SSR 中は false のままにして hydration の不一致を避ける）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    setIsSupported(Boolean(Ctor));
  }, []);

  const start = useCallback(() => {
    if (typeof window === 'undefined') return;
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return;
    // 既存セッションが残っていたら一度 abort（連打対策）
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // 既に終わっていれば無視
      }
      recognitionRef.current = null;
    }
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = false;
    // 打ち切った録音の通知は、次の録音を始めたあとに届く。今の録音の状態を消さないよう、今の録音の通知だけを使う
    const isCurrent = () => recognitionRef.current === rec;
    rec.onresult = (event) => {
      if (!isCurrent()) return;
      // 押下中の単発認識を想定: results[0][0].transcript に確定文が入る
      const transcript = event.results[0]?.[0]?.transcript ?? '';
      if (transcript) onResultRef.current(transcript);
    };
    rec.onerror = () => {
      // no-speech / not-allowed 等は UI を元に戻すだけ（ユーザーに押し直してもらう）
      if (!isCurrent()) return;
      setIsRecording(false);
    };
    rec.onend = () => {
      if (!isCurrent()) return;
      setIsRecording(false);
      recognitionRef.current = null;
    };
    try {
      rec.start();
      recognitionRef.current = rec;
      setIsRecording(true);
    } catch {
      // 直前のセッションが完全に閉じきっていない等は無視（UI は録音オフのまま）
      setIsRecording(false);
    }
  }, [lang]);

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) return;
    try {
      // stop() は「今までの結果を確定して終了」。abort() と違い onresult を残す。
      rec.stop();
    } catch {
      // 既に終了済みなら無視
    }
  }, []);

  // アンマウント時に確実に止める（録音中のままページ遷移しない）
  useEffect(
    () => () => {
      const rec = recognitionRef.current;
      if (!rec) return;
      try {
        rec.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    },
    []
  );

  return { isSupported, isRecording, start, stop };
}
