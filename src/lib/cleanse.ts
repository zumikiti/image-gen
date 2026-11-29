import { completeChat, type ChatMessage } from "./llm";
import { H3_ANCHOR_LINE } from "./h3Prompt";

/**
 * プロンプト調整(cleanse): ユーザーの画像説明を、ローカル LLM に
 * 「画像生成向けに書き直させる」層。システム指示は固定(管理対象外)で、
 * コンテキストは生成フォームで選択されたテンプレート本文を添える。
 */

/**
 * 画像生成向けにプロンプトを整える共通システム指示。
 * 各家で書き直すと挙動がブレるため、ここに固定して置く(Open/Closed)。
 */
export const CLEANSE_SYSTEM_PROMPT = [
  "あなたは画像生成モデル向けのプロンプトを整える専門家です。",
  "ユーザーが入力した画像の説明を、画像生成モデルがより正確で高品質な画像を作れるように書き直してください。",
  "被写体・構図・画風・色・光・背景・雰囲気などの具体的な描写を補い、曖昧さを取り除きます。",
  "ユーザーの元の意図を絶対に変えず、勝手に新しい題材を足さないこと。入力と同じ言語で書くこと。",
  "出力は書き直したプロンプト本文のみ。前置き・解説・引用符・箇条書きは一切付けないこと。",
].join("\n");

/** コンテキストを添えるための前置き。書き直し対象でないことを明示する */
const CONTEXT_PREAMBLE =
  "以下は本プロンプトの前提コンテキスト(参照用)です。背景として扱い、これ自体を書き直さないでください:\n\n";

/**
 * ローカル LLM に「コンテキスト(あれば)+ユーザープロンプト」を渡し、
 * 画像生成向けに練り直した文面を返す。
 */
export async function cleansePrompt(
  userPrompt: string,
  context?: string,
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: "system", content: CLEANSE_SYSTEM_PROMPT },
  ];
  if (context && context.trim() !== "") {
    messages.push({ role: "user", content: CONTEXT_PREAMBLE + context });
  }
  messages.push({ role: "user", content: userPrompt });
  return completeChat(messages);
}

/**
 * 動画(H3)向けの調整に使う共通システム指示。
 * 画像用とは型がまったく違うゆえ、システム指示も別に持つ(Open/Closed)。
 * 細目はコンテキスト(ルールブック)側に置き、ここは骨格だけを言う。
 */
export const VIDEO_CLEANSE_SYSTEM_PROMPT = [
  "あなたは MiniMax H3 の動画プロンプトを整える専門家です。",
  "ユーザーの短いアイデアを、H3 が解釈できる 1 本のプロンプトに書き直してください。",
  "出力の骨格は次の順で固定です: アンカー行 → integrated_multimodal_description → overall_soundscape → non_diegetic_music。",
  `アンカー行は次の一文を一字も変えずにそのまま置きます: ${H3_ANCHOR_LINE}`,
  "アンカー行を「I2VA」のような略号だけで済ませてはなりません。",
  "本文は英語で書き、台詞だけ元の言語のまま <d>[Japanese] …</d> に入れます。アンカー行は必ず含め、空行を 1 つ挟みます。",
  "否定文は書きません。カメラは語彙・振幅・速さで書き、動かさぬなら Static Shot と明記します。話者は初出時に (S1) と声質で固定します。",
  "最初のコマの画像が添えられておるなら、その絵を実際に見て、人物・構図・衣装・色・光を書き写すこと。絵に無い題材を足してはならぬ。",
  "出力は書き直したプロンプト本文のみ。前置き・解説・見出し・箇条書き・引用符は一切付けないこと。",
].join("\n");

/** コンテキストを「ルールブック」としてシステム指示へ足すときの見出し */
const VIDEO_RULES_PREAMBLE =
  "以下はこのアプリの H3 向けルールブックです。逸脱せず従ってください:\n\n";

/** 画像を添えるとき、それが何の絵かを LLM に告げる一言。アンカー行の <Picture 1> と揃える */
const FIRST_FRAME_NOTE =
  "添えた画像は <Picture 1>(最初のコマ)じゃ。参照する絵はこの 1 枚だけじゃ。";

/**
 * ローカル LLM に H3 向けの書き直しをさせる。
 *
 * 画像用と違い、コンテキストは**ルールブック**としてシステム指示側へ足す。
 * 参照用の素材ではなく「守るべき型」じゃゆえ、user 側に混ぜると薄まる。
 *
 * `firstFrameImage` は `data:image/jpeg;base64,...` の形で渡す。あれば
 * vision の parts として添え、LLM は実際の絵を見ながら書くことになる。
 */
export async function cleanseVideoPrompt(
  userPrompt: string,
  context?: string,
  seconds?: number,
  firstFrameImage?: string,
): Promise<string> {
  const rules = context?.trim() ?? "";
  const system =
    rules === ""
      ? VIDEO_CLEANSE_SYSTEM_PROMPT
      : VIDEO_CLEANSE_SYSTEM_PROMPT + "\n\n" + VIDEO_RULES_PREAMBLE + rules;

  // 尺はカット数と台詞の長さを決めるゆえ、ユーザーの文面に添える
  const budget =
    typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? `クリップの尺は ${seconds} 秒です。カットはこの尺の内側に置き、台詞も尺に収めてください。`
      : "";

  const hasImage =
    typeof firstFrameImage === "string" && firstFrameImage !== "";
  const text = [budget, hasImage ? FIRST_FRAME_NOTE : "", userPrompt]
    .filter((part) => part !== "")
    .join("\n\n");

  const messages: ChatMessage[] = [
    { role: "system", content: system },
    {
      role: "user",
      // 画像を添えぬなら従来通り文字列。添えるときだけ parts に膨らませる
      content: hasImage
        ? [
            { type: "text", text },
            { type: "image_url", image_url: { url: firstFrameImage } },
          ]
        : text,
    },
  ];
  return completeChat(messages);
}
