'use client';

/**
 * QR アンカーの QR コードを表示・コピー・ダウンロードするモーダル。
 *
 * 用途: デモや配布のために、登録済みアンカーの URL（/g/{anchorId}）を
 *       QR コードとして直接スマートフォンで読み取ってもらう、もしくは
 *       Slack / 印刷物に貼り付ける。
 *
 * 仕様:
 *  - QR は `qrcode` を使ってクライアント側で Canvas に描画する（外部送信なし）。
 *  - 画像コピーは Clipboard API（`navigator.clipboard.write`）を使用。
 *    HTTPS もしくは localhost でのみ動作するため、未対応環境ではボタンを無効化する。
 *  - ダウンロードは Canvas → Blob → `<a download>` でローカル保存。
 */

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

interface Props {
  open: boolean;
  onClose: () => void;
  anchorId: string;
  anchorLabel: string;
  /** QR に埋め込む絶対 URL（例: https://example.com/g/{anchorId}） */
  url: string;
}

// QR 画像の出力解像度（px）。印刷にも耐える程度に大きめ。
const QR_SIZE_PX = 320;

// ファイル名に使えるよう、危険文字を `_` に置換する。
function sanitizeForFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'anchor';
}

// ブラウザが画像コピーに対応しているかの簡易判定。
// 厳密判定は実行時に try/catch で吸収する。
function canCopyImage(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof window.ClipboardItem !== 'undefined'
    && typeof navigator !== 'undefined'
    && typeof navigator.clipboard?.write === 'function';
}

export default function AnchorQrModal({ open, onClose, anchorId, anchorLabel, url }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 一時メッセージ（コピー成功など）
  const [toast, setToast] = useState<string | null>(null);
  // QR 生成 / 操作のエラー
  const [error, setError] = useState<string | null>(null);

  // モーダル open のたびに QR を再描画する。url 変化にも追従。
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError(null);
    QRCode.toCanvas(canvas, url, {
      width: QR_SIZE_PX,
      margin: 2,
      errorCorrectionLevel: 'M',
    }).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : 'QRコードの生成に失敗しました');
    });
  }, [open, url]);

  // Esc キーで閉じられるようにする
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // トーストは数秒で消す
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  if (!open) return null;

  const filename = `anchor-${sanitizeForFilename(anchorId)}-${sanitizeForFilename(anchorLabel)}.png`;

  // Canvas → Blob 変換（toBlob は callback ベースなので Promise 化）
  async function canvasToBlob(): Promise<Blob> {
    const canvas = canvasRef.current;
    if (!canvas) throw new Error('QR コードの準備ができていません。閉じて開き直してください。');
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('画像の生成に失敗しました'));
      }, 'image/png');
    });
  }

  async function handleCopyImage() {
    setError(null);
    try {
      const blob = await canvasToBlob();
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);
      setToast('画像をクリップボードにコピーしました');
    } catch (e: unknown) {
      setError(
        e instanceof Error
          ? `コピーに失敗しました: ${e.message}`
          : 'コピーに失敗しました'
      );
    }
  }

  async function handleDownload() {
    setError(null);
    try {
      const blob = await canvasToBlob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      setToast('PNGを保存しました');
    } catch (e: unknown) {
      setError(
        e instanceof Error
          ? `保存に失敗しました: ${e.message}`
          : '保存に失敗しました'
      );
    }
  }

  const copySupported = canCopyImage();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`QRコード: ${anchorLabel}`}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold truncate">{anchorLabel}</h3>
            <p className="text-xs text-gray-500 break-all">{url}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 text-xl leading-none px-1"
            aria-label="閉じる"
          >
            ×
          </button>
        </div>

        <div className="flex justify-center bg-gray-50 rounded p-3">
          <canvas ref={canvasRef} width={QR_SIZE_PX} height={QR_SIZE_PX} />
        </div>

        {error && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">
            {error}
          </div>
        )}
        {toast && (
          <div className="text-sm text-green-700 bg-green-50 border border-green-200 rounded px-3 py-2">
            {toast}
          </div>
        )}

        <div className="flex flex-wrap gap-2 justify-end">
          <button
            type="button"
            onClick={handleCopyImage}
            disabled={!copySupported}
            title={copySupported ? '' : 'このブラウザでは画像をコピーできません（https の画面でだけ使えます）'}
            className="px-3 py-1.5 text-sm rounded border border-gray-300 hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            画像をコピー
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="px-3 py-1.5 text-sm rounded bg-blue-600 text-white hover:bg-blue-700"
          >
            PNGをダウンロード
          </button>
        </div>
      </div>
    </div>
  );
}
