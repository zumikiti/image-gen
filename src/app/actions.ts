"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  deleteContextTemplate,
  deleteGeneration,
  deleteImage,
  deleteImages,
  deleteVideo,
  getGeneration,
  getImage,
  getVideo,
  insertContextTemplate,
  updateContextTemplate,
  updateImageTitle,
  updateVideoTitle,
} from "@/lib/db";
import { deleteImageFile, deleteVideoFile } from "@/lib/storage";
import type { Generation, VideoGenerationResult } from "@/lib/types";
import { isDeletableGeneration, isDeletableVideo } from "@/lib/types";
import {
  cancelVideo,
  parseVideoInput,
  pollVideos,
  restageVideo,
  retryVideo,
  stageVideo,
  submitStagedVideos,
  type RawVideoInput,
  type StageSubmitResult,
} from "@/lib/videos";
import {
  parseGenerationInput,
  restageGeneration,
  runGenerationCleanse,
  stageGenerations,
  submitGenerations,
  type ImageCleanseRequest,
  type RawGenerationInput,
} from "@/lib/generations";
import { withHearth } from "@/lib/hearth";
import { normalizeLlmModel } from "@/lib/llmModels";
import { saveReference } from "@/lib/refs";
import { draftPixivPost } from "@/lib/pixivDraft";
import type { PixivDraft } from "@/lib/pixiv";
import { normalizeTitle } from "@/lib/title";

type ContextSaveResult = { ok: true } | { ok: false; error: string };
type TitleUpdateResult =
  { ok: true; title: string | null } | { ok: false; error: string };
type GenerationActionResult =
  { ok: true; generations: Generation[] } | { ok: false; error: string };
type VideoActionResult = { ok: true } | { ok: false; error: string };
type SimpleResult = { ok: true } | { ok: false; error: string };
type PixivDraftAction =
  { ok: true; draft: PixivDraft } | { ok: false; error: string };

/** 画面のフォームが送る値を、検められる生の形へ均す */
async function readRawGenerationInput(
  formData: FormData,
): Promise<RawGenerationInput | { error: string }> {
  const file = formData.get("referenceFile");
  let referenceKind = String(formData.get("referenceKind") ?? "");
  let referenceId = String(formData.get("referenceId") ?? "");

  // 添付が届いたら、画廊の選択より優先して控える(画面もどちらか一方しか選ばせぬ)
  if (file instanceof File && file.size > 0) {
    try {
      referenceId = await saveReference(Buffer.from(await file.arrayBuffer()));
      referenceKind = "upload";
    } catch (e) {
      return {
        error: `参考画像を読み込めませんでした: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
  }

  return {
    prompt: String(formData.get("prompt") ?? ""),
    model: String(formData.get("model") ?? ""),
    size: String(formData.get("size") ?? ""),
    quality: String(formData.get("quality") ?? ""),
    count: String(formData.get("count") ?? "1"),
    referenceKind,
    referenceId,
    imageStrength: String(formData.get("imageStrength") ?? ""),
    referenceMode: String(formData.get("referenceMode") ?? ""),
  };
}

/** フォームの整えの指定。モデルは知らぬ id なら既定へ均す */
function readCleanseRequest(formData: FormData): ImageCleanseRequest {
  return {
    enabled: formData.get("cleanse") === "on",
    contextId: String(formData.get("context") ?? ""),
    llmModel: normalizeLlmModel(String(formData.get("llmModel") ?? "")),
  };
}

/** 数値の欄も文字列で届くゆえ、ここで数へ均す(検証は parseVideoInput が担う) */
function readNumber(formData: FormData, name: string): number {
  return Number(formData.get(name) ?? Number.NaN);
}

/**
 * コマの欄(最初・最後)を同じ規則で読む。
 * 添付が届いたら、Gallery の選択より優先して控える(画面もどちらか一方しか選ばせぬ)。
 */
async function readFrameInput(
  formData: FormData,
  name: "firstFrame" | "lastFrame",
  label: string,
): Promise<{ kind: string; id: string } | { error: string }> {
  const file = formData.get(`${name}File`);
  let kind = String(formData.get(`${name}Kind`) ?? "");
  let id = String(formData.get(`${name}Id`) ?? "");

  if (file instanceof File && file.size > 0) {
    try {
      id = await saveReference(Buffer.from(await file.arrayBuffer()));
      kind = "upload";
    } catch (e) {
      return {
        error: `${label}の画像を読み込めませんでした: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
  }

  return { kind, id };
}

/** 動画フォームが送る値を、検められる生の形へ均す */
async function readRawVideoInput(
  formData: FormData,
): Promise<RawVideoInput | { error: string }> {
  const first = await readFrameInput(formData, "firstFrame", "最初のコマ");
  if ("error" in first) return first;

  const last = await readFrameInput(formData, "lastFrame", "最後のコマ");
  if ("error" in last) return last;

  return {
    prompt: String(formData.get("prompt") ?? ""),
    firstFrameImageId: first.id,
    firstFrameKind: first.kind,
    lastFrameImageId: last.id,
    lastFrameKind: last.kind,
    mode: String(formData.get("mode") ?? ""),
    seconds: readNumber(formData, "seconds"),
    aspect: String(formData.get("aspect") ?? ""),
    megapixels: readNumber(formData, "megapixels"),
    steps: readNumber(formData, "steps"),
    seed: String(formData.get("seed") ?? ""),
  };
}

/**
 * 生成フォームから呼ばれるサーバーアクション。条件を仕込みとして積む。
 *
 * 焚くのはサーバの時計じゃゆえ、ここでは生成を待たぬ。投入は仕込みの一覧から。
 */
export async function stageGenerationAction(
  formData: FormData,
): Promise<GenerationActionResult> {
  const raw = await readRawGenerationInput(formData);
  if ("error" in raw) return { ok: false, error: raw.error };

  const parsed = parseGenerationInput(raw);
  if (!parsed.ok) return parsed;

  try {
    const generations = stageGenerations(parsed.input, {
      cleanse: readCleanseRequest(formData),
    });
    revalidatePath("/");
    return { ok: true, generations };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 積んだ仕込みを同じ行のまま直す(`/staged/edit/<id>` の保存先じゃ)。
 * 作成日時を保つゆえ、直しても焚かれる順番は入れ替わらぬ。
 */
export async function restageGenerationAction(
  id: string,
  formData: FormData,
): Promise<GenerationActionResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "仕込みが指定されておりません" };
  }

  const raw = await readRawGenerationInput(formData);
  if ("error" in raw) return { ok: false, error: raw.error };

  const parsed = parseGenerationInput(raw);
  if (!parsed.ok) return parsed;

  try {
    const generation = restageGeneration(id.trim(), parsed.input, {
      cleanse: readCleanseRequest(formData),
    });
    revalidatePath("/");
    return { ok: true, generations: [generation] };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 仕込みを焚き場へ入れる。id を省けば積んだものすべて。
 * 焚き場は古い順ゆえ、積んだ順に流れる。
 */
export async function submitStagedGenerationsAction(
  ids?: string[],
): Promise<SimpleResult & { submitted?: number }> {
  const only =
    Array.isArray(ids) && ids.length > 0
      ? ids.filter((id): id is string => typeof id === "string")
      : undefined;

  const submitted = submitGenerations(only);
  revalidatePath("/");
  return { ok: true, submitted };
}

/**
 * 画像の見回り。整えを 1 回分だけ進める。
 *
 * 焚きはここでは回さぬ——分単位で掛かる生成を HTTP の応答に抱えさせぬためじゃ。
 * 焚くのはサーバの時計(`src/instrumentation.ts`)だけじゃ。
 */
export async function syncGenerationsAction(): Promise<SimpleResult> {
  try {
    await withHearth(() => runGenerationCleanse());
    revalidatePath("/");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 積んだ仕込みを消す。焚き中の 1 枚は止める手立てが無いゆえ残す */
export async function deleteGenerationAction(
  id: string,
): Promise<SimpleResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "仕込みが指定されておりません" };
  }

  const generation = getGeneration(id.trim());
  if (!generation) {
    return { ok: false, error: "仕込みが見つかりません" };
  }

  // 門は UI と同じ規則で置く(状態が変わった後に押された場合に備える)
  if (!isDeletableGeneration(generation.status)) {
    return {
      ok: false,
      error: "焚き中の 1 枚は止められません。片付くまで待ってください",
    };
  }

  deleteGeneration(generation.id);
  revalidatePath("/");
  return { ok: true };
}

/**
 * pixiv 投稿の下書き作成用サーバーアクション(モーダルから呼ばれる)。
 * 画像は生成せず、ローカル LLM に題名・タグ・キャプションを作らせて返す。
 */
export async function draftPixivAction(
  imageId: string,
): Promise<PixivDraftAction> {
  if (typeof imageId !== "string" || imageId.trim() === "") {
    return { ok: false, error: "画像が指定されていません" };
  }

  const image = getImage(imageId.trim());
  if (!image) {
    return { ok: false, error: "画像が見つかりません" };
  }

  try {
    const draft = await draftPixivPost({
      title: image.title,
      prompt: image.prompt,
    });
    return { ok: true, draft };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * タイトルの登録・更新用サーバーアクション(ギャラリーのモーダルから呼ばれる)。
 * 空文字で保存すればタイトル解除(null)になる。
 */
export async function updateTitleAction(
  id: string,
  rawTitle: string,
): Promise<TitleUpdateResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "画像が指定されていません" };
  }

  const titleInput = normalizeTitle(rawTitle);
  if (!titleInput.ok) {
    return { ok: false, error: titleInput.error };
  }

  if (!updateImageTitle(id.trim(), titleInput.title)) {
    return { ok: false, error: "画像が見つかりません" };
  }

  revalidatePath("/");
  return { ok: true, title: titleInput.title };
}

/**
 * 画像削除用サーバーアクション。
 * DB と ストレージの両方から削除してからリバリデートする。
 */
export async function deleteAction(id: string): Promise<void> {
  deleteImage(id);
  deleteImageFile(id);
  revalidatePath("/");
}

/**
 * 一括削除用サーバーアクション。
 * DB は 1 トランザクションで消し、ファイルは件数分だけ消す。
 */
export async function deleteManyAction(ids: string[]): Promise<void> {
  const validIds = ids.filter(
    (id) => typeof id === "string" && id.trim() !== "",
  );
  if (validIds.length === 0) return;

  deleteImages(validIds);
  for (const id of validIds) {
    deleteImageFile(id);
  }
  revalidatePath("/");
}

/**
 * コンテキスト設定の新規登録・更新用サーバーアクション(管理画面から呼ばれる)。
 * formData に id があれば更新、なければ新規作成する。
 */
export async function saveContextAction(
  _prevState: ContextSaveResult | null,
  formData: FormData,
): Promise<ContextSaveResult> {
  const id = formData.get("id");
  const name = formData.get("name");
  const content = formData.get("content");

  if (typeof name !== "string" || !name.trim()) {
    return { ok: false, error: "名前は空にできません" };
  }
  if (typeof content !== "string" || !content.trim()) {
    return { ok: false, error: "本文は空にできません" };
  }

  if (typeof id === "string" && id.trim() !== "") {
    updateContextTemplate(id.trim(), name.trim(), content.trim());
  } else {
    insertContextTemplate(name.trim(), content.trim());
  }

  revalidatePath("/admin");
  revalidatePath("/");
  return { ok: true };
}

/**
 * コンテキスト設定の削除用サーバーアクション。
 * 消した詳細画面に留まらせず、一覧へ戻す。
 */
export async function deleteContextAction(id: string): Promise<void> {
  deleteContextTemplate(id);
  revalidatePath("/admin");
  revalidatePath("/");
  redirect("/admin");
}

/**
 * 動画の条件を仕込み(staged)として積む。
 *
 * ここでは ComfyUI にも oMLX にも触れぬゆえ、動画生成中でも積める。
 * 整え(cleanse)を頼まれても待たせず、素の本文で行を作って
 * 頼みだけを預ける——実際に回すのは一覧の見回りじゃ。
 */
export async function stageVideoAction(
  formData: FormData,
): Promise<VideoGenerationResult> {
  const raw = await readRawVideoInput(formData);
  if ("error" in raw) return { ok: false, error: raw.error };

  const parsed = parseVideoInput(raw);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const cleanse = readCleanseRequest(formData);
  try {
    const video = stageVideo(parsed.input, {
      cleanse: cleanse.enabled
        ? { contextId: cleanse.contextId, llmModel: cleanse.llmModel }
        : null,
    });
    revalidatePath("/videos");
    return { ok: true, video };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 積んだ仕込みを同じ行のまま直す(`/videos/edit/<id>` の保存先じゃ)。
 * 作成日時を保つゆえ、直しても投入の順番は入れ替わらぬ。
 * 整えを頼めば、また裏で回り直す。
 */
export async function restageVideoAction(
  id: string,
  formData: FormData,
): Promise<VideoGenerationResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "仕込みが指定されておりません" };
  }

  const raw = await readRawVideoInput(formData);
  if ("error" in raw) return { ok: false, error: raw.error };

  const parsed = parseVideoInput(raw);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const cleanse = readCleanseRequest(formData);
  try {
    const video = restageVideo(id.trim(), parsed.input, {
      cleanse: cleanse.enabled
        ? { contextId: cleanse.contextId, llmModel: cleanse.llmModel }
        : null,
    });
    revalidatePath("/videos");
    return { ok: true, video };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 仕込みをまとめて ComfyUI の queue へ投入する。
 * 束の頭で oMLX を一度降ろし、あとは積んだ順に流す。
 */
export async function submitStagedVideosAction(ids?: string[]): Promise<
  | {
      ok: true;
      submitted: number;
      failed: StageSubmitResult["failed"];
      note: string;
    }
  | { ok: false; error: string }
> {
  const only =
    Array.isArray(ids) && ids.length > 0
      ? ids.filter((id): id is string => typeof id === "string")
      : undefined;

  try {
    const result = await submitStagedVideos(only);
    revalidatePath("/videos");
    return { ok: true, ...result };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 見回り。完成品の回収と整えの進行をまとめて 1 回分進める。
 * 一覧を開いておる間、クライアントが繰り返し呼ぶ(サーバの時計も同じ口を叩く)。
 */
export async function syncVideosAction(): Promise<VideoActionResult> {
  let error: string | null = null;
  try {
    // 焚き場の扉を閉じてから回す(画像の焚きと重ならぬよう)
    await withHearth(() => pollVideos());
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  revalidatePath("/videos");
  return error === null ? { ok: true } : { ok: false, error };
}

/** 待ち・実行中の動画を取り消す。実行中のものを止めるゆえ、画面で確認を挟む */
export async function cancelVideoAction(
  id: string,
): Promise<VideoActionResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "動画が指定されていません" };
  }

  try {
    await cancelVideo(id.trim());
    revalidatePath("/videos");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 同じ条件でもう一度投入する(seed は引き直す) */
export async function retryVideoAction(
  id: string,
): Promise<VideoGenerationResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "動画が指定されていません" };
  }

  try {
    const created = await retryVideo(id.trim());
    revalidatePath("/videos");
    return { ok: true, video: created.video, note: created.note };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 動画の削除。DB と mp4 の両方を消す(ComfyUI 側の出力は触らぬ) */
export async function deleteVideoAction(
  id: string,
): Promise<VideoActionResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "動画が指定されておりません" };
  }

  const video = getVideo(id.trim());
  if (!video) {
    return { ok: false, error: "動画が見つかりません" };
  }

  // 待ち・生成中を消すと ComfyUI 側に取り残しが出るゆえ、門は UI と同じ規則で置く
  if (!isDeletableVideo(video.status)) {
    return {
      ok: false,
      error:
        "生成が終わった動画だけ削除できます。生成中なら先に取り消してください",
    };
  }

  deleteVideo(video.id);
  deleteVideoFile(video.id);
  revalidatePath("/videos");
  return { ok: true };
}

/** 動画のタイトル。画像と同じ正規化を通す(100 文字、空は未設定) */
export async function updateVideoTitleAction(
  id: string,
  rawTitle: string,
): Promise<TitleUpdateResult> {
  if (typeof id !== "string" || id.trim() === "") {
    return { ok: false, error: "動画が指定されていません" };
  }

  const titleInput = normalizeTitle(rawTitle);
  if (!titleInput.ok) {
    return { ok: false, error: titleInput.error };
  }

  if (!updateVideoTitle(id.trim(), titleInput.title)) {
    return { ok: false, error: "動画が見つかりません" };
  }

  revalidatePath("/videos");
  return { ok: true, title: titleInput.title };
}
