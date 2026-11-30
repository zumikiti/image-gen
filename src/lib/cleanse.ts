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
 * 参考画像を vision で添えるときの一言。
 * 「絵に無い題材を足すな」だけでは属性違いの案が出ぬゆえ、振り分けの指示を優先させる。
 */
const IMAGE_REFERENCE_NOTE =
  "添えた画像は参考画像です。実際に見て、人物・構図・衣装・色・光を書き写してください。" +
  "ただし利用者が振り分けを指示した部分だけは、その指示に従って変えてかまいません。" +
  "絵に無い題材を勝手に足してはなりません。";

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
 * 複数枚を頼まれたときの共通システム指示。N 通りの案を JSON 配列で返させる。
 *
 * 何を変えるか(構図か、髪型・服装・人種か)は利用者の本文の指示に委ねる——
 * 固定の軸を押し付けると、属性だけを振りたい使い方に応えられぬゆえな。
 * 指定が無ければ構図・アングル・光を変える、という既定だけを書いておく。
 */
export function imageVariantSystemPrompt(count: number): string {
  return [
    "あなたは画像生成モデル向けのプロンプトを整える専門家です。",
    `ユーザーの説明から、同じ題材を保ったまま互いに異なる ${count} 通りの案を作ってください。`,
    "何を変えるかは利用者の本文の指示に従うこと(構図・アングル・光、人物の髪型・服装・人種など)。指定が無ければ構図・アングル・光を変えること。",
    "各案は 1 枚の画像を生むプロンプトとして完結させ、被写体・構図・画風・色・光・背景・雰囲気を具体的に書くこと。",
    "ユーザーの元の意図を変えず、勝手に新しい題材を足さないこと。入力と同じ言語で書くこと。",
    `出力は ${count} 個の文字列からなる JSON 配列のみ。前置き・解説・見出し・コードフェンスは一切付けないこと。`,
  ].join("\n");
}

/**
 * LLM の返答から JSON 配列を拾う。
 *
 * 素直な JSON を返す約束じゃが、コードフェンスで包んだり前後に一言添えたりは
 * よくあることじゃ。ゆえにフェンスを剥がし、最初の `[` から最後の `]` までを
 * 切り出して読む。読めねば null(呼び手は整え失敗として理由を残す)。
 */
export function parseVariantPrompts(raw: string): string[] | null {
  const text = raw
    .replace(/^\s*```[a-zA-Z]*\s*/m, "")
    .replace(/\s*```\s*$/m, "");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) return null;

  const prompts = parsed
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item !== "");

  return prompts.length > 0 ? prompts : null;
}

/**
 * 画像の整え。1 枚なら従来通り 1 本文、N 枚なら N 通りの案を返す。
 *
 * `referenceDataUrl` があれば vision として添える——動画の最初のコマと同じ理屈で、
 * 絵に無い題材を勝手に足させぬためじゃ(軸の指示がある部分だけは変えてよい)。
 */
export async function cleanseImagePrompts(
  userPrompt: string,
  context: string | undefined,
  count: number,
  referenceDataUrl?: string,
): Promise<string[]> {
  const hasImage =
    typeof referenceDataUrl === "string" && referenceDataUrl !== "";
  const wantsVariants = count > 1;

  const system = wantsVariants
    ? imageVariantSystemPrompt(count) +
      (hasImage ? "\n\n" + IMAGE_REFERENCE_NOTE : "")
    : CLEANSE_SYSTEM_PROMPT + (hasImage ? "\n\n" + IMAGE_REFERENCE_NOTE : "");

  const messages: ChatMessage[] = [{ role: "system", content: system }];
  if (context && context.trim() !== "") {
    messages.push({ role: "user", content: CONTEXT_PREAMBLE + context });
  }
  messages.push({
    role: "user",
    content: hasImage
      ? [
          { type: "text", text: userPrompt },
          { type: "image_url", image_url: { url: referenceDataUrl } },
        ]
      : userPrompt,
  });

  const reply = await completeChat(messages);
  if (!wantsVariants) return [reply.trim()];

  const prompts = parseVariantPrompts(reply);
  if (!prompts) {
    throw new Error(
      "整えの返答を JSON 配列として読めませんでした。" +
        "「直す」から本文を素の形にして積み直してください",
    );
  }
  return prompts;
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
