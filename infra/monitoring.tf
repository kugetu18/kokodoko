# 監視アラート。知らせるのは「サイトが止まっている」と「チャットの 1 日の上限を超えた質問が来た」の 2 つだけにする。
# alert_email が null のときは何も作らない。サイトの停止は独自ドメインを外側から確かめるため、
# custom_domain が null のときは稼働時間チェックと停止のアラートも作らない。

resource "google_monitoring_notification_channel" "email" {
  count = var.alert_email == null ? 0 : 1

  display_name = "kokodoko アラート通知先"
  type         = "email"

  labels = {
    email_address = var.alert_email
  }

  depends_on = [google_project_service.this]
}

# 利用者と同じ独自ドメインの死活確認のエンドポイントを 5 分おきに確かめる。
# このエンドポイントはデータベースや LLM には触れないので、確認のたびの費用は増えない。
resource "google_monitoring_uptime_check_config" "site" {
  count = var.alert_email == null || var.custom_domain == null ? 0 : 1

  display_name = "${local.service_name}-health"
  period       = "300s"
  timeout      = "30s"

  # 確認する拠点は 3 つ以上指定する必要がある。
  selected_regions = ["ASIA_PACIFIC", "EUROPE", "USA_OREGON"]

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = var.custom_domain
    }
  }

  http_check {
    path           = "/api/health"
    port           = 443
    use_ssl        = true
    validate_ssl   = true
    request_method = "GET"

    accepted_response_status_codes {
      status_value = 200
    }
  }

  # 200 を返していても中身が別のページなら失敗にするため、応答の本文も確かめる。
  content_matchers {
    content = "\"status\":\"ok\""
    matcher = "CONTAINS_STRING"
  }

  depends_on = [google_project_service.this]
}

resource "google_monitoring_alert_policy" "site_down" {
  count = var.alert_email == null || var.custom_domain == null ? 0 : 1

  display_name          = "kokodoko サイト停止"
  combiner              = "OR"
  severity              = "CRITICAL"
  notification_channels = [google_monitoring_notification_channel.email[0].name]

  # 復旧したときにもメールで知らせるため、既定に頼らず、発生と復旧の両方の通知を明記する。
  alert_strategy {
    notification_prompts = ["OPENED", "CLOSED"]
  }

  conditions {
    display_name = "2 拠点以上で稼働時間チェックが失敗"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\"",
        "metric.label.check_id=\"${google_monitoring_uptime_check_config.site[0].uptime_check_id}\"",
        "resource.type=\"uptime_url\"",
      ])

      # 拠点ごとの直近の結果を取り、失敗している拠点の数を数える。
      aggregations {
        alignment_period     = "1200s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.*"]
      }

      # 1 拠点だけの失敗は経路の不調のことがあるので、3 拠点中 2 拠点以上で知らせる。
      # 確認は 5 分おきなので、10 分続くことを条件にすると、1 巡だけの失敗では鳴らない。
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "600s"

      trigger {
        count = 1
      }
    }
  }

  documentation {
    mime_type = "text/markdown"
    content   = <<-EOT
      次の順に確かめる。

      1. Cloud Run のログ
      2. 直近のデプロイ
      3. Cloud Run の URL（run.app）側の `/api/health`。こちらが応答するなら、原因は独自ドメイン側にある
      4. 独自ドメインの DNS と証明書
    EOT
  }

  depends_on = [google_project_service.this]
}

# 上限を超えた質問が来たときにアプリが出すログで知らせる。
# 独自ドメインには依存しないので、custom_domain が null でも作る。
resource "google_monitoring_alert_policy" "chat_daily_limit" {
  count = var.alert_email == null ? 0 : 1

  display_name          = "kokodoko チャットの1日の上限超え"
  combiner              = "OR"
  severity              = "WARNING"
  notification_channels = [google_monitoring_notification_channel.email[0].name]

  conditions {
    display_name = "1日の上限を超えた質問のログ"

    condition_matched_log {
      filter = join(" AND ", [
        "resource.type=\"cloud_run_revision\"",
        "resource.labels.service_name=\"${local.service_name}\"",
        "jsonPayload.event=\"chat.rate_limited\"",
        "jsonPayload.scope=\"global_daily\"",
      ])
    }
  }

  # 上限を超えた後は質問のたびにログが出るため、通知は 1 時間に 1 回までにする。
  # ログが 1 日出なければ、インシデントは自動で閉じる。
  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
    auto_close = "86400s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = <<-EOT
      管理画面の `/admin/chat` で受付数を確かめる。想定外の増え方なら、チャットをオフにする。
    EOT
  }

  depends_on = [google_project_service.this]
}
