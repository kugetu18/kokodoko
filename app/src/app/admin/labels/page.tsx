/**
 * 定番のラベルの画面（/admin/labels）。
 *
 * 上に「足す」フォーム、下にタブごとの一覧を出す。もとからある分（コードに書いた定番）は見るだけで、
 * 足した分には、付いているスポットの数と「直す」「消す」を出す。
 * 足した分を読めなかったときと、読めない項目があるときは、そのことを知らせて、どの変更もできなくする。
 * 操作の直後に最新の一覧を出すため、要求ごとにサーバー側で読む（force-dynamic）。
 */
import Link from 'next/link';
import { MAX_ADDED_LABELS } from '@/lib/adminLimits';
import { LABEL_NAME_PARAM } from '@/lib/adminPaths';
import { LABEL_DOMAINS, LABEL_LAYERS } from '@/lib/labelCatalog';
import { SPOT_CATEGORIES, type SpotLabelDefinition, type SpotLabelLayer } from '@/lib/types';
import AddedLabelRow from './AddedLabelRow';
import AddLabelForm from './AddLabelForm';
import LabelRequestProvider from './LabelRequestProvider';
import { describeBlockedReason } from './labelsDisplay';
import { loadLabelsView, type AddedLabelEntry } from './loadLabelsView';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** もとからある分を、そのタブの中の小さなまとまりに分ける。施設タイプ別は施設タイプごと、ほかは 1 つ。 */
function codeLabelGroups(layer: SpotLabelLayer): { heading: string | null; labels: SpotLabelDefinition[] }[] {
  const labels = SPOT_CATEGORIES.filter((definition) => definition.layer === layer);
  if (layer !== 'domain') return [{ heading: null, labels }];
  return LABEL_DOMAINS.map(({ key, label }) => ({
    heading: label,
    labels: labels.filter((definition) => definition.domain === key),
  }));
}

export default async function LabelsPage({ searchParams }: Props) {
  // 名前は、運用モニタリングの「定番に足す」から渡される。同じ名前のパラメーターが 2 つ以上あるときは使わない。
  const nameParam = (await searchParams)[LABEL_NAME_PARAM];
  const view = await loadLabelsView();
  const blockedReason = describeBlockedReason(view);
  const canChange = blockedReason === null;

  /** 足した分の行の一覧。 */
  const rows = (entries: AddedLabelEntry[], options: { editable: boolean; showLayer: boolean }) => (
    <ul className="border border-gray-200 rounded-md divide-y">
      {entries.map((entry) => (
        <AddedLabelRow key={entry.label.id} entry={entry} canChange={canChange} {...options} />
      ))}
    </ul>
  );

  return (
    <main className="mx-auto max-w-4xl p-8">
      <div className="flex justify-between items-end mb-6">
        <div>
          <h1 className="text-xl font-bold">定番のラベル</h1>
          <p className="text-sm text-gray-600">
            スポットの編集で、ボタンで選べるラベルです。すべてのエリアで使えます。
          </p>
        </div>
        <Link href="/admin" className="text-sm text-blue-600 hover:underline whitespace-nowrap">
          ← 管理トップへ戻る
        </Link>
      </div>

      {/* 変更できない理由と、数を読めなかったことの知らせ。 */}
      {blockedReason && (
        <p className="mb-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-4">{blockedReason}</p>
      )}
      {view.spotCountsFailed && (
        <p className="mb-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-4">
          スポットを読めず、付いている数が分かりません。数を確かめられないので、「消す」は押せません。画面を読み込み直してください。
        </p>
      )}

      {/* フォームとすべての行で「変更中」の状態を共有し、一覧を読み直すまで次の操作をさせない。 */}
      <LabelRequestProvider>
        <section className="border border-gray-200 rounded-md p-4 mb-8">
          <h2 className="font-semibold mb-1">定番に足す</h2>
          <ul className="list-disc pl-5 mb-3 text-xs text-gray-600 space-y-0.5">
            <li>足しただけではチャットの答えは変わりません。スポットに付けてください。</li>
            <li>料金や時間はラベルにしないでください（「無料」「17 時まで」など）。変わったときに、チャットが古い内容で答えることがあります。</li>
          </ul>
          <AddLabelForm initialName={typeof nameParam === 'string' ? nameParam : ''} canChange={canChange} />
        </section>

        {view.inCode.length > 0 && (
          <section className="mb-8">
            <h2 className="font-semibold mb-1">コードに入った分</h2>
            <p className="text-xs text-gray-500 mb-2">
              足した後に、もとからある定番にも同じ語が入ったものです。定番としては、もとからある方を使います。コードから外すと、この内容で戻ります。
            </p>
            {rows(view.inCode, { editable: false, showLayer: true })}
          </section>
        )}

        {view.duplicated.length > 0 && (
          <section className="mb-8">
            <h2 className="font-semibold mb-1">先に足した分と同じ語</h2>
            <p className="text-xs text-gray-500 mb-2">
              定番としては、先に足した方を使います。要らない方を消してください。
            </p>
            {rows(view.duplicated, { editable: true, showLayer: true })}
          </section>
        )}

        <section>
          <h2 className="font-semibold mb-1">一覧</h2>
          <p className="text-xs text-gray-500 mb-4">
            もとからある定番は見るだけです。
            {/* 読めなかったときは、0 個と取り違えないように個数を出さない。 */}
            {!view.catalogFailed && `足した分は ${view.addedCount} 個です（${MAX_ADDED_LABELS} 個まで）。`}
          </p>
          {LABEL_LAYERS.map(({ key: layer, label: layerName }) => {
            const added = view.added.filter((entry) => entry.label.layer === layer);
            return (
              <section key={layer} className="mb-6">
                <h3 className="text-sm font-semibold mb-2">{layerName}</h3>
                {codeLabelGroups(layer).map(({ heading, labels }) => (
                  <div key={heading ?? layer} className="mb-2">
                    {heading && <h4 className="text-xs text-gray-600 mb-1">{heading}</h4>}
                    <ul className="flex flex-wrap gap-1.5">
                      {labels.map(({ value, label, description }) => (
                        <li
                          key={value}
                          title={description}
                          className="px-2 py-1 text-xs rounded-md border border-gray-200 bg-gray-50 text-gray-700"
                        >
                          {label}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {added.length > 0 && rows(added, { editable: true, showLayer: false })}
              </section>
            );
          })}
        </section>
      </LabelRequestProvider>
    </main>
  );
}
