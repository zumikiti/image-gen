export const dynamic = "force-dynamic";

import Link from "next/link";
import {
  getImage,
  getVideo,
  listContextTemplates,
  listImages,
  listVideos,
} from "@/lib/db";
import {
  VideoForm,
  type FirstFrameCandidate,
  type VideoPrefill,
} from "@/components/VideoForm";
import { VideoList } from "@/components/VideoList";
import type { ContextTemplate, GeneratedVideo } from "@/lib/types";

/** 最初のコマのピッカーに並べる最近の画像の数 */
const PICKER_LIMIT = 24;

export default async function VideosPage({
  searchParams,
}: {
  searchParams: Promise<{ first?: string; from?: string; edit?: string }>;
}) {
  const { first, from, edit } = await searchParams;

  let videos: GeneratedVideo[] = [];
  let contexts: ContextTemplate[] = [];
  let candidates: FirstFrameCandidate[] = [];
  let prefill: VideoPrefill | null = null;
  let editing: VideoPrefill | null = null;

  try {
    videos = listVideos();
    contexts = listContextTemplates();
    candidates = listImages()
      .slice(0, PICKER_LIMIT)
      .map((image) => ({ id: image.id, title: image.title }));

    // 一覧の「調整」で来たなら、その条件をフォームへ写す。
    // `from=` は片付いた動画(別の 1 本として仕込む)、`edit=` は積んだ仕込み(同じ行を直す)
    prefill = typeof from === "string" ? (getVideo(from) ?? null) : null;
    const source = typeof edit === "string" ? getVideo(edit) : undefined;
    if (source && source.status === "staged") {
      editing = source;
    }

    // 「この絵を動かす」で来た画像が最近の分に無ければ、先頭に足して見せる
    const requested =
      editing?.firstFrameImageId ??
      prefill?.firstFrameImageId ??
      (typeof first === "string" ? first : "");
    if (requested !== "" && !candidates.some((c) => c.id === requested)) {
      const image = getImage(requested);
      if (image) {
        candidates = [{ id: image.id, title: image.title }, ...candidates];
      }
    }
  } catch {
    // DB 層が未実装でも画面は開けるようにする(画像側と同じ扱い)
    videos = [];
    contexts = [];
    candidates = [];
    prefill = null;
    editing = null;
  }

  const defaultFirstFrameId =
    editing?.firstFrameImageId ??
    prefill?.firstFrameImageId ??
    (candidates.some((c) => c.id === first)
      ? String(first)
      : (candidates[0]?.id ?? ""));

  return (
    <div className="flex flex-col min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-3xl font-bold tracking-tight text-foreground">
            動画生成
          </h1>
          <Link
            href="/"
            className="text-sm font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
          >
            ← 画像ギャラリー
          </Link>
        </div>

        <section className="mb-10">
          <VideoForm
            key={editing?.id ?? prefill?.id ?? "new"}
            images={candidates}
            contexts={contexts}
            defaultFirstFrameId={defaultFirstFrameId}
            prefill={prefill}
            editing={editing}
          />
        </section>

        <VideoList videos={videos} />
      </main>
    </div>
  );
}
