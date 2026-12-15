# 管理画面の Google ログインで使うシークレットの「入れ物」と、読み取り権限。
# 値（OAuth クライアントシークレットとセッション署名用の乱数）は Terraform に渡さず、gcloud で手で登録する。
# 値を Terraform の状態やコードに入れないため、シークレットの版に当たるリソースは作らず、
# data source でも読まない。

resource "google_secret_manager_secret" "admin_oauth_client_secret" {
  secret_id = "kokodoko-admin-oauth-client-secret"

  replication {
    auto {}
  }

  depends_on = [google_project_service.this]
}

resource "google_secret_manager_secret" "admin_session_secret" {
  secret_id = "kokodoko-admin-session-secret"

  replication {
    auto {}
  }

  depends_on = [google_project_service.this]
}

# アプリが読むのは実行用サービスアカウントだけ。プロジェクト単位ではなくシークレット単位で付ける。
resource "google_secret_manager_secret_iam_member" "admin_oauth_client_secret_runtime" {
  secret_id = google_secret_manager_secret.admin_oauth_client_secret.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runtime.member
}

resource "google_secret_manager_secret_iam_member" "admin_session_secret_runtime" {
  secret_id = google_secret_manager_secret.admin_session_secret.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runtime.member
}
