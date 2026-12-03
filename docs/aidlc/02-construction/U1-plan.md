# U1 基盤 実装計画

- 作成日: 2026-12-03
- ステータス: 完了（2026-12-03）
- 入力: `../01-inception/application-design.md`（承認済み）
- 対応する要件: NFR1, NFR3, NFR4

## 1. ゴール

XY Lite の「骨組み」を作り、ローカル（Firebase エミュレーター）で次のことが確認できる状態にする。

- 空のフィード画面が PC とスマホの画面幅で崩れずに表示される
- 画面から Cloud Functions の動作確認用の処理を呼び出し、応答が表示される
- テストが自動で実行され、すべて成功する

本番（Firebase）へのデプロイは、あなたが Firebase プロジェクトを作成した後に行う（4 章）。

## 2. 作るファイル

```text
XY Lite/
├── package.json              # npm ワークスペース（web と functions をまとめる）、共通スクリプト
├── firebase.json             # Hosting / Functions / Firestore / エミュレーターの設定
├── firestore.rules           # 当面すべて拒否（U2 で本番用に書き換え）
├── firestore.indexes.json    # 空（U4 で複合インデックスを追加）
├── .github/workflows/ci.yml  # GitHub へのプッシュ時に型チェック・テストを実行
├── web/                      # 画面（React + TypeScript + Vite）
│   ├── index.html
│   ├── src/main.tsx
│   ├── src/App.tsx           # ヘッダーと空のフィード
│   ├── src/firebase.ts       # Firebase 初期化（ローカルではエミュレーターに接続）
│   ├── src/App.test.tsx
│   └── .env.example          # Firebase の公開設定値の記入例
└── functions/                # サーバー側（Cloud Functions 第 2 世代, 東京リージョン）
    ├── src/index.ts          # 動作確認用の health 処理
    └── src/index.test.ts
```

## 3. 使う主なライブラリ（2026-12-03 時点の最新版）

| 用途 | ライブラリ | バージョン |
|---|---|---|
| 画面 | react / vite / @vitejs/plugin-react | 19.3 / 8.4 / 6.3 |
| 言語 | typescript | 7.0 |
| Firebase（画面側） | firebase | 13.4 |
| Firebase（サーバー側） | firebase-functions / firebase-admin | 7.4 / 14.5 |
| Firebase CLI | firebase-tools（プロジェクト内にインストール） | 15.38 |
| テスト | vitest / @testing-library/react | 5.1 / 16.3 |

## 4. 進め方

| # | 作業 | 担当 |
|---|---|---|
| 1 | 2 章のファイルを作成し、依存ライブラリをインストール | 私 |
| 2 | 型チェック・テストを実行して成功を確認 | 私 |
| 3 | エミュレーターで起動し、画面表示と health 処理の応答を確認 | 私 |
| 4 | 確認手順をまとめ、あなたにブラウザで見てもらう | 私 → あなた |
| 5 | git にコミット（ブランチ `main` に直接。AI-DLC の設定ファイルと docs も含める） | 私 |
| 6 | Firebase プロジェクト作成・Blaze プラン・予算アラート設定 | あなた（手順を案内） |
| 7 | 本番へデプロイして、公開 URL で表示確認 | 私とあなた |

6〜7 は U2 の前までに行えばよく、U1 のコード作成とは並行して進められる。

## 5. テスト

- web: App が「XY Lite」の見出しと空のフィード表示を描画すること、health 処理の応答待ち・成功・失敗の 3 通りの表示（正常系 1 + 異常系 2）。
- functions: health 処理が `{ ok: true }` を返すこと、GET 以外の要求を拒否すること、想定外のエラー時に 500 を返すこと。
- カバレッジの目標は 80% 以上（MVP の基準）。

## 6. 完了の条件

- `npm test` がすべて成功する
- エミュレーター上で画面と health 処理が動き、画面幅 360px と 1280px で横スクロールが出ない
- 秘密情報がリポジトリに含まれていない（`.env` は `.gitignore` 対象。Firebase プロジェクト ID を書く `.firebaserc` は手順 6 の後に作成する）

## 7. 結果（2026-12-03）

| 確認 | 結果 |
|---|---|
| 型チェック（`npm run typecheck`） | 成功 |
| テスト（`npm test`） | web 7 件・functions 5 件すべて成功。行カバレッジ 100% |
| health 処理（エミュレーター） | GET → 200 `{ ok: true }`、POST → 405 |
| 画面幅 360px / 1280px | 崩れ・横スクロールなし |
| 本番依存の脆弱性（`npm audit --omit=dev`） | 0 件 |
| 利用者による画面確認 | 「サーバー: 接続OK」の表示を確認済み |

### 計画からの変更

- `web/src/firebase.ts` と `web/.env.example` は U2 で作成する（U1 では未使用のため）。
- Java が未インストールのため、Firestore / Authentication のエミュレーターは未使用。U2 の前に Java をインストールする。

### 本番公開（2026-12-03）

- Firebase プロジェクト: `xy-lite`（Blaze、Firestore は `asia-northeast1`）
- 公開 URL: https://xy-lite.web.app （`/api/health` → 200 `{ ok: true }` を確認）
- Functions のコンテナイメージは 1 日で自動削除する設定にした（`firebase functions:artifacts:setpolicy`）。保管費用を抑えるため。
