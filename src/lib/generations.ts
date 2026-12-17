/**
 * 画像の生成(Generation)の進行係。
 *
 * 動画と同じく「積む → 投入 → 焚く」の順で進む。焚くのはサーバの時計じゃ
 * (`src/instrumentation.ts`)。ブラウザの見回りは整えだけを進める——焚きは
 * 分単位で掛かるゆえ、HTTP の応答に抱えさせぬ。
 *
 * できた画像の真実は `images` 表と `data/images` にあり、未完の Generation は
 * `generations` 表に置く。焚き上がれば画像を写して行を消す(1 トランザクション)。
 */

import { cleanseImagePrompts } from "./cleanse";
import {
  claimGeneration,
  clearGenerationCleanse,
  completeGeneration,
  failGeneration,
  failGenerationCleanse,
  finishGenerationCleanse,
  getContextTemplate,
  getGeneration,
  insertGeneration,
  listGenerations,
  queueGenerations,
  requestGenerationCleanse,
  startGenerationCleanse,
  updateGenerationDraft,
} from "./db";
import { generateImage } from "./generate";
import { hearthFreeForCleanse, hearthFreeForGeneration } from "./hearth";
import { normalizeLlmModel } from "./llmModels";
import { findModel } from "./models";
import {
  DEFAULT_REFERENCE_MODE,
  findReferenceMode,
  isReferenceMode,
} from "./referenceModes";
import { readReference, referenceDataUrl } from "./refs";
import { saveImageFile } from "./storage";
import { normalizeTitle } from "./title";
import {
  DEFAULT_IMAGE_STRENGTH,
  GENERATION_COUNT,
  isCleanseOpen,
  type Generation,
  type Quality,
  type ReferenceKind,
  type ReferenceMode,
  type Size,
} from "./types";

/** 画面のフォームが送ってくる生の値。数値の欄も文字列で届くゆえ、ここで均す */
export interface RawGenerationInput {
  prompt: string;
  model: string;
  size: string;
  quality: string;
  /** 焚く枚数(1〜20) */
  count: number | string;
  /** 参考画像の出所。空文字なら添えぬ */
  referenceKind: string;
  referenceId: string;
  /** 参考画像への縛り(0〜1)。空文字ならモードの既定 */
  imageStrength: number | string;
  /** 参考画像の効かせ方。空文字なら既定(手直し) */
  referenceMode: string;
}

/** 検め終わった仕込みの中身 */
export interface GenerationSpec {
  prompt: string;
  model: string;
  size: Size;
  quality: Quality;
  /** 積む枚数。整えを頼めば「案の数」にもなる */
  count: number;
  referenceKind: ReferenceKind | null;
  referenceId: string | null;
  imageStrength: number | null;
  referenceMode: ReferenceMode | null;
}

export type ParsedGenerationInput =
  { ok: true; input: GenerationSpec } | { ok: false; error: string };

/** 選択肢にある枚数だけを通す */
export function normalizeCount(value: unknown): number | undefined {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isInteger(number)) return undefined;
  if (number < GENERATION_COUNT.min) return undefined;
  if (number > GENERATION_COUNT.max) return undefined;
  return number;
}

/** 0〜1 の縛りだけを通す。範囲外・非数は undefined */
export function normalizeImageStrength(value: unknown): number | undefined {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(number)) return undefined;
  if (number < 0 || number > 1) return undefined;
  return number;
}

/**
 * フォームの生の値を検め、仕込みに要る形へ均す。
 * 検証をここ一箇所に集めるゆえ、積むときと直すときで規則が食い違わぬ。
 */
export function parseGenerationInput(
  raw: RawGenerationInput,
): ParsedGenerationInput {
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, error: "プロンプトは空にできません" };
  }

  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const modelDef = findModel(model);
  if (!modelDef) {
    return { ok: false, error: "指定されたモデルが見つかりません" };
  }

  const size = typeof raw.size === "string" ? raw.size.trim() : "";
  if (!modelDef.sizes.includes(size as Size)) {
    return {
      ok: false,
      error: "選択されたサイズはこのモデルでは利用できません",
    };
  }

  const quality = typeof raw.quality === "string" ? raw.quality.trim() : "";
  if (!modelDef.qualities.includes(quality as Quality)) {
    return {
      ok: false,
      error: "選択された品質はこのモデルでは利用できません",
    };
  }

  const count = normalizeCount(raw.count);
  if (count === undefined) {
    return {
      ok: false,
      error: `枚数は ${GENERATION_COUNT.min}〜${GENERATION_COUNT.max} の整数で指定してください`,
    };
  }

  const rawKind =
    typeof raw.referenceKind === "string" ? raw.referenceKind.trim() : "";
  const rawId =
    typeof raw.referenceId === "string" ? raw.referenceId.trim() : "";

  let referenceKind: ReferenceKind | null = null;
  let referenceId: string | null = null;
  let imageStrength: number | null = null;
  let referenceMode: ReferenceMode | null = null;

  if (rawId !== "" || rawKind !== "") {
    if (rawKind !== "image" && rawKind !== "upload") {
      return { ok: false, error: "参考画像の出所が不正です" };
    }
    if (rawId === "") {
      return { ok: false, error: "参考画像が指定されていません" };
    }

    const rawMode =
      typeof raw.referenceMode === "string" ? raw.referenceMode.trim() : "";
    if (rawMode !== "" && !isReferenceMode(rawMode)) {
      return { ok: false, error: "参考画像の効かせ方が不正です" };
    }
    const mode = findReferenceMode(
      rawMode === "" ? DEFAULT_REFERENCE_MODE : rawMode,
    );
    if (!mode) {
      return { ok: false, error: "参考画像の効かせ方が不正です" };
    }

    referenceKind = rawKind;
    referenceId = rawId;
    referenceMode = mode.id;

    // 空ならモードの既定へ。値があるのに範囲外なら黙って丸めず、叱る
    const rawStrength = raw.imageStrength;
    const emptyStrength =
      rawStrength === undefined ||
      rawStrength === null ||
      (typeof rawStrength === "string" && rawStrength.trim() === "");
    const strength = emptyStrength
      ? mode.defaultStrength
      : normalizeImageStrength(rawStrength);
    if (strength === undefined) {
      return { ok: false, error: "縛りは 0〜1 の数で指定してください" };
    }
    // 絵を送らぬモードでは縛りを持たぬ(0 で控える)
    imageStrength = mode.keepsImage ? strength : 0;
  }

  return {
    ok: true,
    input: {
      prompt,
      model,
      size: size as Size,
      quality: quality as Quality,
      count,
      referenceKind,
      referenceId,
      imageStrength,
      referenceMode,
    },
  };
}

/** フォームが送る整えの指定 */
export interface ImageCleanseRequest {
  enabled: boolean;
  /** 整えに添えるコンテキスト表。空文字なら添えぬ */
  contextId: string;
  /** 整えに使うモデル(lib/llmModels.ts の id)。空なら既定 */
  llmModel: string;
}

export interface StageGenerationOptions {
  cleanse?: ImageCleanseRequest | null;
}

/** 1 行ぶんの Generation を組む。整えの依頼は案の数だけを抱える */
function buildGeneration(
  input: GenerationSpec,
  variants: number,
  /**
   * 整えを頼むなら、そのコンテキスト(空文字なら添えぬ)とモデル。null は頼まぬ
   */
  cleansed: { contextId: string; llmModel: string } | null,
  createdAt: string,
): Generation {
  return {
    id: crypto.randomUUID(),
    title: null,
    prompt: input.prompt,
    model: input.model,
    size: input.size,
    quality: input.quality,
    referenceKind: input.referenceKind,
    referenceId: input.referenceId,
    imageStrength: input.referenceKind ? input.imageStrength : null,
    referenceMode: input.referenceMode,
    variants,
    status: "staged",
    error: null,
    cleanseStatus: cleansed ? "pending" : null,
    cleanseContextId: cleansed?.contextId ?? null,
    cleanseLlmModel: cleansed?.llmModel ?? null,
    cleanseError: null,
    cleanseStartedAt: null,
    startedAt: null,
    createdAt,
  };
}

/**
 * 条件を仕込みとして積む。
 *
 * 整えを頼めば「1 行が N 案の依頼」として積み、整えが済んだ時点で N 行に開く
 * (1 行 = 1 枚)。頼まねば、積んだ時点で同じ本文の N 行に開く。どちらも
 * 焚き場には触れぬゆえ、動画の焚き中でも積める。
 */
export function stageGenerations(
  input: GenerationSpec,
  options: StageGenerationOptions = {},
): Generation[] {
  const createdAt = new Date().toISOString();
  const cleanse = options.cleanse?.enabled ? options.cleanse : null;

  if (cleanse) {
    const generation = buildGeneration(
      input,
      input.count,
      {
        contextId: cleanse.contextId.trim(),
        llmModel: normalizeLlmModel(cleanse.llmModel),
      },
      createdAt,
    );
    insertGeneration(generation);
    return [generation];
  }

  const generations = Array.from({ length: input.count }, () =>
    buildGeneration(input, 1, null, createdAt),
  );
  for (const generation of generations) insertGeneration(generation);
  return generations;
}

/**
 * 積んだ仕込みを同じ行のまま直す。作成日時も id も保つゆえ、積んだ順は崩れぬ。
 * 焚き始めた行、整えが片付いておらぬ行は弾く。
 */
export function restageGeneration(
  id: string,
  input: GenerationSpec,
  options: StageGenerationOptions = {},
): Generation {
  const before = getGeneration(id);
  if (!before) {
    throw new Error("この仕込みは見つかりません");
  }
  if (before.status !== "staged" && before.status !== "failed") {
    throw new Error("焚いた行は直せません(もう一度積んでください)");
  }
  if (isCleanseOpen(before.cleanseStatus)) {
    throw new Error("整えが片付くまで直せません");
  }

  const updated = updateGenerationDraft(id, {
    prompt: input.prompt,
    model: input.model,
    size: input.size,
    quality: input.quality,
    referenceKind: input.referenceKind,
    referenceId: input.referenceId,
    imageStrength: input.referenceKind ? input.imageStrength : null,
    referenceMode: input.referenceMode,
  });
  if (!updated) {
    throw new Error("この仕込みは見つかりません(焚き始めたかや)");
  }

  // 整えの依頼は中身の差し替えが通ったあとで。頼まねば前の整えの痕跡も消す
  if (options.cleanse?.enabled) {
    requestGenerationCleanse(
      id,
      options.cleanse.contextId.trim() === ""
        ? null
        : options.cleanse.contextId.trim(),
      normalizeLlmModel(options.cleanse.llmModel),
    );
  } else {
    clearGenerationCleanse(id);
  }

  const generation = getGeneration(id);
  if (!generation) throw new Error("この仕込みは見つかりません");
  return generation;
}

/** 仕込みを焚き場へ入れる(古い順に流れる)。積んでおらぬ行は動かさぬ */
export function submitGenerations(ids?: string[]): number {
  return queueGenerations(ids);
}

/** 古い順(積んだ順)に並べ直す。listGenerations は新しい順で返すゆえ反転する */
function stagedInOrder(): Generation[] {
  return listGenerations().slice().reverse();
}

/**
 * これを過ぎても `整え中` なら宙吊りと見なす。LLM の時限(180 秒)に、
 * 返答が崩れたときの 1 回のやり直し分を足しておく。
 */
const CLEANSE_STALE_MS = 10 * 60_000;

/** 焚きの時限(mflux は 20 分で切る)。これを過ぎた `焚き中` は宙吊りじゃ */
const GENERATION_STALE_MS = 30 * 60_000;

/**
 * 整えを見回る。1 回につき 1 本だけ、積んだ順に回す。
 *
 * 焚き物が一つでも載っておれば待つ(LLM を載せれば生成が OOM で落ちるゆえ)。
 * 宙吊りは失敗に落とす——サーバが途中で落ちた合図ゆえ、黙って同じ轍を踏み直さぬ。
 */
export async function runGenerationCleanse(): Promise<void> {
  const rows = stagedInOrder();
  if (rows.length === 0) return;

  for (const row of rows) {
    if (row.cleanseStatus !== "running") continue;
    const age = Date.now() - Date.parse(row.cleanseStartedAt ?? "");
    if (Number.isFinite(age) && age < CLEANSE_STALE_MS) continue;
    failGenerationCleanse(
      row.id,
      "整えが途中で止まりました(サーバが再起動したか)。「直す」からやり直してください",
    );
  }

  const target = rows.find((row) => row.cleanseStatus === "pending");
  if (!target) return;
  if (!hearthFreeForCleanse()) return;

  // 同じ行を二つの見回りが掴まぬよう、`整え待ち` のときだけ `整え中` へ進める
  if (!startGenerationCleanse(target.id, new Date().toISOString())) return;

  try {
    const context = target.cleanseContextId
      ? getContextTemplate(target.cleanseContextId)?.content
      : undefined;
    const vision = await referenceDataUrl(
      target.referenceKind,
      target.referenceId,
    );
    const items = await cleanseImagePrompts(
      target.prompt,
      context,
      target.variants,
      vision,
      target.referenceMode,
      target.cleanseLlmModel ?? undefined,
    );
    // 題名は Title の規則(単一行・上限)へ均す。長すぎるものは黙って切らず付かぬ
    finishGenerationCleanse(
      target.id,
      items.map((item) => {
        const title = item.title === null ? null : normalizeTitle(item.title);
        return {
          title: title?.ok ? title.title : null,
          prompt: item.prompt,
        };
      }),
    );
  } catch (e) {
    failGenerationCleanse(
      target.id,
      e instanceof Error ? e.message : String(e),
    );
  }
}

/**
 * 焚きを見回る。1 回につき 1 枚だけ、待ちの古い順に焚く。
 *
 * 動画が焚かれておる間・整えが片付いておらぬ間は待つ(炉は一つじゃ)。
 * 参考画像が消えておれば、その行だけ理由を残して飛ばす。
 */
export async function runGenerationStep(): Promise<void> {
  const rows = stagedInOrder();
  if (rows.length === 0) return;

  for (const row of rows) {
    if (row.status !== "running") continue;
    const age = Date.now() - Date.parse(row.startedAt ?? "");
    if (Number.isFinite(age) && age < GENERATION_STALE_MS) continue;
    failGeneration(
      row.id,
      "焚きが途中で止まりました(サーバが再起動したか)。もう一度積み直してください",
    );
  }

  // 整えを頼んだ行は、済んだものだけ焚く。転んだ行を素の本文で焚けば、
  // 頼んだ N 案が消えてしまうゆえな(人が「直す」から決める)
  const target = rows.find(
    (row) =>
      row.status === "queued" &&
      (row.cleanseStatus === null || row.cleanseStatus === "done"),
  );
  if (!target) return;
  if (!hearthFreeForGeneration()) return;
  if (!claimGeneration(target.id, new Date().toISOString())) return;

  try {
    // 絵を送るのは、効かせ方が「なぞる」ものだけじゃ。見るだけのモードは
    // vision で本文へ写しておるゆえ、焚くときに絵は要らぬ(消えておってもよい)
    const mode = target.referenceMode
      ? findReferenceMode(target.referenceMode)
      : undefined;
    const sendsImage = Boolean(target.referenceKind && mode?.keepsImage);
    const reference = sendsImage
      ? readReference(target.referenceKind, target.referenceId)
      : undefined;
    if (sendsImage && !reference) {
      throw new Error(
        "参考画像が見つかりません(消されたか、添付が失われました)",
      );
    }

    const png = await generateImage({
      prompt: target.prompt,
      model: target.model,
      size: target.size,
      quality: target.quality,
      reference: reference
        ? {
            data: reference,
            strength:
              target.imageStrength ??
              mode?.defaultStrength ??
              DEFAULT_IMAGE_STRENGTH,
          }
        : null,
    });

    const id = crypto.randomUUID();
    saveImageFile(id, png);
    completeGeneration(target.id, {
      id,
      title: target.title,
      prompt: target.prompt,
      model: target.model,
      size: target.size,
      quality: target.quality,
      referenceKind: target.referenceKind,
      referenceId: target.referenceId,
      imageStrength: target.referenceKind ? target.imageStrength : null,
      referenceMode: target.referenceMode,
      cleanseLlmModel: target.cleanseLlmModel,
      createdAt: new Date().toISOString(),
    });
  } catch (e) {
    failGeneration(target.id, e instanceof Error ? e.message : String(e));
  }
}

/**
 * 焚き場の見回り 1 回分。整えを進めてから、1 枚焚く。
 * 呼ぶのはサーバの時計だけじゃ(`withHearth` の中で回す)。
 */
export async function pollGenerations(): Promise<void> {
  await runGenerationCleanse();
  await runGenerationStep();
}
