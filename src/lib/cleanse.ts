import { completeChat, completeChatDetailed, type ChatMessage } from "./llm";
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
  llmModel?: string,
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: "system", content: CLEANSE_SYSTEM_PROMPT },
  ];
  if (context && context.trim() !== "") {
    messages.push({ role: "user", content: CONTEXT_PREAMBLE + context });
  }
  messages.push({ role: "user", content: userPrompt });
  return completeChat(messages, { model: llmModel });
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

/**
 * 整えの出力上限。案を 1 つ増やすほど本文の量も増えるゆえ、枚数から導く。
 *
 * 固定の天井(以前は 800)では 8 案も頼むと本文が途中で切れ、JSON が閉じぬまま
 * 「読めない返答」になっていた。切れた理由は `finish_reason` で分かるゆえ、
 * ここでは「頼んだ枚数に足りるだけ」を素直に渡す。
 */
const CLEANSE_BASE_TOKENS = 400;
const CLEANSE_TOKENS_PER_VARIANT = 240;
/** モデルの文脈を食い潰さぬための天井 */
const CLEANSE_MAX_TOKENS = 4096;

/** 枚数に見合った出力上限を返す(1 枚なら従来と同じ 800 を下回らぬ) */
export function cleanseTokenBudget(count: number): number {
  const variants = Number.isFinite(count) ? Math.max(1, Math.trunc(count)) : 1;
  const wanted = CLEANSE_BASE_TOKENS + CLEANSE_TOKENS_PER_VARIANT * variants;
  return Math.min(Math.max(wanted, 800), CLEANSE_MAX_TOKENS);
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

/** 素直に読める JSON なら返す。読めねば undefined */
function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * 配列の 1 要素を案へ均す。
 * 本文だけを返す気の利かぬ返答も受け取る(題名なし)。本文が空なら捨てる。
 */
function toCleanseItem(entry: unknown): CleanseItem | null {
  if (typeof entry === "string") {
    const prompt = entry.trim();
    return prompt !== "" ? { title: null, prompt } : null;
  }
  if (typeof entry !== "object" || entry === null) return null;

  const record = entry as { title?: unknown; prompt?: unknown };
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  if (prompt === "") return null;
  const title =
    typeof record.title === "string" && record.title.trim() !== ""
      ? record.title.trim()
      : null;
  return { title, prompt };
}

/**
 * 閉じ括弧まで届かぬ返答から、閉じた `{…}` だけを拾う。
 *
 * 出力上限で切れると配列は `[{…}, {` のように終わる。全部捨てれば 8 案のうち
 * 7 案も無駄になるゆえ、文字列の中の括弧を避けつつ釣り合いの取れた要素だけ拾う。
 * 途中で切れた最後の要素は拾わぬ(半端な本文を生成に回さぬため)。
 */
function salvageCleanseItems(text: string): CleanseItem[] {
  const items: CleanseItem[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch !== "}" || depth === 0) continue;

    depth -= 1;
    if (depth > 0 || start < 0) continue;
    const slice = text.slice(start, i + 1);
    start = -1;
    // 要素の末尾だけは、よくある余分なカンマを直してから読む
    const parsed = tryParseJson(slice.replace(/,\s*([\]}])/g, "$1"));
    const item = toCleanseItem(parsed);
    if (item) items.push(item);
  }

  return items;
}

/**
 * LLM の返答から題名と本文を拾う。
 *
 * 素直な JSON を返す約束じゃが、コードフェンスで包んだり前後に一言添えたりは
 * よくあることじゃ。ゆえにフェンスを剥がし、括弧の内側だけを読む。
 * 閉じ括弧まで届かぬ(出力上限で切れた)返答でも、閉じた要素は活かす。
 * 一件も拾えねば null(呼び手は整え失敗として理由を残す)。
 */
export function parseCleanseItems(raw: string): CleanseItem[] | null {
  const text = raw
    .replace(/^\s*```[a-zA-Z]*\s*/m, "")
    .replace(/\s*```\s*$/m, "");

  // 素直な JSON を第一に。崩れておれば、よくある末尾の余分なカンマだけ直して試す
  const spliced = bracketSlice(text);
  if (spliced) {
    let parsed = tryParseJson(spliced);
    if (parsed === undefined) {
      parsed = tryParseJson(spliced.replace(/,\s*([\]}])/g, "$1"));
    }
    if (parsed !== undefined) {
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const items: CleanseItem[] = [];
      for (const entry of list) {
        const item = toCleanseItem(entry);
        if (item) items.push(item);
      }
      if (items.length > 0) return items;
    }
  }

  // 閉じ括弧に届かぬ(上限で切れた)返答でも、閉じた要素だけは活かす
  const salvaged = salvageCleanseItems(text);
  return salvaged.length > 0 ? salvaged : null;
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
  llmModel?: string,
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

  // 上限は頼んだ枚数から導く。固定 800 では 8 案も頼むと本文が途中で切れた
  const budget = cleanseTokenBudget(count);
  let reply = await completeChatDetailed(messages, {
    maxTokens: budget,
    model: llmModel,
  });
  let items = parseCleanseItems(reply.content);
  if (!items) {
    // 切れたのなら上限を上げて訊き直す。同じ文面・同じ上限では必ず同じ所で切れる。
    // 切れではなく崩れ(包み・余分なカンマ)なら、同じ文面で一度だけ占う
    const retryBudget =
      reply.finishReason === "length"
        ? Math.min(budget * 2, CLEANSE_MAX_TOKENS)
        : budget;
    reply = await completeChatDetailed(messages, {
      maxTokens: retryBudget,
      model: llmModel,
    });
    items = parseCleanseItems(reply.content);
  }
  if (!items) {
    const head = reply.content.replace(/\s+/g, " ").trim().slice(0, 80);
    const why =
      reply.finishReason === "length"
        ? `出力上限(${CLEANSE_MAX_TOKENS} トークン)に達して途中で切れました`
        : "JSON として読めませんでした";
    throw new Error(
      `整えの返答が${why}(返答の頭: 「${head}」)。` +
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
/** 映像の入り口(絵の有無)に関わらず守らせる指示 */
const VIDEO_CLEANSE_COMMON_RULES = [
  "あなたは MiniMax H3 の動画プロンプトを整える専門家です。",
  "ユーザーの短いアイデアを、H3 が解釈できる 1 本のプロンプトに書き直してください。",
  "本文は英語で書き、台詞だけ元の言語のまま <d>[Japanese] …</d> に入れます。",
  "否定文は書きません。カメラは語彙・振幅・速さで書き、動かさぬなら Static Shot と明記します。話者は初出時に (S1) と声質で固定します。",
  "出力は書き直したプロンプト本文のみ。前置き・解説・見出し・箇条書き・引用符は一切付けないこと。",
];

/** 最初のコマの絵を添えるとき(I2VA)の骨格 */
const I2VA_RULES = [
  "出力の骨格は次の順で固定です: アンカー行 → integrated_multimodal_description → overall_soundscape → non_diegetic_music。",
  `アンカー行は次の一文を一字も変えずにそのまま置きます: ${H3_ANCHOR_LINE}`,
  "アンカー行を「I2VA」のような略号だけで済ませてはなりません。アンカー行は必ず含め、空行を 1 つ挟みます。",
  "最初のコマの画像が添えられておるなら、その絵を実際に見て、人物・構図・衣装・色・光を書き写すこと。絵に無い題材を足してはならぬ。",
];

/**
 * 参照画像を添えるとき(R2VA)の骨格。
 *
 * 参照は 1 コマ目に縛られぬ(留める先は無い)ゆえアンカー行は置かぬ。
 * 代わりに、どの絵の何を取るのかを本文で名指させる——2 枚を 1 つの場面に組むのは
 * その一言が無ければ始まらぬ。
 */
const R2VA_RULES = [
  "今回は参照画像を添えます(合成)。アンカー行は置かず、integrated_multimodal_description: から始めます。",
  "参照画像は <Picture 1>, <Picture 2> … と呼びます。どの絵から何(人物・衣装・場所・物)を取るのかを本文で名指しし、複数枚を 1 つの場面として組み合わせてください。",
  "出力の骨格は次の順で固定です: integrated_multimodal_description → overall_soundscape → non_diegetic_music。",
  "添えた絵を実際に見て、人物の見た目・衣装・場所・光を書き写すこと。絵に無い題材を足してはならぬ。",
];

/** 絵を添えぬとき(T2VA)の骨格。参照する絵が無いゆえアンカー行は置かぬ */
const T2VA_RULES = [
  "今回は画像を添えません(テキストのみ)。ゆえにアンカー行を置かず、integrated_multimodal_description: から始めます。",
  "出力の骨格は次の順で固定です: integrated_multimodal_description → overall_soundscape → non_diegetic_music。",
  "参照する絵が無いゆえ、人物・衣装・場所・光は本文の冒頭で具体的に書き起こしてください。以後のカットで同一性が崩れぬよう、話者 (S1) の声質に加えて髪型と衣装も書き添えます。",
];

/**
 * 整えのシステム指示。映像の入り口で骨格が変わるゆえ、組み立てはここ 1 箇所に閉じる。
 * `reference` なら R2VA、さもなくば `hasImage` で I2VA か T2VA じゃ。
 */
export function videoCleanseSystemPrompt(
  hasImage: boolean,
  reference = false,
): string {
  return [
    ...VIDEO_CLEANSE_COMMON_RULES,
    ...(reference ? R2VA_RULES : hasImage ? I2VA_RULES : T2VA_RULES),
  ].join("\n");
}

/** 絵を添える場合(I2VA)のシステム指示。整えの既定じゃ */
export const VIDEO_CLEANSE_SYSTEM_PROMPT = videoCleanseSystemPrompt(true);

/** コンテキストを「ルールブック」としてシステム指示へ足すときの見出し */
const VIDEO_RULES_PREAMBLE =
  "以下はこのアプリの H3 向けルールブックです。逸脱せず従ってください:\n\n";

/** 画像を添えるとき、それが何の絵かを LLM に告げる一言。アンカー行の <Picture 1> と揃える */
const FIRST_FRAME_NOTE =
  "添えた画像は <Picture 1>(最初のコマ)じゃ。参照する絵はこの 1 枚だけじゃ。";

/** 参照画像を添えるとき、それらが何の絵かを LLM に告げる一言。本文の <Picture n> と揃える */
function referenceNote(count: number): string {
  const pictures = Array.from(
    { length: count },
    (_, index) => `<Picture ${index + 1}>`,
  ).join(" と ");
  return `添えた画像は ${pictures} じゃ。どの絵から何を取るかを本文で名指しし、1 つの場面に組んでください。`;
}

/** `cleanseVideoPrompt` への依頼。引数が増えても呼び口が崩れぬよう束ねる */
export interface VideoCleanseOptions {
  /** 整えに添えるコンテキスト表(ルールブック) */
  context?: string;
  /** クリップの尺(秒) */
  seconds?: number;
  /**
   * LLM に実際に見せる絵(`data:image/jpeg;base64,...`)。
   * 先頭が `<Picture 1>`、次が `<Picture 2>` じゃ
   */
  images?: readonly string[];
  /** 絵の効かせ方が参照(合成)か。真ならアンカー行を置かぬ骨格を指す */
  reference?: boolean;
  /** 整えに使うモデル(lib/llmModels.ts の id) */
  llmModel?: string;
}

/**
 * ローカル LLM に H3 向けの書き直しをさせる。
 *
 * 画像用と違い、コンテキストは**ルールブック**としてシステム指示側へ足す。
 * 参照用の素材ではなく「守るべき型」じゃゆえ、user 側に混ぜると薄まる。
 *
 * `images` の絵は vision の parts として添え、LLM は実際の絵を見ながら書くことになる。
 */
export async function cleanseVideoPrompt(
  userPrompt: string,
  options: VideoCleanseOptions = {},
): Promise<string> {
  const { context, seconds, reference = false, llmModel } = options;
  const rules = context?.trim() ?? "";

  const images = (options.images ?? []).filter(
    (image) => typeof image === "string" && image !== "",
  );
  const hasImage = images.length > 0;

  const system =
    rules === ""
      ? videoCleanseSystemPrompt(hasImage, reference)
      : videoCleanseSystemPrompt(hasImage, reference) +
        "\n\n" +
        VIDEO_RULES_PREAMBLE +
        rules;

  // 尺はカット数と台詞の長さを決めるゆえ、ユーザーの文面に添える
  const budget =
    typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? `クリップの尺は ${seconds} 秒です。カットはこの尺の内側に置き、台詞も尺に収めてください。`
      : "";

  const note = reference
    ? referenceNote(images.length)
    : hasImage
      ? FIRST_FRAME_NOTE
      : "";

  const text = [budget, note, userPrompt]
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
            ...images.map((url) => ({
              type: "image_url" as const,
              image_url: { url },
            })),
          ]
        : text,
    },
  ];
  return completeChat(messages, { model: llmModel });
}
