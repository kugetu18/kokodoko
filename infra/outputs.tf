output "cloud_run_url" {
  description = "Cloud Run サービスの URL。"
  value       = google_cloud_run_v2_service.app.uri
}

output "artifact_registry_repository" {
  description = "イメージの push 先（`<この値>/<イメージ名>:<タグ>` の形で使う）。"
  value       = "${google_artifact_registry_repository.app.location}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.app.repository_id}"
}

output "workload_identity_provider" {
  description = "GitHub Actions の認証に渡す Workload Identity プロバイダのリソース名。"
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "deployer_service_account_email" {
  description = "GitHub Actions がなりすますデプロイ用サービスアカウントのメールアドレス。"
  value       = google_service_account.deployer.email
}

output "assets_bucket_name" {
  description = "アプリのファイルを置くバケット名。"
  value       = google_storage_bucket.assets.name
}

output "oauth_redirect_uri" {
  description = "Google Cloud コンソールの OAuth クライアントに登録する承認済みのリダイレクト URI。"
  value       = "${var.app_origin}/auth/callback"
}

output "custom_domain_dns_records" {
  description = "独自ドメインの DNS に登録するレコード（name・type・rrdata）。custom_domain が null のときと、割り当ての状態がまだ空のときは空のリスト。サブドメインなら CNAME で、name は親ドメインからの相対名。親ドメインそのものなら A / AAAA で、name の書き方（@ や空欄など）は DNS の事業者ごとに違う。"
  value       = try(google_cloud_run_domain_mapping.custom[0].status[0].resource_records, null) == null ? [] : google_cloud_run_domain_mapping.custom[0].status[0].resource_records
}
