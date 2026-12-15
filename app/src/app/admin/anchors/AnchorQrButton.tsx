'use client';

/**
 * QR 一覧の各行に置く「QR表示」ボタンと、押したときに開く QR モーダル。
 *
 * 一覧ページはサーバー側で描くため、開閉の状態はこの小さなクライアント部品が持つ。
 * 行全体は来館者画面へのリンクなので、ボタンはリンクの外（行の右側）に置く。
 * 押せる要素をリンクの中に入れ子にすると、操作も読み上げも壊れるため。
 * QR に入れる URL は、エリアの編集画面と同じく開いている画面の公開元から組み立てる。
 */

import { useCallback, useRef, useState } from 'react';
import AnchorQrModal from '@/components/admin/AnchorQrModal';

interface Props {
  anchorId: string;
  anchorLabel: string;
}

export default function AnchorQrButton({ anchorId, anchorLabel }: Props) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // 閉じたあと、キーボード操作の人が行の位置を見失わないよう、押したボタンへフォーカスを戻す。
  const handleClose = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        // 見える文言「QR表示」を先頭に残し、読み上げでどのアンカーか分かるようにする。
        aria-label={`QR表示: ${anchorLabel}`}
        aria-haspopup="dialog"
        className="px-3 py-1.5 text-sm rounded border border-gray-300 bg-white hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        QR表示
      </button>
      {open && (
        <AnchorQrModal
          open
          onClose={handleClose}
          anchorId={anchorId}
          anchorLabel={anchorLabel}
          // モーダルは押されたときだけ描くので、サーバー側の描画で window を触ることはない。
          url={`${window.location.origin}/g/${anchorId}`}
        />
      )}
    </>
  );
}
