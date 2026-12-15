# 最小インスタンスを 0 にしているため、間隔が空くと最初のアクセスが起動待ちで遅くなる。
# 5 分おきに死活確認のエンドポイントを叩き、インスタンスが温まった状態を保ちやすくする。
# このエンドポイントは認証なしで公開されており、データベースや LLM には触れないので、
# 専用のサービスアカウントや認証ヘッダーは使わない。
# 失敗時の再試行は既定のまま（しない）。
resource "google_cloud_scheduler_job" "warmup" {
  name             = "${local.service_name}-warmup"
  region           = var.region
  description      = "Cloud Run のウォームアップ"
  schedule         = "*/5 * * * *"
  time_zone        = "Asia/Tokyo"
  attempt_deadline = "30s"

  http_target {
    http_method = "GET"
    uri         = "${google_cloud_run_v2_service.app.uri}/api/health"
  }

  depends_on = [google_project_service.this]
}
