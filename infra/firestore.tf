# アプリのデータの保存先（既定データベース、Native モード）。
# データを失うと戻せないため、Terraform 側（PREVENT）と GCP 側（削除保護）の両方で削除を止める。
# 本当に消すときは deletion_policy を DELETE、delete_protection_state を DELETE_PROTECTION_DISABLED にして
# apply してから destroy する。
resource "google_firestore_database" "default" {
  name        = "(default)"
  location_id = var.region
  type        = "FIRESTORE_NATIVE"

  delete_protection_state = "DELETE_PROTECTION_ENABLED"
  deletion_policy         = "PREVENT"

  depends_on = [google_project_service.this]
}

# ナレッジ検索用のコレクションの埋め込みベクトルと本文は、どのクエリでも絞り込みに使わないため、
# この 2 つのフィールドだけ単一フィールドの自動インデックスを外す。
# 空の index_config がインデックスなしを意味する（ブロックを省くと既定のインデックスに戻る）。
resource "google_firestore_field" "knowledge_index_embedding_vector" {
  database   = google_firestore_database.default.name
  collection = "knowledgeIndex"
  field      = "embedding.vector"

  index_config {}
}

resource "google_firestore_field" "knowledge_index_text" {
  database   = google_firestore_database.default.name
  collection = "knowledgeIndex"
  field      = "text"

  index_config {}
}

# 来館者ごとの 1 日の質問回数の記録（visitorUsage）は、日付が変わると不要になる。
# expireAt を過ぎた文書を Firestore が自動で削除して、保存量をおさえる。
# アプリの判定は expireAt を使わないため、削除が遅れても動作は変わらない。
# また、この項目では絞り込みも並べ替えもしないので、単一フィールドの自動インデックスは外す
# （TTL の削除はインデックスなしでも動く）。
resource "google_firestore_field" "visitor_usage_expire_at" {
  database   = google_firestore_database.default.name
  collection = "visitorUsage"
  field      = "expireAt"

  ttl_config {}

  index_config {}
}
