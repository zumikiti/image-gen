---
name: image-gen
description: このリポジトリ(image-gen)のローカル画像生成アプリを、CLI または pi ツールから使う。ローカル LLM(gemma / muse / qwen / qwen3.8)でプロンプトを整え、mflux / OpenAI で画像を焚き、ギャラリーやタイトルを扱う。画像を生成したいとき、プロンプトを整えたいとき、どのモデルで整えたかを確かめたいときに使う。
---

# image-gen — 画像生成アプリをエージェントから使う

リポジトリ直下で使う。`.env` にローカル LLM と mflux の端点が要る(詳細は `README.md`)。このリポジトリで pi を起動していれば、`.pi/extensions/image-gen.ts` が同じ処理をツールとして公開しておる。

## まずツールを選ぶ

| したいこと                     | 使うもの                                             |
| ------------------------------ | ---------------------------------------------------- |
| 画像を 1 枚作って貯める        | `generate_image`(pi ツール)/ `npm run gen -- image`  |
| プロンプトだけ整える           | `cleanse_prompt`(pi ツール)/ `npm run gen -- prompt` |
| 保存済み画像のタイトルを変える | `set_image_title`(pi ツール)/ `npm run gen -- title` |

pi ツールが使えるならそちらを優先する(引数の検証と保存まで面倒を見る)。

## ローカル LLM のモデルは 4 つ

整え(cleanse)に使うモデルを選べる。pi ツールでは `llm_model`、CLI では `--llm-model`。

| id        | サーバのモデル                     | 向き                      |
| --------- | ---------------------------------- | ------------------------- |
| `gemma`   | `gemma-4-31b-it-4bit`              | 既定。迷ったらこれ        |
| `muse`    | `Muse-Glimmer-30B-4bit`            | vision 対応。参考画像あり |
| `qwen`    | `Qwen3-30B-A3B-Instruct-2507-4bit` | MoE 30B。長めの指示向き   |
| `qwen3.8` | `Qwen3.8-27B-4bit`                 | vision 対応 27B           |

```bash
npm run gen -- prompt "赤い船" --llm-model qwen
npm run gen -- image "赤い船" --cleanse --llm-model muse --title "夕暮れの港"
```

- 参考画像を vision で見せたいなら `muse` か `qwen3.8` を選ぶ(それ以外は絵を見ずに書き直す)
- 整えて焚いた画像には、使ったモデルが `LLMモデル` として記録され、ギャラリーの詳細で確認できる
- モデルの品揃えは `src/lib/llmModels.ts` の定義 1 つで増やせる。サーバの `/v1/models` の id と結ぶこと

## CLI の全体

```bash
npm run gen -- contexts                                   # コンテキスト一覧
npm run gen -- prompt "<本文>" [--context <id|名前>] [--llm-model <id>]
npm run gen -- image "<本文>" [--cleanse] [--context <id|名前>] [--llm-model <id>] \
  [--title "<タイトル>"] [--model mflux] [--size 1024x1024] [--quality auto]
npm run gen -- title <id> "<タイトル>"                     # --clear で解除
```

結果は JSON を stdout、進捗とエラーを stderr に出す。終了コードは失敗 1、使い方の誤り 2。

## 焚き場の作法(ここを外すと待たされる)

- 画面の生成は「仕込み → 投入 → 焚く」の順じゃ。CLI の `image` はその場で焚くゆえ、画面で焚いておると待つ
- 焚き場は **一度に一つだけ**。画像(mflux)・動画(ComfyUI)・整え(ローカル LLM)が同じ Mac のメモリを争う
- 整えを頼んだ仕込みは、済むまで投入も「直す」もできぬ
- 20 枚の大判は RAM と時間を食う。1 枚ずつ確かめてから増やす

## 気をつけること

- 認証は無い。localhost / 信頼できる LAN に留める
- 画像は `data/` に貯まる(DB と PNG)。バックアップは `data/` ごと控える
- 動画は別の仕組みじゃ。ComfyUI と H3 の手順は `comfyui-h3-video` / `h3-prompt-writing` のスキルを見る
