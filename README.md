# Daily Tech Brief（完全無料・AI / IT / セキュリティ日刊ニュース）

**月額 0円・クレカ登録不要**で、AI・IT・セキュリティの国内外の主要一次ソースを毎日 1 回自動巡回し、**Gemini API 無料枠**で日本語要約して **GitHub Pages** に新聞風の Web ページとして自動公開するプロジェクトです。

## 特徴
- **完全無料構成**: GitHub Actions（定時実行）＋ GitHub Pages（配信）＋ Gemini API 無料枠（`gemini-helium` / `gemini-3.5-flash-lite` 自動フォールバック）＋ Python 標準ライブラリのみ（外部依存パッケージ 0）。
- **日英ハイブリッド収集**: OpenAI / Google AI / Hugging Face / ITmedia AI+ / Zenn / Publickey / Cloudflare / GitHub / Hacker News / GIGAZINE / JPCERT/CC / IPA / The Hacker News / BleepingComputer / Krebs on Security の 15 ソースを並列収集。
- **読みやすい紙面 UI**: 「本日のハイライト（3点）」＋カテゴリタブ（すべて / AI / IT・開発 / セキュリティ）＋キーワード検索＋未読フィルタ＋過去アーカイブ切替＋ダークモード＋RSS 出力（`feed.xml`）。
- **セキュリティ設計**: 厳格 CSP（インライン JS/CSS なし）、`innerHTML` 不使用、URL スキーム検証（`http`/`https` のみ）、XML の DOCTYPE/ENTITY 拒否、API キー非ハードコード。

---

## 5分で公開する手順（GitHub Pages）

1. **GitHub に新規リポジトリを作成して push**
   - リポジトリ名は自由（例: `daily-tech-brief`）。
   - ※ GitHub Pages を無料で使うには **Public リポジトリ** にしてください（公開されるのはニュースの日本語要約と静的なサイトのみ。API キーは Secrets に隔離されます）。
   ```bash
   git init
   git add .
   git commit -m "feat: initial daily tech brief"
   git branch -M main
   git remote add origin https://github.com/<あなたのユーザー名>/daily-tech-brief.git
   git push -u origin main
   ```

2. **Gemini API キーを無料取得（クレカ不要）**
   - [Google AI Studio](https://aistudio.google.com/apikey) で API キーを作成します（Free Tier のままで OK）。
   - 1 日の呼び出しは合計 4 回（3 カテゴリ並列要約＋全体ハイライト 1 回）のみのため、無料枠に十分収まります。

3. **GitHub リポジトリに Secret を登録**
   - リポジトリの **Settings → Secrets and variables → Actions → New repository secret**
   - Name: `GEMINI_API_KEY`
   - Secret: 手順 2 で取得した API キー

4. **GitHub Pages を有効化**
   - リポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** に変更。

5. **初回実行（手動トリガー）**
   - **Actions → Daily Tech Brief → Run workflow** をクリック。
   - 数十秒で完了し、`https://<あなたのユーザー名>.github.io/<リポジトリ名>/` が開けるようになります。
   - 以降は毎日 **朝 7:00（JST）** に自動更新されます（時刻変更は `.github/workflows/daily-brief.yml` の `cron` を編集）。

---

## ニュースソースの追加・変更
`config/sources.json` の `sources` 配列に RSS / Atom / RDF の HTTPS URL を追加・削除するだけでカスタマイズできます。

## ローカル実行・確認
```bash
# テスト実行
python3 -m unittest discover -s tests -v

# AI要約なしでローカル収集テスト
python3 scripts/collect_and_build.py --no-ai

# GEMINI_API_KEY を設定して日本語要約つきで実行
GEMINI_API_KEY="your-key" python3 scripts/collect_and_build.py --ignore-seen

# ローカル確認（127.0.0.1 限定）
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```
