# このリポジトリのリソースと、アプリが実行時に呼ぶ API を有効にする。
# 無効化すると同じプロジェクトの手作業のリソースまで止まるおそれがあるため、destroy しても API は残す。
locals {
  services = toset([
    "aiplatform.googleapis.com",           # Gemini と埋め込み（Vertex AI）
    "artifactregistry.googleapis.com",     # コンテナイメージの置き場所
    "cloudresourcemanager.googleapis.com", # プロジェクト単位の IAM を Terraform で付けるため
    "cloudscheduler.googleapis.com",       # ウォームアップの定期実行
    "firestore.googleapis.com",            # データの保存先
    "iam.googleapis.com",                  # サービスアカウントと Workload Identity プール
    "iamcredentials.googleapis.com",       # GitHub Actions がサービスアカウントの短期トークンを得るため
    "logging.googleapis.com",              # 運用画面のログ照会
    "monitoring.googleapis.com",           # 稼働時間チェックとアラート
    "run.googleapis.com",                  # アプリの実行環境
    "secretmanager.googleapis.com",        # 管理画面ログイン用のシークレットの置き場所
    "storage.googleapis.com",              # ファイルの保存先
    "sts.googleapis.com",                  # GitHub の OIDC トークンを Google のトークンに交換するため
  ])
}

resource "google_project_service" "this" {
  for_each = local.services

  service            = each.value
  disable_on_destroy = false
}
