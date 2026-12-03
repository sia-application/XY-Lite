# U2 ログインとチャンネル同期 実装計画

- 作成日: 2026-12-03
- ステータス: 完了（2026-12-03）
- 入力: `../01-inception/application-design.md`（承認済み）、U1（完了）
- 対応する要件: FR1, FR2.2, FR6, NFR4

## 1. ゴール

- Google アカウントで XY Lite にログインできる
- YouTube の読み取り権限を連携し、自分の登録チャンネル一覧がアプリに表示される（件数が YouTube 上と一致する）
- 更新操作で登録チャンネルを同期し直せる（YouTube 側で追加・解除したチャンネルが反映される）
- ログアウトできる。また、アカウントとアプリ内のデータを削除できる
- YouTube のトークンはサーバー側に暗号化して保存され、ブラウザからは読めない

フィードの動画表示は U3〜U4 で作る。U2 のフィード画面には、取り込んだ登録チャンネルの一覧を表示する。

## 2. 処理の流れ

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant A as Firebase Authentication
  participant F as Cloud Functions
  participant G as Google OAuth
  participant Y as YouTube Data API
  participant D as Firestore

  B->>A: Google でログイン（ポップアップ）
  B->>F: startYoutubeLink（連携開始）
  F->>D: 使い捨ての state を保存（10 分で失効）
  F-->>B: Google の認可 URL
  B->>G: 認可画面へ移動・同意
  G->>F: /api/oauth/callback に code と state
  F->>D: state を確認して削除
  F->>G: code をトークンに交換
  F->>D: リフレッシュトークンを暗号化して保存
  F->>Y: 登録チャンネル一覧を取得
  F->>D: subscriptions と channels を保存
  F-->>B: アプリのトップへ戻す
  B->>D: 自分の登録チャンネル一覧を読む
```

テキストでの説明: ログイン後、YouTube 連携ボタンでサーバーが Google の認可 URL を発行する。同意後、Google はサーバーの受け口に戻り、サーバーがトークンを受け取って暗号化保存し、そのまま登録チャンネルを同期する。画面は Firestore から自分の登録チャンネル一覧を読む。

## 3. 作る・変えるファイル

### 画面（web/）

| ファイル | 内容 |
|---|---|
| `src/firebase.ts` | Firebase 初期化。ローカルではエミュレーターに接続 |
| `src/auth.tsx` | ログイン状態の管理（ログイン・ログアウト） |
| `src/backend.ts` | サーバー処理の呼び出し（連携開始・同期・データ削除） |
| `src/screens/LoginScreen.tsx` | ログイン画面 |
| `src/screens/LinkYoutubeScreen.tsx` | YouTube 連携画面（権限を求める理由の説明と連携ボタン） |
| `src/screens/FeedScreen.tsx` | U2 では登録チャンネル一覧と更新ボタン |
| `src/screens/SettingsScreen.tsx` | ログアウト、アカウントとデータの削除（確認つき） |
| `src/App.tsx` | ログイン状態と連携状態で画面を切り替える |
| `.env.example` | Firebase の公開設定値の記入例 |

### サーバー（functions/）

| ファイル | 内容 |
|---|---|
| `src/config.ts` | クライアント ID・シークレット・暗号化キーの読み込み（シークレットは Secret Manager） |
| `src/crypto.ts` | リフレッシュトークンの暗号化・復号（AES-256-GCM） |
| `src/oauth.ts` | 認可 URL の作成、state の発行と検証、code の交換、トークンの取り消し |
| `src/youtube.ts` | 登録チャンネル一覧の取得（50 件ずつページ送り） |
| `src/sync.ts` | 登録チャンネルの差分（追加・解除）を計算して Firestore に反映 |
| `src/deleteUser.ts` | 利用者データの削除（誰も登録していないチャンネルの削除を含む） |
| `src/index.ts` | `startYoutubeLink` `syncSubscriptions` `deleteMyData`（呼び出し型）と `oauthCallback`（HTTP）を追加 |

### 設定

| ファイル | 内容 |
|---|---|
| `firestore.rules` | 本人は自分の `users` と `subscriptions` だけ読める。`channels` と `videos` はログイン中なら読める。`tokens` と `oauthStates` はブラウザから一切読み書き不可。ブラウザからの書き込みはすべて不可 |
| `firebase.json` | `/api/oauth/callback` を `oauthCallback` に転送。エミュレーター設定 |

## 4. データの扱い

| コレクション | U2 で保存する内容 |
|---|---|
| `users/{uid}` | email, displayName, youtubeLinked, lastSyncedAt |
| `users/{uid}/subscriptions/{channelId}` | channelTitle, thumbnailUrl, subscribedAt |
| `channels/{channelId}` | title, thumbnailUrl, uploadsPlaylistId, subscriberCount（XY Lite 内の登録人数）, backfillStatus = `pending` |
| `tokens/{uid}` | encryptedRefreshToken, updatedAt |
| `oauthStates/{state}` | uid, expiresAt（10 分） |

- チャンネルの `subscriberCount` が 0 になったら、そのチャンネルとその動画を削除する（データ削除時と同期時）。
- `backfillStatus = pending` のチャンネルは、U3 で過去動画を取り込む対象になる。

## 5. エラー時の動き

| 状況 | 動き |
|---|---|
| YouTube 連携の同意画面でキャンセルされた | 連携画面に戻り「連携がキャンセルされました」と表示 |
| state が無効・期限切れ | 連携画面に戻り「もう一度お試しください」と表示。トークンは保存しない |
| リフレッシュトークンが失効していた（Google の「テスト」状態で 7 日経過など） | `youtubeLinked` を false にし、画面で再連携を求める。保存済みのチャンネル一覧はそのまま表示 |
| YouTube API の上限超過・一時的なエラー | 同期を中止して「時間をおいて再度お試しください」と表示。保存済みのデータは変更しない |

## 6. テスト

| 対象 | 内容 |
|---|---|
| crypto | 暗号化→復号で元に戻る／改ざんされたデータは復号に失敗する／キーが違うと失敗する |
| oauth | 認可 URL に必要なパラメータ（offline, youtube.readonly, state）が入る／期限切れ・別人の state を拒否する／code 交換の失敗を扱う |
| youtube | 複数ページの登録チャンネルをすべて取得する／API エラー時に例外を投げる／401 を「再連携が必要」として扱う |
| sync | 追加・解除・変化なしの差分計算／登録人数の増減 |
| deleteUser | 本人のデータと、誰も登録していないチャンネルだけを消す |
| セキュリティルール | 他人の `users` を読めない／`tokens` を本人でも読めない／ブラウザから書き込めない（エミュレーターで実行） |
| 画面 | ログイン前・連携前・連携後で正しい画面が出る／同期エラー時のメッセージ／削除の確認ダイアログ |

- 行カバレッジ 80% 以上（MVP の基準）を維持する。

## 7. あなたにお願いする準備

U2 のコード作成と並行して進められる。手順は承認後に 1 つずつ案内する。

| # | 作業 | 理由 |
|---|---|---|
| 1 | Java（Temurin 21）のインストール | ログインと Firestore のエミュレーターに必要 |
| 2 | Google Cloud で YouTube Data API v3 を有効化 | 登録チャンネル一覧の取得 |
| 3 | OAuth 同意画面に YouTube 読み取り権限（`youtube.readonly`）を追加 | YouTube の権限を求めるため |
| 4 | OAuth クライアント ID（ウェブアプリ）の作成と、戻り先 URL の登録 | 認可後の戻り先: `https://xy-lite.web.app/api/oauth/callback` と `http://127.0.0.1:5002/api/oauth/callback` |
| 5 | Firebase Authentication で Google ログインを有効化 | アプリへのログイン |
| 6 | クライアントシークレットと暗号化キーを Secret Manager に登録（あなたのターミナルで実行） | 秘密情報を私やリポジトリに渡さないため |

Firebase の Web アプリ登録と公開設定値の取得は、私が CLI で行う。

## 8. 注意点

- 2026-12-03 確認: Google の同意画面の公開ステータスは「本番環境」になっていた（Firebase で Google ログインを有効にしたときの設定）。このまま使う。
  - 利点: リフレッシュトークンが 7 日で失効しない。テストユーザーの登録も不要。
  - 制約: Google の審査を受けていないため、YouTube 連携時に「Google はこのアプリを確認していません」という警告が出る（「詳細」→「XY Lite に移動」で進める）。未審査のまま使える利用者は 100 人まで（今回は 3 人以下なので問題ない）。
- 1 つの Google アカウントに複数の YouTube チャンネル（ブランドアカウント）がある場合、連携時に Google の画面でどのチャンネルの登録一覧を使うか選ぶことになる。

## 9. 完了の条件

- 6 章のテストがすべて成功する
- エミュレーターで、ログイン → YouTube 連携 → 登録チャンネル一覧の表示 → 更新 → ログアウト → 削除が通る
- 本番（https://xy-lite.web.app）で、あなたのアカウントの登録チャンネル数が YouTube 上と一致する

## 10. 結果（2026-12-03）

| 確認 | 結果 |
|---|---|
| 型チェック（`npm run typecheck`） | 成功 |
| テスト（`npm test`） | functions 51 件（Firestore / Authentication エミュレーターを使う連携・削除・セキュリティルールのテストを含む）・web 21 件すべて成功。行カバレッジは functions 87.7%、web 100% |
| エミュレーターでの通し確認（利用者） | ログイン → YouTube 連携 → 登録チャンネル一覧 → 更新 → ログアウト → 削除がすべて通った |
| 本番の基本確認 | ページ 200、`/api/health` 200、`/api/oauth/callback` に不正なアクセス → `?link=invalid` に戻す、未ログインで同期を呼ぶ → 401 |
| 本番での連携（利用者・スマホ） | 本物の Google アカウントで YouTube と連携できた。連携後のサーバー記録にエラーなし |
| 本番依存の脆弱性（`npm audit --omit=dev`） | 4 件（high）。すべて画面側 Firebase SDK の中にある古い `@grpc/grpc-js`。これは Node.js 上で動くときだけ使われ、ブラウザ向けの公開ファイルには含まれないことを確認したため、影響なしと判断。サーバー側は修正済みの 1.14.7 を使う |

### 計画からの変更

- 画面側の Firebase の呼び出しは `src/auth.tsx` と `src/backend.ts` に分けず、`src/services.ts`（画面から使う機能の型とメッセージ）と `src/firebaseServices.ts`（Firebase SDK での実装）にまとめた。テストで偽物に差し替えやすくするため。
- 画面側の Firebase の公開設定値は `.env.example` ではなく、`web/.env.production`（本番）と `web/.env.development`（エミュレーター）として保存した。どちらも公開してよい値。
- サーバー側の公開設定値（クライアント ID、戻り先のアドレス）は `functions/.env.xy-lite` と `functions/.env.demo-xy-lite` に保存した。シークレットは Secret Manager（本番）と `functions/.secret.local`（エミュレーター、Git に含めない）に置く。
- エミュレーターのテストは同じデータベースを各テスト前に空にするため、テストファイルを並列に実行しない設定にした（`functions/vitest.config.ts`）。
- U1 の画面にあった「サーバー: 接続OK」の表示（`web/src/api.ts`）は、U2 の画面に置き換えたため削除した。`/api/health` 自体は残している。

### 本番公開で起きたこと

- 最初の本番連携は、Google でのトークン交換が 401 で失敗した。本番に登録したクライアントシークレットが、エミュレーターで使った値と違っていたためと判断し、利用者が `functions/.secret.local` の値を Secret Manager に登録し直した。関数を再公開した後は連携できた。
