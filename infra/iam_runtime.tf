# Cloud Run でアプリを動かすサービスアカウント。アプリは鍵ファイルを使わず、この ID で各 API を呼ぶ。
resource "google_service_account" "runtime" {
  account_id   = "kokodoko-run"
  display_name = "kokodoko Cloud Run 実行用"

  depends_on = [google_project_service.this]
}

# プロジェクト単位で付ける役割。アプリが実際に呼ぶものだけにする。
# - datastore.user:  Firestore の読み書き
# - aiplatform.user: Vertex AI 経由の Gemini（回答生成）と埋め込みの呼び出し
# - logging.viewer:  運用画面でチャットのログを Cloud Logging から読む
# ログの書き込みは標準出力を Cloud Run が取り込むため、書き込み用の役割は付けない。
locals {
  runtime_project_roles = toset([
    "roles/aiplatform.user",
    "roles/datastore.user",
    "roles/logging.viewer",
  ])
}

# 手作業で付けた他の権限を消さないよう、binding / policy ではなく member で足す。
resource "google_project_iam_member" "runtime" {
  for_each = local.runtime_project_roles

  project = var.project_id
  role    = each.value
  member  = google_service_account.runtime.member
}

# ファイルの読み書き・削除・コピーはこのバケットだけで行うため、プロジェクト単位ではなくバケット単位で付ける。
resource "google_storage_bucket_iam_member" "runtime_assets" {
  bucket = google_storage_bucket.assets.name
  role   = "roles/storage.objectUser"
  member = google_service_account.runtime.member
}
