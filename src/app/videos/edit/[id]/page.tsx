export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { getImage, getVideo, listContextTemplates, listImages } from "@/lib/db";
import { VideoForm, type FirstFrameCandidate } from "@/components/VideoForm";
import type { ContextTemplate } from "@/lib/types";
import { isCleanseOpen } from "@/lib/types";

/** 最初のコマのピッカーに並べる最近の画像の数(/videos と同じ意じゃ) */
const PICKER_LIMIT = 24;

/**
 * 積んだ仕込みを直すページ。
 *
 * `/videos` のフォームは常に「新規」ゆえ、上書きはこのページへ分けておる。
 * 同じフォームが URL 一つで新規と上書きに化けると、直すつもりが無いのに
 * 別の品を潰してしまう——ゆえに道を分けたのじゃ。
 */
export default async function EditStagedVideoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let video = null;
  let contexts: ContextTemplate[] = [];
  let candidates: FirstFrameCandidate[] = [];

  try {
    video = getVideo(id) ?? null;
    contexts = listContextTemplates();
    candidates = listImages()
      .slice(0, PICKER_LIMIT)
      .map((image) => ({ id: image.id, title: image.title }));

    // 元の画像が最近の分に無ければ、先頭に足して見せる
    const firstFrameId = video?.firstFrameImageId ?? "";
    if (firstFrameId !== "" && !candidates.some((c) => c.id === firstFrameId)) {
      const image = getImage(firstFrameId);
      if (image) {
        candidates = [{ id: image.id, title: image.title }, ...candidates];
      }
    }
  } catch {
    // DB 層が未実装でも画面は開けるようにする(画像側と同じ扱い)
    video = null;
    contexts = [];
    candidates = [];
  }

  // 投入済み・存在せぬ品は直せぬ。すぐ一覧へ戻す
  if (!video || video.status !== "staged") notFound();

  // 整えが走っておる間は本文が入れ替わるゆえ、直す口を開けぬ
  if (isCleanseOpen(video.cleanseStatus)) {
    return (
      <div className="flex flex-col min-h-screen bg-zinc-50 dark:bg-zinc-950">
        <main className="flex-1 w-full max-w-4xl mx-auto px-4 py-8 sm:px-6 lg:px-8">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            この仕込みは整え中じゃ
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            整えが片付くまで本文が入れ替わり得るゆえ、直せぬ。済めば一覧の「直す」が押せる。
          </p>
          <Link
            href="/videos"
            className="mt-6 inline-block text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            ← 動画生成へ戻る
          </Link>
        </main>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">
              仕込みを直す
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              保存すれば同じ行が上書きされ、投入の順番は変わらぬ。
            </p>
          </div>
          <Link
            href="/videos"
            className="text-sm font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
          >
            ← 動画生成へ戻る
          </Link>
        </div>

        <VideoForm
          key={video.id}
          images={candidates}
          contexts={contexts}
          defaultFirstFrameId={
            video.firstFrameImageId ?? candidates[0]?.id ?? ""
          }
          editing={video}
        />
      </main>
    </div>
  );
}
