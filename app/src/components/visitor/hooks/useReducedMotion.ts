'use client';

/**
 * prefers-reduced-motion（モーション低減）対応ユーティリティ。
 *
 * CSS アニメーションは globals.css の @media (prefers-reduced-motion: reduce) で停止済み。
 * ただし JS の scrollTo({behavior:'smooth'}) や React 経由の CSS transition は media query
 * では止まらないため、ここで明示的に判定して呼び出し側で分岐する。
 */
import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * 「いま」モーション低減が有効かを返す（非リアクティブ）。
 * effect 内の一度きりの判定（scrollTo の behavior 決定など）に使う。
 * SSR / matchMedia 非対応環境では false（通常モーション）。
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(QUERY).matches;
}

/**
 * モーション低減設定をリアクティブに購読するフック。OS 設定の変更にも追従する。
 * レンダー中に分岐したい箇所（CSS transition の有無など）で使う。
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(QUERY);
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
