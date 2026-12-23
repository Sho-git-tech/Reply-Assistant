# Reply Assistant スマホ版

サーバー不要で、iPhone内だけで動くBluesky用のWebアプリです。データはiPhone内（IndexedDB）に保存し、通信相手はBlueskyだけです。

## 公開（GitHub Pages）
1. GitHubで新しいリポジトリを作る（無料プランではPublicが必要）
2. このフォルダの中身をアップロードする
3. Settings → Pages → Branch を `main` / `(root)` にして保存する
4. 表示されたURL（https://ユーザー名.github.io/リポジトリ名/）をiPhoneのSafariで開く

**書き出したデータ（.json）は絶対にアップロードしないこと。** ログが公開されてしまいます。

## iPhoneでの準備
1. Safariで開き、共有 → ホーム画面に追加。以降は必ずホーム画面のアイコンから開く（Safariとはデータが別になるため）
2. 設定 → スマホ専用のアプリパスワードでログインする
3. PC版の右上の📱で書き出したファイルをiCloud Driveなどに置き、設定 → ファイルを読み込む

## PC版との関係
- いいね・返信済みは、両方がBluesky上の記録を見て反映する（直近14日の未対応分）
- 既読、テンプレート、呼び名は自動では共有されない。再度ファイルを読み込むと、更新日時の新しい方が残る

## 変更して公開し直すとき
`sw.js` の `VERSION` の番号を上げる。上げないとiPhone側が更新されません。

## テスト
`node --test tests/lib.test.mjs`
