export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getGeneration,
  getImage,
  listContextTemplates,
  listImages,
} from "@/lib/db";
import { EditStagedGeneration } from "@/components/EditStagedGeneration";
import type { ReferenceCandidate } from "@/components/GenerationForm";
import type { ContextTemplate, Generation } from "@/lib/types";
import { isCleanseOpen } from "@/lib/types";

/** 参考画像のピッカーに並べる最近の画像の数(`/` と同じ意じゃ) */
const PICKER_LIMIT = 24;

/**
 * 積んだ仕込みを直すページ。
 *
 * `/` のフォームは常に「新規」ゆえ、上書きはこのページへ分けておる
 * (動画の `/videos/edit/<id>` と同じ理屈じゃ)。同じフォームが URL 一つで
 * 新規と上書きに化けると、直すつもりが無いのに別の品を潰してしまう。
 */
export default async function EditStagedGenerationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let generation: Generation | null = null;
  let contexts: ContextTemplate[] = [];
  let candidates: ReferenceCandidate[] = [];

  try {
    generation = getGeneration(id) ?? null;
    contexts = listContextTemplates();
    candidates = listImages()
      .slice(0, PICKER_LIMIT)
      .map((image) => ({ id: image.id, title: image.title }));

    // 参考にした絵が最近の分に無ければ、先頭に足して見せる
    const referenceId = generation?.referenceId ?? "";
    if (
      generation?.referenceKind === "image" &&
      referenceId !== "" &&
      !candidates.some((candidate) => candidate.id === referenceId)
    ) {
      const image = getImage(referenceId);
      if (image) {
        candidates = [{ id: image.id, title: image.title }, ...candidates];
      }
    }
  } catch {
    // DB 層が未実装でも画面は開けるようにする(画像側と同じ扱い)
    generation = null;
    contexts = [];
    candidates = [];
  }

  if (!generation) notFound();

  // 直せるのは、まだ積んだまま(または失敗)で、整えが片付いておる行だけじゃ。
  // 焚き場に載った行は 404 ではなく、なぜ直せぬかを告げる
  const editable =
    (generation.status === "staged" || generation.status === "failed") &&
    !isCleanseOpen(generation.cleanseStatus);

  if (!editable) {
    const reason = isCleanseOpen(generation.cleanseStatus)
      ? "整えが片付くまで本文が入れ替わり得るゆえ、直せぬ。済めば一覧の「直す」が押せる。"
      : "この行はもう焚き場へ入っておるゆえ、直せぬ。焚き上がるか転ぶまで待ってくれ。";

    return (
      <div className="flex flex-col min-h-screen bg-zinc-50 dark:bg-zinc-950">
        <main className="flex-1 w-full max-w-4xl mx-auto px-4 py-8 sm:px-6 lg:px-8">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            この仕込みは直せぬ
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            {reason}
          </p>
          <Link
            href="/"
            className="mt-6 inline-block text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            ← 画像ギャラリーへ戻る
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
              保存すれば同じ行が上書きされ、焚かれる順番は変わらぬ。
            </p>
          </div>
          <Link
            href="/"
            className="text-sm font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
          >
            ← 画像ギャラリーへ戻る
          </Link>
        </div>

        <EditStagedGeneration
          key={generation.id}
          generation={{
            id: generation.id,
            prompt: generation.prompt,
            model: generation.model,
            size: generation.size,
            quality: generation.quality,
            referenceKind: generation.referenceKind,
            referenceId: generation.referenceId,
            imageStrength: generation.imageStrength,
            referenceMode: generation.referenceMode,
            cleanseStatus: generation.cleanseStatus,
          }}
          images={candidates}
          contexts={contexts}
        />
      </main>
    </div>
  );
}
