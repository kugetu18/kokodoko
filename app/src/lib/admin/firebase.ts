// サーバ側の Firebase Admin SDK 初期化（シングルトン）。
// ADC（Cloud Run ではサービスアカウント、ローカルでは gcloud auth application-default login）を使用し、
// サービスアカウント JSON は不要。
// 環境変数は読まない。projectId は呼び出し側（env.ts 経由）が引数で渡す。
import type { App } from 'firebase-admin/app';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';

export interface AdminAppOptions {
  /** 省略すると projectId を渡さず、ADC の既定プロジェクトに任せる。 */
  projectId?: string;
}

export function getAdminApp(options: AdminAppOptions = {}): App {
  const { projectId } = options;
  if (!getApps().length) {
    if (!projectId) {
      console.warn('projectId が未設定です。ADC のデフォルトプロジェクトに依存します。');
    }
    return initializeApp(projectId ? { projectId } : {});
  }
  // 初期化済みの App は作り直せない（next dev の HMR などで設定を変えても古い接続先のまま）。食い違いは気づけるようにする。
  const app = getApp();
  const existingProjectId = app.options?.projectId;
  if (projectId && existingProjectId && existingProjectId !== projectId) {
    console.warn(
      `初期化済みの Firebase Admin App の projectId（${existingProjectId}）が、指定された projectId（${projectId}）と異なります。既存の App を使い続けます。`,
    );
  }
  return app;
}
