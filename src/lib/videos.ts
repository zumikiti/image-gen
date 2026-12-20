/**
 * 動画生成(Video Generation)の進行係。
 *
 * 状態の真実は ComfyUI の側にあり、こちらは `comfy_prompt_id` を持って
 * **訊きに行く**だけじゃ。見回しは 2 か所から呼ばれる — 一覧を開いておる
 * ブラウザと、サーバの時計(`src/instrumentation.ts`)じゃ。ブラウザ任せにすると、
 * タブを閉じておる間だけ整えも回収も止まってしまうゆえな。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  clearVideoCleanse,
  failVideoCleanse,
  finishVideoCleanse,
  getContextTemplate,
  getImage,
  getVideo,
  insertVideo,
  listVideos,
  requestVideoCleanse,
  startVideoCleanse,
  updateVideoDraft,
  updateVideoState,
  updateVideoSubmitted,
} from "./db";
import { readReference, referenceDataUrl } from "./refs";
import { saveVideoFile } from "./storage";
import {
  ComfyConnectionError,
  deleteQueued,
  downloadVideo,
  getHistory,
  getQueue,
  interrupt,
  submitPrompt,
  uploadImage,
  type ComfyHistoryEntry,
  type ComfyQueue,
} from "./comfyui";
import { applyH3Overrides, framesForSeconds, type H3Graph } from "./h3Graph";
import { cleanseVideoPrompt } from "./cleanse";
import { cleanseInFlight, hearthFreeForCleanse, imageInFlight } from "./hearth";
import { normalizeLlmModel } from "./llmModels";
import { unloadLocalLlmModels } from "./omlx";
import {
  DEFAULT_VIDEO_MODE,
  VIDEO_ASPECTS,
  VIDEO_MEGAPIXELS,
  VIDEO_SECONDS,
  VIDEO_STEPS,
  isCleanseOpen,
  isReferenceKind,
  isVideoMode,
  type GeneratedVideo,
  type ReferenceKind,
  type VideoAspect,
  type VideoGenerationInput,
  type VideoMegapixels,
  type VideoMode,
  type VideoSteps,
} from "./types";

/** 形が正しければ秒数として通す */
export function normalizeSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const seconds = Math.round(value);
  if (seconds < VIDEO_SECONDS.min) return undefined;
  if (seconds > VIDEO_SECONDS.max) return undefined;
  return seconds;
}

/** 選択肢にある値だけを step 数として通す */
export function normalizeSteps(value: unknown): VideoSteps | undefined {
  if (typeof value !== "number") return undefined;
  return (VIDEO_STEPS as readonly number[]).includes(value)
    ? (value as VideoSteps)
    : undefined;
}

/** 選択肢にある値だけを解像度として通す */
export function normalizeMegapixels(
  value: unknown,
): VideoMegapixels | undefined {
  if (typeof value !== "number") return undefined;
  return (VIDEO_MEGAPIXELS as readonly number[]).includes(value)
    ? (value as VideoMegapixels)
    : undefined;
}

export function isVideoAspect(value: unknown): value is VideoAspect {
  return (
    typeof value === "string" &&
    (VIDEO_ASPECTS as readonly string[]).includes(value)
  );
}

/** 画面のフォームが送ってくる生の値。数値の欄も文字列で届くゆえ、ここで均す */
export interface RawVideoInput {
  prompt: string;
  firstFrameImageId: string;
  /** "image"(Gallery) か "upload"(data/refs の添付)。フォームの生の値じゃ */
  firstFrameKind: string;
  /** 最後のコマは任意じゃ。空文字なら「指定なし」を意味する */
  lastFrameImageId: string;
  lastFrameKind: string;
  /** "frames"(終始) か "reference"(合成)。省くか空なら終始じゃ */
  mode?: string;
  seconds: number;
  aspect: string;
  megapixels: number;
  steps: number;
  /** 空文字なら投入のときに乱数を振る */
  seed: string;
}

export type ParsedVideoInput =
  { ok: true; input: VideoGenerationInput } | { ok: false; error: string };

/**
 * フォームの生の値を検め、仕込みと投入に要る形へ均す。
 * 検証をここ一箇所に集めるゆえ、積むときと投入するときで規則が食い違わぬ。
 */
export function parseVideoInput(raw: RawVideoInput): ParsedVideoInput {
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, error: "プロンプトは空にできません" };
  }

  // 絵の効かせ方が先じゃ。最後のコマの規則がこれで変わる
  const mode: VideoMode = isVideoMode(raw.mode) ? raw.mode : DEFAULT_VIDEO_MODE;

  // 最初のコマは任意じゃ。空ならテキストだけで焚く(T2VA)
  const firstFrameImageId =
    typeof raw.firstFrameImageId === "string"
      ? raw.firstFrameImageId.trim()
      : "";
  let firstFrameKind: ReferenceKind | null = null;
  if (firstFrameImageId !== "") {
    if (!isReferenceKind(raw.firstFrameKind)) {
      return { ok: false, error: "最初のコマの出所が不正です" };
    }
    firstFrameKind = raw.firstFrameKind;
  }

  // 最後のコマは任意じゃ。選ばれたなら出所も揃っておらねばならぬ
  const lastFrameImageId =
    typeof raw.lastFrameImageId === "string" ? raw.lastFrameImageId.trim() : "";
  let lastFrameKind: ReferenceKind | null = null;
  if (lastFrameImageId !== "") {
    // 留め先だけを渡す道は無い。テキストのみの依頼に終わりのコマは添えられぬ
    // (合成では 2 枚目は留め先でなく参照ゆえ、この縛りは掛からぬ)
    if (mode === "frames" && firstFrameImageId === "") {
      return {
        ok: false,
        error: "最後のコマは、最初のコマと組み合わせてのみ指定できます",
      };
    }
    if (!isReferenceKind(raw.lastFrameKind)) {
      return { ok: false, error: "最後のコマの出所が不正です" };
    }
    lastFrameKind = raw.lastFrameKind;
  }

  const seconds = normalizeSeconds(raw.seconds);
  if (seconds === undefined) {
    return {
      ok: false,
      error: `尺は ${VIDEO_SECONDS.min}〜${VIDEO_SECONDS.max} 秒の整数で指定してください`,
    };
  }

  if (!isVideoAspect(raw.aspect)) {
    return { ok: false, error: "アスペクト比が不正です" };
  }

  const megapixels = normalizeMegapixels(raw.megapixels);
  if (megapixels === undefined) {
    return {
      ok: false,
      error: `解像度は ${VIDEO_MEGAPIXELS.join(" / ")} MP から選んでください`,
    };
  }

  const steps = normalizeSteps(raw.steps);
  if (steps === undefined) {
    return {
      ok: false,
      error: `step 数は ${VIDEO_STEPS.join(" / ")} から選んでください`,
    };
  }

  let seed: number | undefined;
  const rawSeed = typeof raw.seed === "string" ? raw.seed.trim() : "";
  if (rawSeed !== "") {
    const parsed = Number(rawSeed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { ok: false, error: "seed は 0 以上の整数で指定してください" };
    }
    seed = parsed;
  }

  return {
    ok: true,
    input: {
      prompt,
      firstFrameImageId: firstFrameImageId === "" ? null : firstFrameImageId,
      firstFrameKind,
      lastFrameImageId: lastFrameImageId === "" ? null : lastFrameImageId,
      lastFrameKind,
      mode,
      seconds,
      aspect: raw.aspect,
      megapixels,
      steps,
      seed,
    },
  };
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

/** 投入直後は queue にも history にも現れないことがある。この間は状態を動かさぬ */
const LOST_GRACE_MS = 2 * 60_000;

function skeletonPath(): string {
  const configured = process.env.H3_SKELETON_PATH?.trim();
  if (configured) {
    // 任意のパスを許すと Turbopack がプロジェクト全体を辿るゆえ、明示的に外す
    return path.resolve(/* turbopackIgnore: true */ process.cwd(), configured);
  }
  return path.join(process.cwd(), "h3", "skeleton.json");
}

/**
 * skeleton(API 形式のグラフ)を読む。テンプレートは不動ゆえ、
 * 投入のたびに読み直すだけで汚れぬ。
 */
export function loadSkeleton(): H3Graph {
  const file = skeletonPath();
  let raw: string;
  try {
    raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
  } catch {
    throw new Error(
      `skeleton が読めません: ${file}。リポジトリの h3/skeleton.json を確かめてください`,
    );
  }
  return JSON.parse(raw) as H3Graph;
}

/** 投入の結果。`note` は oMLX の解放について画面へ出す一言じゃ */
export interface CreatedVideo {
  video: GeneratedVideo;
  note: string;
}

/**
 * コマに選んだ絵が実在するか。Gallery の絵は DB とファイル、添付は data/refs を見る。
 * 選んだ絵が消えておれば仕込みを作らぬ。
 */
function frameExists(kind: ReferenceKind | null, id: string | null): boolean {
  if (!kind || !id) return false;
  return kind === "upload"
    ? readReference(kind, id) !== undefined
    : getImage(id) !== undefined;
}

/** 選ばれたコマが実在するか。欠けておれば理由を返す(最初のコマは任意じゃ) */
function missingFrameError(input: VideoGenerationInput): string | null {
  if (
    input.firstFrameImageId !== null &&
    !frameExists(input.firstFrameKind, input.firstFrameImageId)
  ) {
    return "最初のコマに選んだ画像が見つかりません";
  }
  if (
    input.lastFrameImageId !== null &&
    !frameExists(input.lastFrameKind, input.lastFrameImageId)
  ) {
    return "最後のコマに選んだ画像が見つかりません";
  }
  return null;
}

/** 積む・積み直すときに添える支度 */
export interface StageOptions {
  /**
   * 頼めば、積んだあと見回りが裏で H3 の型へ整える。
   * contextId とモデルは行に控える
   */
  cleanse?: { contextId?: string | null; llmModel?: string | null } | null;
}

/** フォームが送る整えの指定。済むまで投入も「直す」もできぬ */
export interface CleanseRequest {
  enabled: boolean;
  /** 整えに添えるコンテキスト表。空文字なら添えぬ */
  contextId: string;
  /** 整えに使うモデル(lib/llmModels.ts の id)。空なら既定 */
  llmModel: string;
}

/**
 * 動画の条件を「仕込み」(staged)として 1 本積む。
 *
 * ここでは ComfyUI にも oMLX にも触れぬ。ローカル LLM と ComfyUI は同じ Mac mini の
 * メモリを争うゆえ、LLM が空いておる間に仕込みを重ね、あとで `submitStagedVideos` が
 * まとめて流す——という順序を守るための支度じゃ。
 *
 * 整え(cleanse)を頼んだ場合も待たせぬ。素の本文で行を作り、整えは見回りが
 * 焚き物の切れ目に回す(済めば本文を整え後へ差し替える)。
 */
export function stageVideo(
  input: VideoGenerationInput,
  options: StageOptions = {},
): GeneratedVideo {
  const missing = missingFrameError(input);
  if (missing) throw new Error(missing);

  const cleanse = options.cleanse ?? null;
  const video: GeneratedVideo = {
    id: crypto.randomUUID(),
    title: null,
    prompt: input.prompt,
    firstFrameImageId: input.firstFrameImageId,
    firstFrameKind: input.firstFrameKind,
    lastFrameImageId: input.lastFrameImageId,
    lastFrameKind: input.lastFrameKind,
    mode: input.mode,
    aspect: input.aspect,
    megapixels: input.megapixels,
    seconds: input.seconds,
    frames: framesForSeconds(input.seconds),
    steps: input.steps,
    seed: input.seed ?? null,
    status: "staged",
    comfyPromptId: null,
    error: null,
    cleanseStatus: cleanse ? "pending" : null,
    cleanseContextId: cleanse?.contextId ?? null,
    cleanseLlmModel: cleanse ? normalizeLlmModel(cleanse.llmModel) : null,
    cleanseError: null,
    cleanseStartedAt: null,
    createdAt: new Date().toISOString(),
  };
  insertVideo(video);
  return video;
}

/**
 * 積んだ仕込みを同じ id のまま直す。作成日時を保つゆえ、
 * 直しても投入の順番は入れ替わらぬ。既に投入済みの行、整えが片付いておらぬ行は弾く。
 */
export function restageVideo(
  id: string,
  input: VideoGenerationInput,
  options: StageOptions = {},
): GeneratedVideo {
  const missing = missingFrameError(input);
  if (missing) throw new Error(missing);

  const updated = updateVideoDraft(id, {
    prompt: input.prompt,
    firstFrameImageId: input.firstFrameImageId,
    firstFrameKind: input.firstFrameKind,
    lastFrameImageId: input.lastFrameImageId,
    lastFrameKind: input.lastFrameKind,
    mode: input.mode,
    aspect: input.aspect,
    megapixels: input.megapixels,
    seconds: input.seconds,
    frames: framesForSeconds(input.seconds),
    steps: input.steps,
    seed: input.seed ?? null,
  });

  const before = getVideo(id);
  if (!updated || !before) {
    throw new Error("この仕込みは見つかりません(もう投入されたか、整え中かや)");
  }

  // 整えの依頼は中身の差し替えが通ったあとで。頼まねば前の整えの痕跡も消す
  if (options.cleanse) {
    requestVideoCleanse(
      id,
      options.cleanse.contextId ?? null,
      normalizeLlmModel(options.cleanse.llmModel),
    );
  } else {
    clearVideoCleanse(id);
  }

  const video = getVideo(id);
  if (!video) throw new Error("この仕込みは見つかりません(もう投入されたかや)");
  return video;
}

/**
 * 仕込み 1 本を ComfyUI に積み、行を「待ち」へ進める。
 * oMLX の解放は束の頭で済ませておるゆえ、ここでは触れぬ。
 */
async function submitStagedOne(video: GeneratedVideo): Promise<void> {
  // 合成では 2 枚は参照(<Picture 1>, <Picture 2>)じゃ。終始なら最初と最後のコマ
  const reference = video.mode === "reference";

  // 1 枚目は任意じゃ。無ければ絵を送らず、テキストだけで焚く
  let uploaded: string | null = null;
  if (video.firstFrameKind && video.firstFrameImageId) {
    const png = readReference(video.firstFrameKind, video.firstFrameImageId);
    if (!png) {
      throw new Error(
        reference
          ? "参照 1 に選んだ画像のファイルがありません"
          : "最初のコマに選んだ画像のファイルがありません",
      );
    }
    // 画像を先に送る。名前は動画 ID に揃え、ComfyUI 側でも追えるようにする
    uploaded = await uploadImage(png, `${video.id}.png`);
  }

  // seed はここで初めて確定する(空なら乱数を振り直す)
  const seed = video.seed ?? randomSeed();

  // 2 枚目も任意じゃ。終始なら留め先、合成なら 2 枚目の参照として繋ぐ
  let uploadedLast: string | null = null;
  if (video.lastFrameImageId) {
    const lastPng = readReference(video.lastFrameKind, video.lastFrameImageId);
    if (!lastPng) {
      throw new Error(
        reference
          ? "参照 2 に選んだ画像のファイルがありません"
          : "最後のコマに選んだ画像のファイルがありません",
      );
    }
    uploadedLast = await uploadImage(lastPng, `${video.id}-last.png`);
  }

  const references = [uploaded, uploadedLast].filter(
    (image): image is string => image !== null,
  );

  const graph = applyH3Overrides(loadSkeleton(), {
    prompt: video.prompt,
    mode: video.mode,
    firstFrameImage: reference ? null : uploaded,
    lastFrameImage: reference ? null : uploadedLast,
    referenceImages: reference ? references : null,
    seconds: video.seconds,
    steps: video.steps,
    seed,
    aspect: video.aspect,
    megapixels: video.megapixels,
    prefix: `video/${video.id}`,
  });

  const comfyPromptId = await submitPrompt(graph);
  updateVideoSubmitted(video.id, comfyPromptId, seed);
}

/** 束ねた投入の結果 */
export interface StageSubmitResult {
  /** ComfyUI の queue に積めた本数 */
  submitted: number;
  /** 積めずに仕込みのまま残った品と、その理由 */
  failed: Array<{ label: string; error: string }>;
  /** 束の頭で oMLX をどうしたか(画面に出す一言) */
  note: string;
}

/** 画面に出すための短い呼び名。題名が無ければ本文の頭で代える */
function labelOf(video: GeneratedVideo): string {
  if (video.title) return video.title;
  const head = video.prompt.replace(/\s+/g, " ").trim();
  return head === "" ? "無題" : `${head.slice(0, 20)}…`;
}

/** 仕込みを古い順(積んだ順)に取り出す */
function stagedVideos(): GeneratedVideo[] {
  return listVideos()
    .filter((video) => video.status === "staged")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** 整えの見回り。これを過ぎても `整え中` なら宙吊りと見なす(LLM の時限に余裕を足した) */
const CLEANSE_STALE_MS = 5 * 60_000;

/**
 * 整えを見回る。1 回につき 1 本だけ、積んだ順に回す。
 *
 * - 宙吊り(`整え中` のまま時限を過ぎた品)は失敗に落とす——サーバが途中で
 *   落ちた合図ゆえ、黙って同じ轍を踏み直さず、人が「直す」から決める
 * - 門: 焚き場が空いておるときだけ。動画が焚かれておれば勿論、画像の焚きや
 *   整えが走っておっても待つ(炉は一つじゃ)
 */
export async function runPendingCleanse(): Promise<void> {
  const staged = stagedVideos();
  if (staged.length === 0) return;

  // 宙吊りの始末を先に。本文は素のまま残っておるゆえ、捻じ曲げずに失敗で止める
  for (const video of staged) {
    if (video.cleanseStatus !== "running") continue;
    const age = Date.now() - Date.parse(video.cleanseStartedAt ?? "");
    if (Number.isFinite(age) && age < CLEANSE_STALE_MS) continue;
    failVideoCleanse(
      video.id,
      "整えが途中で止まりました(サーバが再起動したか)。「直す」からやり直してください",
    );
  }

  const waiting = staged.filter((video) => video.cleanseStatus === "pending");
  if (waiting.length === 0) return;

  // 門: 焚き場が空いておるか。自分の行と ComfyUI の queue の両方を見る
  if (!hearthFreeForCleanse()) return;

  let queue: ComfyQueue;
  try {
    queue = await getQueue();
  } catch {
    // ComfyUI に繋がらぬ間は待つ。整えの失敗にはせぬ(相手の都合じゃ)
    return;
  }
  if (queue.running.length > 0 || queue.pending.length > 0) return;

  const target = waiting[0];

  // 同じ行を二つの見回りが掴まぬよう、`pending` のときだけ `整え中` へ進める
  if (!startVideoCleanse(target.id, new Date().toISOString())) return;

  try {
    const context = target.cleanseContextId
      ? getContextTemplate(target.cleanseContextId)?.content
      : undefined;
    // 終始なら 1 コマ目だけを、合成なら 2 枚とも見せる——見せぬ絵は本文で名指せぬ
    const slots =
      target.mode === "reference"
        ? [
            { kind: target.firstFrameKind, id: target.firstFrameImageId },
            { kind: target.lastFrameKind, id: target.lastFrameImageId },
          ]
        : [{ kind: target.firstFrameKind, id: target.firstFrameImageId }];

    const images: string[] = [];
    for (const slot of slots) {
      if (!slot.kind || !slot.id) continue;
      const dataUrl = await referenceDataUrl(slot.kind, slot.id);
      if (dataUrl) images.push(dataUrl);
    }

    const prompt = await cleanseVideoPrompt(target.prompt, {
      context,
      seconds: target.seconds,
      images,
      reference: target.mode === "reference",
      llmModel: target.cleanseLlmModel ?? undefined,
    });
    finishVideoCleanse(target.id, prompt);
  } catch (e) {
    failVideoCleanse(target.id, e instanceof Error ? e.message : String(e));
  }
}

/**
 * 仕込みをまとめて ComfyUI の queue へ積む。ComfyUI は積んだ順に流すゆえ、
 * 仕込んだ順(古い順)に投入する。
 *
 * oMLX を降ろすのは束の頭で一度だけじゃ。LLM を降ろしたまま N 本を焚くのが
 * この仕組みの狙いゆえ、1 本ごとに降ろしては意味がない。
 *
 * 門②: 整えが片付いておらぬ品が一つでもあれば投げぬ。LLM を走らせたまま
 * oMLX を降ろせば、その整えが途中で死ぬゆえな。
 *
 * deliberate: 束の途中で ComfyUI に繋がらなくなったら、残りは手を付けずに
 * 積んだまま返す(相手の都合ゆえ、1 本ずつ空振りを重ねぬ)。画像の不在など
 * その品の事情なら、その 1 本に理由を残して残りは流す。
 */
export async function submitStagedVideos(
  ids?: string[],
): Promise<StageSubmitResult> {
  const all = stagedVideos();
  const open = all.filter((video) => isCleanseOpen(video.cleanseStatus));
  if (open.length > 0) {
    throw new Error(
      `整え待ち・整え中の品が ${open.length} 本あるゆえ、片付くまで投入できません`,
    );
  }

  const wanted = ids ? new Set(ids) : null;
  const targets = wanted ? all.filter((video) => wanted.has(video.id)) : all;
  if (targets.length === 0) {
    throw new Error("投入する仕込みがありません");
  }

  // 焚き場は一つじゃ。画像の焚き中に ComfyUI を走らせれば OOM じゃし、
  // 整えが走っておる最中に LLM を降ろせばその整えが途中で死ぬ
  if (imageInFlight() || cleanseInFlight()) {
    throw new Error(
      "焚き場が塞がっております(画像の焚きか整えが走っておる)。片付くまで待ってから投入してください",
    );
  }

  // ComfyUI は同じ Mac mini のメモリを総取りする。LLM のモデルが載ったままだと
  // 尺の長い生成が OOM で落ちるゆえ、先に降ろしてから投入する
  const unloaded = await unloadLocalLlmModels();

  const failed: StageSubmitResult["failed"] = [];
  let submitted = 0;

  for (const video of targets) {
    try {
      await submitStagedOne(video);
      submitted += 1;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      updateVideoState(video.id, { status: "staged", error: message });
      failed.push({ label: labelOf(video), error: message });
      if (e instanceof ComfyConnectionError) break;
    }
  }

  return { submitted, failed, note: unloaded.message };
}

/**
 * 仕込みを 1 本つくって、そのまま投入する(「もう一度」の道じゃ)。
 * mp4 はまだ無い(完成は 30 分後じゃ)。
 */
export async function createVideo(
  input: VideoGenerationInput,
): Promise<CreatedVideo> {
  const staged = stageVideo(input);
  const result = await submitStagedVideos([staged.id]);

  const failure = result.failed[0];
  if (failure) throw new Error(failure.error);

  const video = getVideo(staged.id);
  if (!video) throw new Error("投入した動画の行が見つかりません");

  return { video, note: result.note };
}

/** 失敗の理由を history の messages から拾う */
function summarizeFailure(entry: ComfyHistoryEntry): string {
  const messages = Array.isArray(entry.status?.messages)
    ? entry.status.messages
    : [];

  for (const message of messages) {
    if (!Array.isArray(message) || message.length < 2) continue;
    const payload = message[1] as {
      node_id?: string;
      exception_message?: string;
    };
    if (payload?.exception_message) {
      return [payload.node_id, payload.exception_message]
        .filter(Boolean)
        .join(": ");
    }
  }

  return "ComfyUI が失敗を報告しました(理由は履歴に残っておりません)";
}

/** 片付いたか。仕込みは ComfyUI に居らぬゆえ、見回しに行く先ではない */
function isSettled(video: GeneratedVideo): boolean {
  return video.status !== "queued" && video.status !== "running";
}

/** 同じ行を二つの見回りが握らぬよう、プロセス内で扉を置く(行の排他は DB が持つ) */
let polling = false;

/**
 * 見回り 1 回分。完成品の回収と、整えを順に進める。
 *
 * 呼ぶのは 2 か所 — 一覧を開いておるブラウザと、サーバの時計じゃ。
 * 動画側の失敗(ComfyUI に繋がらぬ等)は呼び手へ返しつつ、整えは必ず試す。
 * 整えは自分で門を判断するゆえ、動画の不調で巻き添えにせぬ。
 */
export async function pollVideos(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    let failed: unknown = null;
    try {
      await syncVideos();
    } catch (e) {
      failed = e;
    }

    await runPendingCleanse();

    if (failed) throw failed;
  } finally {
    polling = false;
  }
}

/**
 * 未完了の動画だけ ComfyUI に問い、状態を進め、完成品を回収する。
 * 一覧を開いておる間、クライアントが繰り返し呼ぶ。
 */
export async function syncVideos(): Promise<void> {
  const unsettled = listVideos().filter((video) => !isSettled(video));
  if (unsettled.length === 0) return;

  // ComfyUI に繋がらぬときは状態を動かさぬ(勝手に失敗にせぬ)
  const queue = await getQueue();

  for (const video of unsettled) {
    const promptId = video.comfyPromptId;
    if (!promptId) {
      updateVideoState(video.id, {
        status: "failed",
        error: "ComfyUI の prompt_id が残っておりません",
      });
      continue;
    }

    if (queue.running.includes(promptId)) {
      if (video.status !== "running") {
        updateVideoState(video.id, { status: "running", error: null });
      }
      continue;
    }

    if (queue.pending.includes(promptId)) {
      if (video.status !== "queued") {
        updateVideoState(video.id, { status: "queued", error: null });
      }
      continue;
    }

    const entry = await getHistory(promptId);

    if (!entry) {
      const age = Date.now() - Date.parse(video.createdAt);
      if (age < LOST_GRACE_MS) continue;
      updateVideoState(video.id, {
        status: "failed",
        error:
          "ComfyUI の待ち行列にも履歴にも見つかりません(ComfyUI を再起動したか)",
      });
      continue;
    }

    if (entry.status?.status_str !== "success") {
      updateVideoState(video.id, {
        status: "failed",
        error: summarizeFailure(entry),
      });
      continue;
    }

    try {
      const { data } = await downloadVideo(entry);
      saveVideoFile(video.id, data);
      updateVideoState(video.id, { status: "succeeded", error: null });
    } catch (e) {
      updateVideoState(video.id, {
        status: "failed",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/**
 * 未完了の動画を取り消す。待ちなら行列から外し、実行中なら止める。
 * 既に終わっておれば何もせず弾く(画面を更新させるためじゃ)。
 */
export async function cancelVideo(id: string): Promise<void> {
  const video = getVideo(id);
  if (!video) throw new Error("動画が見つかりません");
  if (isSettled(video)) throw new Error("この動画は既に終わっております");

  const promptId = video.comfyPromptId;
  if (!promptId) throw new Error("ComfyUI の prompt_id が残っておりません");

  const queue = await getQueue();
  if (queue.pending.includes(promptId)) {
    await deleteQueued(promptId);
  } else if (queue.running.includes(promptId)) {
    await interrupt();
  } else {
    // 既に終わっておる。状態は見回りに任せ、ここでは書き換えぬ
    throw new Error("この動画は既に終わっております(画面を更新してください)");
  }

  updateVideoState(id, { status: "canceled", error: null });
}

/**
 * 同じ条件でもう一度投入する。seed は引き直すゆえ、
 * 同じ絵から違う動きを試すのに使える。
 */
export async function retryVideo(id: string): Promise<CreatedVideo> {
  const video = getVideo(id);
  if (!video) throw new Error("動画が見つかりません");

  return createVideo({
    prompt: video.prompt,
    firstFrameImageId: video.firstFrameImageId,
    firstFrameKind: video.firstFrameKind,
    lastFrameImageId: video.lastFrameImageId,
    lastFrameKind: video.lastFrameKind,
    mode: video.mode,
    seconds: video.seconds,
    aspect: video.aspect,
    megapixels: video.megapixels,
    steps: video.steps,
  });
}
