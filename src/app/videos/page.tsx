export const dynamic = "force-dynamic";

import Link from "next/link";
import {
  getVideo,
  listContextTemplates,
  listImages,
  listVideos,
} from "@/lib/db";
import {
  VideoForm,
  type FirstFrameDefault,
  type VideoPrefill,
} from "@/components/VideoForm";
import { VideoList } from "@/components/VideoList";
import type {
  ContextTemplate,
  GeneratedImage,
  GeneratedVideo,
} from "@/lib/types";

export default async function VideosPage({
  searchParams,
}: {
  searchParams: Promise<{ first?: string; from?: string }>;
}) {
  const { first, from } = await searchParams;

  let videos: GeneratedVideo[] = [];
  let contexts: ContextTemplate[] = [];
  let images: GeneratedImage[] = [];
  let prefill: VideoPrefill | null = null;

  try {
    videos = listVideos();
    contexts = listContextTemplates();
    // シートで全件から選べるゆえ、絞らずに渡す
    images = listImages();

    // 一覧の「調整して再実行」で来たなら、その動画の条件をフォームへ写す。
    // 積んだ仕込みを直すのは別ページ(`/videos/edit/<id>`)じゃ——このフォームは常に新規じゃ
    prefill = typeof from === "string" ? (getVideo(from) ?? null) : null;
  } catch {
    // DB 層が未実装でも画面は開けるようにする(画像側と同じ扱い)
    videos = [];
    contexts = [];
    images = [];
    prefill = null;
  }

  // 既定は「未選択」(テキストのみ)じゃ。画像を勝手に選んでおると、
  // テキストだけで焚く道が既定で塞がる。明示的に選ばれたときだけ載せる
  const defaultFirstFrame: FirstFrameDefault | null =
    prefill?.firstFrameKind && prefill.firstFrameImageId
      ? { kind: prefill.firstFrameKind, id: prefill.firstFrameImageId }
      : images.some((c) => c.id === first)
        ? { kind: "image", id: String(first) }
        : null;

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
            key={prefill?.id ?? "new"}
            images={images}
            contexts={contexts}
            defaultFirstFrame={defaultFirstFrame}
            prefill={prefill}
          />
        </section>

        <VideoList videos={videos} />
      </main>
    </div>
  );
}
