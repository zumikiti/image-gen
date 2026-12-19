/**
 * ローカル LLM(OpenAI 互換)のチャット補完クライアント。
 * pi エージェントが oxlm プロバイダとして使うのと同じ端点(192.168.68.56:8888)を
 * アプリから直接叩く。プロンプト調整(cleanse)に用いる。
 * バックエンドの振り分けは lib/generate.ts が担当し、ここはチャット補完専用。
 */

import { llmModelName } from "./llmModels";

/** 既定のローカル LLM 端点。環境変数 LOCAL_LLM_BASE_URL で上書き可 */
const DEFAULT_BASE_URL = "http://192.168.68.56:8888/v1";
/** 既定の調整用モデル。環境変数 LOCAL_LLM_MODEL で上書き可 */
const DEFAULT_MODEL = "gemma-4-31b-it-4bit";

/** ローカル LLM の根(OpenAI 互換の `/v1` を落としたもの)。oMLX の管理口もここにぶら下がる */
export function localLlmRootUrl(): string {
  const base = process.env.LOCAL_LLM_BASE_URL?.trim() || DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** 調整にも解放にも同じ鍵を使う。未設定なら投げる */
export function requireLocalLlmApiKey(): string {
  const apiKey =
    process.env.LOCAL_LLM_API_KEY?.trim() || process.env.OXLM_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "LOCAL_LLM_API_KEY または OXLM_API_KEY が設定されておりません。.env に設定してください",
    );
  }
  return apiKey;
}

/** OpenAI 互換の content parts。画像を添えるときだけ配列に膨らませる */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user";
  /** 画像を添えぬなら文字列のまま。vision に渡すときだけ parts の配列にする */
  content: string | ChatContentPart[];
}

/** エラーレスポンスの message を取り出す(oMLX の解放でも使う) */
export async function extractErrorMessage(response: Response): Promise<string> {
  let message = response.statusText;
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    if (body.error?.message) {
      message = body.error.message;
    }
  } catch {
    // JSON parse に失敗したら statusText をそのまま使う
  }
  return message;
}

/** ローカル LLM の応答を待つ上限。見回りの仕事がここで必ず切れる */
const REQUEST_TIMEOUT_MS = 180_000;
/**
 * 出力 1 トークン当たりに待つ余裕。4bit の gemma は速いときで 10〜12 トークン/秒じゃゆえ、
 * 2000 トークン吐かせれば 180 秒を優に超える。上限を上げる呼び手には時限も合わせて伸ばす。
 */
const TOKEN_TIMEOUT_MS = 120;

/** 時限は上限に合わせる。上限を上げたのに 180 秒で切っては、切れる理由が変わるだけじゃ */
function requestTimeoutMs(maxTokens: number): number {
  return Math.max(REQUEST_TIMEOUT_MS, maxTokens * TOKEN_TIMEOUT_MS);
}

/** 出力上限の既定。1 案の整えや動画 1 本には足り、長い整えは呼び手が伸ばす */
const DEFAULT_MAX_TOKENS = 800;

/** 呼び手ごとの調整。出力上限と、整えに使うモデルじゃ */
export interface ChatOptions {
  /** 出力の上限トークン数。省略なら既定(800) */
  maxTokens?: number;
  /**
   * モデルカタログ(lib/llmModels.ts)の id。省略・未知なら環境変数
   * LOCAL_LLM_MODEL、それも無ければ既定の gemma へ落ちる
   */
  model?: string | null;
}

/** カタログ id をサーバのモデル名へ均す。未知は環境変数→既定へ落とす */
function resolveModelName(id: string | null | undefined): string {
  const chosen = llmModelName(id);
  if (chosen) return chosen;
  return process.env.LOCAL_LLM_MODEL?.trim() || DEFAULT_MODEL;
}

/** 補完の結果。本文に加え、上限で切れたかを見分けられるよう理由も返す */
export interface ChatCompletion {
  content: string;
  /** `length` なら出力上限に達して途中で切れておる。取れねば null */
  finishReason: string | null;
}

/**
 * OpenAI 互換 /v1/chat/completions を呼び、回答本文(1 つ目)を返す。
 *
 * 調整は数十秒で終わる想定じゃが、応答が返らぬまま見回りの仕事を抱え込まぬよう、
 * 明示の時限を置く(以前は fetch の既定任せで、永遠に待ち得た)。
 */
export async function completeChat(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<string> {
  return (await completeChatDetailed(messages, options)).content;
}

/**
 * completeChat と同じ呼び出しじゃが、本文に加えて終了理由も返す。
 *
 * `finishReason` が `length` なら**途中で切れた**ということじゃ。切れた JSON を
 * 「崩れた返答」と同じに扱うと、上限を上げる代わりに同じ文面を送り直す羽目になる。
 */
export async function completeChatDetailed(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<ChatCompletion> {
  const baseUrl =
    (process.env.LOCAL_LLM_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    ) + "/chat/completions";

  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const model = resolveModelName(options.model);
  const response = await fetch(baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requireLocalLlmApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(requestTimeoutMs(maxTokens)),
  });

  if (!response.ok) {
    throw new Error(
      `ローカルLLMの応答エラー: ${await extractErrorMessage(response)}`,
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string };
      finish_reason?: string | null;
    }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("ローカルLLMの応答が空でした");
  }
  return {
    content,
    finishReason: data.choices?.[0]?.finish_reason ?? null,
  };
}
