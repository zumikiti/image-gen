/**
 * 焚き場(Hearth)。
 *
 * 画像の焚き(mflux)、動画の焚き(ComfyUI)、どちらの整え(ローカル LLM)も、
 * 同じ Mac のメモリを争う。同居させれば生成が OOM で落ちるか、走っておる整えが
 * 途中で死ぬゆえ、**一度に一つだけ**焚く——その門をここに集める。
 *
 * 門は DB の状態だけを見る(見回りはブラウザとサーバの時計の 2 か所から来るゆえ、
 * プロセス内の印だけでは足りぬ)。その上で、同じ炉を 2 つの見回りが同時に
 * 掴まぬよう、プロセス内の扉 `withHearth` を重ねて置く。
 */

import { listGenerations, listVideos } from "./db";
import { isCleanseOpen } from "./types";

/** ComfyUI に焚き物があるか(待ちも含む。積んだ順に流れるのは向こうじゃ) */
export function videosInFlight(): boolean {
  return listVideos().some(
    (video) => video.status === "queued" || video.status === "running",
  );
}

/** mflux が焚いておるか */
export function imageInFlight(): boolean {
  return listGenerations().some(
    (generation) => generation.status === "running",
  );
}

/** 整えが走っておるか(画像も動画も同じ LLM じゃ) */
export function cleanseInFlight(): boolean {
  return (
    listGenerations().some(
      (generation) => generation.cleanseStatus === "running",
    ) || listVideos().some((video) => video.cleanseStatus === "running")
  );
}

/** 整えが片付いておらぬか(待ちも含む)。焚く前にこれが空でなければならぬ */
export function cleanseWaiting(): boolean {
  return (
    listGenerations().some((generation) =>
      isCleanseOpen(generation.cleanseStatus),
    ) || listVideos().some((video) => isCleanseOpen(video.cleanseStatus))
  );
}

/**
 * 画像を焚く門。焚き物が一つも載っておらず、整えも片付いておるときだけ通す。
 * 整えを待たせるのは、LLM が載ったまま焚けば OOM で落ちるゆえじゃ。
 */
export function hearthFreeForGeneration(): boolean {
  return !videosInFlight() && !imageInFlight() && !cleanseWaiting();
}

/**
 * 整えを回す門。動画が焚かれておる間は LLM を載せられぬゆえ待つ。
 * 自分の整えが走っておるかは見ぬ(見回りは 1 本ずつしか掴まぬ)。
 */
export function hearthFreeForCleanse(): boolean {
  return !videosInFlight() && !imageInFlight() && !cleanseInFlight();
}

/** プロセス内の扉。dev の再評価を跨いで共有する */
const marker = globalThis as { __imageGenHearthBusy?: boolean };

/**
 * 炉を 1 回だけ使う。既に誰かが使っておれば何もせず undefined を返す。
 * 見回りが重なっても、焚きと整えが同時に走ることはない。
 */
export async function withHearth<T>(
  work: () => Promise<T>,
): Promise<T | undefined> {
  if (marker.__imageGenHearthBusy) return undefined;
  marker.__imageGenHearthBusy = true;
  try {
    return await work();
  } finally {
    marker.__imageGenHearthBusy = false;
  }
}
