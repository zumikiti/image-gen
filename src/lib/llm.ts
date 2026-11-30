/**
 * ローカル LLM(OpenAI 互換)のチャット補完クライアント。
 * pi エージェントが oxlm プロバイダとして使うのと同じ端点(192.168.68.56:8888)を
 * アプリから直接叩く。プロンプト調整(cleanse)に用いる。
 * バックエンドの振り分けは lib/generate.ts が担当し、ここはチャット補完専用。
 */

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
 * OpenAI 互換 /v1/chat/completions を呼び、回答本文(1 つ目)を返す。
 *
 * 調整は数十秒で終わる想定じゃが、応答が返らぬまま見回りの仕事を抱え込まぬよう、
 * 明示の時限を置く(以前は fetch の既定任せで、永遠に待ち得た)。
 */
export async function completeChat(messages: ChatMessage[]): Promise<string> {
  const baseUrl =
    (process.env.LOCAL_LLM_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    ) + "/chat/completions";

  const response = await fetch(baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requireLocalLlmApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.LOCAL_LLM_MODEL?.trim() || DEFAULT_MODEL,
      messages,
      temperature: 0.7,
      max_tokens: 800,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `ローカルLLMの応答エラー: ${await extractErrorMessage(response)}`,
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("ローカルLLMの応答が空でした");
  }
  return content;
}
