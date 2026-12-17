'use client';

import { createContext, useContext } from 'react';
import { DEFAULT_VISITOR_LOCALE, VISITOR_TEXT, type VisitorText } from './visitorText';

// 来館者画面の部品が使う文言。提供する側が無い場所（紹介ページの見本が使う番号のピンや現在地のピンなど）では、
// 既定の言語の辞書がそのまま使われるので、部品に文言を渡す props を足さずに済む
const VisitorTextContext = createContext<VisitorText>(VISITOR_TEXT[DEFAULT_VISITOR_LOCALE]);

// 来館者画面（VisitorView）が、選んでいる言語の辞書を部品に渡す
export const VisitorTextProvider = VisitorTextContext.Provider;

// 部品から辞書を引く
export function useVisitorText(): VisitorText {
  return useContext(VisitorTextContext);
}
