# アプリケーション設計（ドラフト）

- 作成日: 2026-12-03
- 更新日: 2026-12-03（公開先を Firebase Hosting、データベースを Firestore に変更）
- ステータス: 承認済み（2026-12-03）
- 入力: `requirements.md`（承認済み。NFR3 は本設計に合わせて変更提案あり → 9 章）

## 1. 全体構成

```mermaid
flowchart LR
  U[ブラウザ<br/>PC / スマホ] -->|画面の読み込み| H[Firebase Hosting<br/>React アプリ]
  U -->|ログイン| AUTH[Firebase Authentication<br/>Google]
  U -->|フィードの読み出し| FS[(Cloud Firestore)]
  U -->|同期・取り込み・新着取得の依頼| F[Cloud Functions<br/>東京リージョン]
  F -->|登録チャンネル一覧<br/>過去動画の取り込み| YAPI[YouTube Data API]
  F -->|新着の取得| RSS[チャンネルごとの RSS]
  F <-->|保存・読み出し| FS
  SCH[Cloud Scheduler<br/>3時間ごと] -->|全チャンネルの新着取得| F
  U -->|動画再生| P[YouTube 埋め込みプレーヤー]
```

テキストでの説明: 画面は Firebase Hosting から配信する React アプリ。ログインは Firebase Authentication（Google）。YouTube API と RSS へのアクセス、トークンの保管は Cloud Functions（サーバー側）が行い、結果を Firestore に保存する。画面は Firestore から直接フィードを読み出す。3 時間ごとの定期実行で全チャンネルの新着も取得する。再生は YouTube の埋め込みプレーヤーで行う。

## 2. 技術選定（ADR）

### ADR-001: 公開先とアプリの構成

- **Context**: 利用者の指定により、公開先を Firebase Hosting にする。RSS の取得（ブラウザからは CORS で取得できない）、リフレッシュトークンの保管（NFR4）、定期実行にはサーバー側の処理が必要。
- **Decision**:
  - 画面は React（TypeScript, Vite）のシングルページアプリとして作り、Firebase Hosting で配信する。
  - サーバー側の処理は Cloud Functions（第 2 世代, Node.js, 東京リージョン `asia-northeast1`）で行う。
  - 定期実行は Cloud Scheduler で 3 時間ごとに Functions を呼ぶ。
  - Firebase の料金プランは **Blaze（従量課金）** にし、予算アラートを設定する。
- **Consequences**:
  - Cloud Functions と Cloud Scheduler を使うには Blaze プランが必須で、**クレジットカードの登録が必要**になる。無料枠（Functions 月 200 万回呼び出しなど）があり、利用者 3 人の規模では通常 0 円の見込み（4.5 参照）。
  - 予算アラートは通知だけで、自動で止まるわけではない。
  - 定期実行の間隔を自由に決められる（Vercel 案の 1 日 1 回より短くでき、RSS の取りこぼしが起きにくい）。
  - Firebase の 1 つのプロジェクト（＝Google Cloud プロジェクト）で、ログイン・DB・API の有効化・OAuth の設定をまとめて管理できる。
- **Alternatives Rejected**:
  - Next.js + Firebase App Hosting: Next.js をそのまま動かせるが、App Hosting も Blaze 必須で、構成が React + Functions より複雑になる。
  - Firebase Hosting だけ（サーバー処理なし, Spark プラン）: RSS が取得できず、トークンをブラウザに置くことになり NFR4 を満たせない。新着も API で取ることになり、上限（NFR3.1）を超える日が出る。
  - Vercel + Next.js（前回案）: 利用者の指定により不採用。
- **Security**: Google の OAuth クライアントシークレットとトークン暗号化キーは Secret Manager（Functions のシークレット機能）に置き、リポジトリには入れない。

### ADR-002: ログイン方式

- **Context**: アプリへのログインと、登録チャンネル同期のための YouTube 読み取り権限が必要（A1, FR1, FR2.2）。Firebase Authentication の Google ログインで得られる Google のアクセストークンは 1 時間で切れ、更新用のリフレッシュトークンは得られない。
- **Decision**:
  - アプリへのログインは Firebase Authentication（Google）。
  - YouTube の権限は、初回ログイン直後に Google の OAuth 認可（オフラインアクセス, 権限 `youtube.readonly`）を Functions 経由で行い、リフレッシュトークンを取得する。
  - リフレッシュトークンは暗号化して、ブラウザからは読めない Firestore のコレクション（セキュリティルールで全拒否）に保存する。
- **Consequences**:
  - 初回だけ、Google の同意画面が 2 回（ログインと YouTube の権限）表示される。
  - ブラウザの JavaScript から YouTube のトークンは読めない（NFR4）。
  - Google の同意画面は「本番環境」（未審査）で運用する（2026-12-03 確認）。リフレッシュトークンは 7 日で失効しないが、連携時に「未確認のアプリ」の警告が出る。権限が取り消された場合でも RSS による新着表示は続け、登録チャンネルの同期時だけ再認可を求める。
- **Alternatives Rejected**:
  - Firebase Authentication のアクセストークンをブラウザで使う: 1 時間で切れるうえ、トークンがブラウザに置かれ NFR4 を満たせない。
- **Security**: 要求する YouTube の権限は読み取り専用の `youtube.readonly` だけにする。

### ADR-003: データベースとフィードの読み出し方

- **Context**: 利用者の指定により、データベースを Cloud Firestore にする。Firestore の `in` 条件は 1 回の問い合わせで 30 個までしか指定できないため、登録 200 チャンネルの動画を 1 回の問い合わせでまとめて新しい順に取り出せない。
- **Decision**:
  - チャンネルと動画は利用者間で共有して保存する。
  - フィードは、登録チャンネルを 30 個ずつのグループに分けて問い合わせ（200 チャンネルなら 7 回）、結果を公開日時の新しい順に合わせて表示する。続きを読み込むときは、グループごとの読み出し位置から再開する。
- **Consequences**:
  - 動画を利用者ごとに複製しないので、書き込み回数と保存容量を抑えられる。
  - 1 ページ（30 件）の表示で最大約 210 回の読み取りが発生する（4.5 で無料枠内と確認）。
  - `channelId` と `publishedAt` の複合インデックスが必要。
- **Alternatives Rejected**:
  - 利用者ごとのフィードに動画を複製する: 読み出しは単純になるが、過去動画の取り込みで書き込みが利用者数倍（最大約 60 万回）に増え、保存容量も無料枠（1GiB）を超えるおそれがある。
- **Security**: セキュリティルールで、利用者は自分の登録情報だけを読み書きでき、チャンネルと動画は読み取りだけ許可する。書き込みは Functions（管理者権限）だけが行う。

## 3. データモデル（Firestore）

| コレクション | ドキュメント ID | 主な項目 | 読み書き |
|---|---|---|---|
| `users` | Firebase の uid | email, displayName, youtubeLinked, lastSyncedAt | 本人だけ読める。書き込みは Functions |
| `users/{uid}/subscriptions` | channelId | channelTitle, subscribedAt | 本人だけ読める。書き込みは Functions |
| `tokens` | uid | encryptedRefreshToken, updatedAt | ブラウザからは読み書き不可 |
| `channels` | channelId | title, thumbnailUrl, uploadsPlaylistId, backfillStatus, backfillCursor, lastRssCheckedAt | ログイン中の利用者は読める。書き込みは Functions |
| `videos` | videoId | channelId, title, thumbnailUrl, publishedAt | ログイン中の利用者は読める。書き込みは Functions |

- `videos` の title と thumbnailUrl は検索に使わないため、自動インデックスの対象から外して容量を節約する。
- ログアウトとデータ削除（FR6）では、本人の `users`・`subscriptions`・`tokens` と Firebase Authentication のアカウントを削除し、Google 側の権限も取り消す。誰も登録していないチャンネルとその動画も削除する。

## 4. 主要な処理

### 4.1 登録チャンネルの同期（FR1, FR2.2）

1. Functions が YouTube API で登録チャンネル一覧を取得する（50 件ごとに 1 ユニット）。
2. `users/{uid}/subscriptions` を最新の一覧に合わせる（追加・削除）。
3. 新しく追加されたチャンネルのうち、まだ取り込んでいないものを「取り込み待ち」にする。

実行タイミング: YouTube の権限を付けた直後と、利用者が更新操作をしたとき。

### 4.2 過去動画の取り込み（FR2.1）

1. 取り込み待ちのチャンネルを、1 回の処理につき一定量（例: 50 本 × 20 ページ）ずつ取り込む。
2. 途中まで進んだ位置は `backfillCursor` に保存し、次の処理で続きから再開する。
3. 画面は Firestore の `backfillStatus` を監視して進み具合を表示する。

理由: 1 回の処理を短く保ち、途中で失敗しても続きから再開できるようにするため。

### 4.3 新着の取得（FR5）

1. Functions が登録チャンネルの RSS を並列（同時 10 件程度）で取得し、新しい動画を `videos` に追加する。
2. RSS の 15 件がすべて未保存だった場合は、取りこぼしの可能性があるため、そのチャンネルだけ API で保存済みの動画が見つかるまでさかのぼって補完する。
3. 実行タイミング: アプリを開いたとき・更新操作をしたとき（自分の登録チャンネルのみ）と、3 時間ごとの定期実行（全チャンネル）。

画面は先に Firestore に保存済みのフィードを表示し、新着の取得は裏で行う（NFR2）。

### 4.4 YouTube API ユニットの見積もり（NFR3.1）

| 処理 | 想定 | 消費 |
|---|---|---|
| 初回取り込み | 3 人 × 200 チャンネル × 平均 500 本（共有なし最悪ケース） | 約 6,000 |
| 登録チャンネル同期 | 3 人 × 1 日 10 回 × 4 ユニット | 約 120 |
| 取りこぼし補完 | まれ | 数十 |
| **合計（最悪の日）** | | **約 6,200 / 10,000** |

### 4.5 Firebase の費用の見積もり（NFR3）

| 項目 | 想定 | 無料枠（1 日 / 1 か月） | 判定 |
|---|---|---|---|
| Firestore 書き込み | 初回取り込みの日: 最大約 30 万回。通常の日: 数百回 | 2 万回 / 日 | 初回取り込みの日だけ超える（超過分 約 28 万回で 0.5 ドル前後 ＝ 100 円以下の見込み） |
| Firestore 読み取り | 3 人 × 1 日 20 ページ × 約 210 回 ＝ 約 1.3 万回 | 5 万回 / 日 | 無料枠内 |
| Firestore 保存容量 | 動画 最大 30 万件 × 約 1KB ＝ 約 0.3GB | 1GiB | 無料枠内 |
| Cloud Functions 呼び出し | 1 日数百〜数千回 | 200 万回 / 月 | 無料枠内 |
| Cloud Scheduler | 1 ジョブ | 3 ジョブ / 月 | 無料枠内 |
| Firebase Hosting | 数 MB の配信 | 10GB / 月 | 無料枠内 |

単価と無料枠は 2026 年時点の情報に基づく。U1 着手時に最新の料金表で再確認する。

## 5. 画面構成

| 画面 | 内容 |
|---|---|
| ログイン | アプリの説明と「Google でログイン」ボタンだけ |
| YouTube 連携 | 初回だけ。YouTube の読み取り権限を付ける理由の説明と連携ボタン |
| フィード | 登録チャンネルの動画一覧（サムネイル・タイトル・チャンネル名・公開日時）。下にスクロールすると続きを読み込む。上部に更新ボタンと取り込み中の進み具合 |
| 再生 | 埋め込みプレーヤーとタイトル・チャンネル名。スマホは画面全体、PC は一覧の上に重ねて表示。閉じるとフィードの同じ位置に戻る |
| 設定 | ログアウト、データ削除 |

おすすめ・関連動画・コメント・トレンドを表示する場所は作らない（FR3）。

## 6. 開発の単位（Unit）

| Unit | 内容 | 対応する要件 | 依存 |
|---|---|---|---|
| U1 基盤 | React の雛形、Firebase プロジェクト設定、Hosting へのデプロイ、Functions の空の処理、空のフィード画面 | NFR1, NFR3, NFR4 | なし |
| U2 ログインとチャンネル同期 | Google ログイン、YouTube 連携、登録チャンネルの同期、ログアウト・データ削除、セキュリティルール | FR1, FR2.2, FR6 | U1 |
| U3 過去動画の取り込み | 小分けの取り込み処理と進み具合の表示 | FR2.1 | U2 |
| U4 フィードと再生 | グループ分け問い合わせによる一覧表示、ページ送り、再生画面 | FR2, FR3, FR4, NFR2 | U3 |
| U5 新着の取得 | RSS 取得、取りこぼし補完、3 時間ごとの定期実行 | FR5 | U4 |

U1 から順に 1 つずつ作り、Unit ごとに動作確認とコミットをする。

## 7. 事前に必要な準備（あなたの作業）

1. Firebase プロジェクトを作成し、Blaze プランに切り替える（クレジットカード登録）。予算アラート（例: 月 500 円）を設定する。手順は U1 で案内する。
2. 同じプロジェクトで YouTube Data API v3 を有効にし、OAuth の同意画面とクライアント ID を作成する（手順は U2 で案内）。
3. Node.js: インストール済み（v24.13.0 を確認済み）。Firebase CLI は U1 でインストールする。

## 8. 補足

- 各サービスの無料枠や制限の数値は 2026 年時点の情報に基づく。変更されることがあるため、U1 着手時に再確認する。

## 9. 要件への影響（承認が必要）

| 要件 | 変更前 | 変更後（提案） | 理由 |
|---|---|---|---|
| NFR3 | 利用者 3 人以下で、月額費用 0 円（各サービスの無料枠内）で運用できる | 利用者 3 人以下で、通常の月は費用 0 円で運用できる。過去動画の初回取り込みを行う月でも 100 円以下に収まる。予算アラートを設定する | Firebase Hosting と Firestore を使う構成では Blaze（従量課金）プランが必須になり、初回取り込みの日だけ Firestore の書き込みが無料枠を超えるため |
