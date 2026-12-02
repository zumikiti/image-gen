import { completeChat, type ChatMessage } from "./llm";
import { H3_ANCHOR_LINE } from "./h3Prompt";
import { DEFAULT_REFERENCE_MODE, findReferenceMode } from "./referenceModes";
import type { ReferenceMode } from "./types";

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

/** 整えが返す 1 案。題名は日本語で作らせるゆえ、整えを頼まねば付かぬ */
export interface CleanseItem {
  /** 日本語の短い題名。読めなければ null */
  title: string | null;
  prompt: string;
}

/**
 * 画像の整えの共通システム指示。
 *
 * 題名も一緒に作らせる——ギャラリーのカードに 1 行で出るものじゃゆえ、
 * 日本語で短く、案ごとに違うものを、と明示する。
 * 何を変えるか(構図か、髪型・服装・人種か)は利用者の本文の指示に委ねる——
 * 固定の軸を押し付けると、属性だけを振りたい使い方に応えられぬゆえな。
 */
export function imageCleanseSystemPrompt(count: number): string {
  const wantsVariants = count > 1;
  const shape = wantsVariants
    ? `出力は ${count} 個の要素からなる JSON 配列のみ。各要素は {"title": "日本語の題名", "prompt": "書き直した本文"} の形にすること。`
    : '出力は {"title": "日本語の題名", "prompt": "書き直した本文"} の形の JSON オブジェクトのみ。';

  return [
    "あなたは画像生成モデル向けのプロンプトを整える専門家です。",
    wantsVariants
      ? `ユーザーの説明から、同じ題材を保ったまま互いに異なる ${count} 通りの案を作ってください。`
      : "ユーザーが入力した画像の説明を、画像生成モデルがより正確で高品質な画像を作れるように書き直してください。",
    wantsVariants
      ? "何を変えるかは利用者の本文の指示に従うこと(構図・アングル・光、人物の髪型・服装・人種など)。指定が無ければ構図・アングル・光を変えること。"
      : "被写体・構図・画風・色・光・背景・雰囲気などの具体的な描写を補い、曖昧さを取り除きます。",
    "各本文は 1 枚の画像を生むプロンプトとして完結させ、被写体・構図・画風・色・光・背景・雰囲気を具体的に書くこと。",
    "題名(title)は必ず日本語で、30 文字以内の短いものにすること。案ごとに異なる題名にすること。",
    "ユーザーの元の意図を変えず、勝手に新しい題材を足さないこと。本文は入力と同じ言語で書くこと。",
    shape,
    "前置き・解説・見出し・コードフェンスは一切付けないこと。",
  ].join("\n");
}

/** コードフェンスを剥がし、最初の括弧から最後の括弧までを切り出す */
function bracketSlice(text: string): string | null {
  const openArray = text.indexOf("[");
  const openObject = text.indexOf("{");
  if (openArray < 0 && openObject < 0) return null;

  const isArray = openArray >= 0 && (openObject < 0 || openArray < openObject);
  const start = isArray ? openArray : openObject;
  const end = isArray ? text.lastIndexOf("]") : text.lastIndexOf("}");
  if (end <= start) return null;
  return text.slice(start, end + 1);
}

/**
 * LLM の返答から題名と本文を拾う。
 *
 * 素直な JSON を返す約束じゃが、コードフェンスで包んだり前後に一言添えたりは
 * よくあることじゃ。ゆえにフェンスを剥がし、括弧の内側だけを読む。
 * 読めねば null(呼び手は整え失敗として理由を残す)。
 */
export function parseCleanseItems(raw: string): CleanseItem[] | null {
  const text = raw
    .replace(/^\s*```[a-zA-Z]*\s*/m, "")
    .replace(/\s*```\s*$/m, "");
  const sliced = bracketSlice(text);
  if (!sliced) return null;

  // 素直な JSON を第一に。崩れておれば、よくある末尾の余分なカンマだけ直して試す
  let parsed: unknown;
  try {
    parsed = JSON.parse(sliced);
  } catch {
    try {
      parsed = JSON.parse(sliced.replace(/,\s*([\]}])/g, "$1"));
    } catch {
      return null;
    }
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const items: CleanseItem[] = [];

  for (const entry of list) {
    // 本文だけを返す気の利かぬ返答も受け取る(題名なし)
    if (typeof entry === "string") {
      const prompt = entry.trim();
      if (prompt !== "") items.push({ title: null, prompt });
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;

    const record = entry as { title?: unknown; prompt?: unknown };
    const prompt =
      typeof record.prompt === "string" ? record.prompt.trim() : "";
    if (prompt === "") continue;
    const title =
      typeof record.title === "string" && record.title.trim() !== ""
        ? record.title.trim()
        : null;
    items.push({ title, prompt });
  }

  return items.length > 0 ? items : null;
}

/**
 * 画像の整え。題名と本文の組を返す(1 枚なら 1 組、N 枚なら N 組)。
 *
 * `referenceDataUrl` があれば vision として添える——動画の最初のコマと同じ理屈で、
 * 絵に無い題材を勝手に足させぬためじゃ(軸の指示がある部分だけは変えてよい)。
 */
export async function cleanseImagePrompts(
  userPrompt: string,
  context: string | undefined,
  count: number,
  referenceDataUrl?: string,
  referenceMode?: ReferenceMode | null,
): Promise<CleanseItem[]> {
  const hasImage =
    typeof referenceDataUrl === "string" && referenceDataUrl !== "";

  // 効かせ方(何を写し、何を変えてよいか)はカタログから引く。効かせ方が
  // 古い行(null)は、今までの振る舞い(手直し)に揃える
  const mode =
    findReferenceMode(referenceMode ?? DEFAULT_REFERENCE_MODE) ??
    findReferenceMode(DEFAULT_REFERENCE_MODE);

  const system =
    imageCleanseSystemPrompt(count) +
    (hasImage && mode ? "\n\n" + mode.instruction : "");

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

  // 返答が崩れることはままある(切れた、包みが崩れた)。1 回だけ訊き直す
  let reply = await completeChat(messages);
  let items = parseCleanseItems(reply);
  if (!items) {
    reply = await completeChat(messages);
    items = parseCleanseItems(reply);
  }
  if (!items) {
    const head = reply.replace(/\s+/g, " ").trim().slice(0, 80);
    throw new Error(
      `整えの返答を JSON として読めませんでした(返答の頭: 「${head}」)。` +
        "「直す」から本文を素の形にして積み直してください",
    );
  }
  return items;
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
