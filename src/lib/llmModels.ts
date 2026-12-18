/**
 * ローカル LLM(OpenAI 互換)のモデルカタログ。
 *
 * 整え・下書きに使うモデルを gemma / muse / qwen / qwen3.8 から選べるようにする。
 * 端点が受けるモデル名はサーバの `/v1/models` の id じゃゆえ、ここで 1 対 1 に結ぶ。
 * 品揃えを増やすのは定義 1 つ(Open/Closed)。
 */

export interface LlmModelDef {
  /** 画面・DB・CLI が使う短い id */
  id: string;
  /** プルダウンに出す名 */
  label: string;
  /** OpenAI 互換端点が受けるモデル名 */
  model: string;
  /** 選ぶときの一言 */
  hint: string;
}

export const LLM_MODELS: ReadonlyArray<LlmModelDef> = [
  {
    id: "gemma",
    label: "gemma",
    model: "gemma-4-31b-it-4bit",
    hint: "既定",
  },
  {
    id: "muse",
    label: "muse",
    model: "Muse-Glimmer-30B-4bit",
    hint: "vision 対応",
  },
  {
    id: "qwen",
    label: "qwen",
    model: "Qwen3-30B-A3B-Instruct-2507-4bit",
    hint: "MoE 30B",
  },
  {
    id: "qwen3.8",
    label: "qwen3.8",
    model: "Qwen3.8-27B-4bit",
    hint: "vision 対応 27B",
  },
];

/** 未選択のときに使う id。サーバの既定(gemma)に揃える */
export const DEFAULT_LLM_MODEL_ID = "gemma";

export type LlmModelId = string;

/** カタログに無い id は undefined。空文字も undefined じゃ */
export function findLlmModel(
  id: string | null | undefined,
): LlmModelDef | undefined {
  if (typeof id !== "string") return undefined;
  const trimmed = id.trim();
  if (trimmed === "") return undefined;
  return LLM_MODELS.find((model) => model.id === trimmed);
}

/** 選ばれた id をサーバのモデル名へ。カタログに無ければ undefined */
export function llmModelName(
  id: string | null | undefined,
): string | undefined {
  return findLlmModel(id)?.model;
}

/** 画面・CLI から来た値をカタログ id へ均す。未知・空は既定の gemma じゃ */
export function normalizeLlmModel(id: string | null | undefined): string {
  return findLlmModel(id)?.id ?? DEFAULT_LLM_MODEL_ID;
}

/**
 * 実際に使うモデルの id。記録用じゃ。
 * id がカタログに無ければ環境変数 LOCAL_LLM_MODEL を見る。
 * 環境変数がカタログ外の独自名なら、id では表せぬゆえ null(記録せぬ)。
 */
export function effectiveLlmModelId(
  id: string | null | undefined,
): string | null {
  const chosen = findLlmModel(id);
  if (chosen) return chosen.id;

  const fallback = process.env.LOCAL_LLM_MODEL?.trim();
  if (!fallback) return DEFAULT_LLM_MODEL_ID;
  return LLM_MODELS.find((model) => model.model === fallback)?.id ?? null;
}
