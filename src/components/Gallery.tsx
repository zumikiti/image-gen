"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { deleteAction, deleteManyAction } from "@/app/actions";
import { matchesQuery } from "@/lib/search";
import type { GeneratedImage } from "@/lib/types";
import { BulkDeleteDialog } from "./BulkDeleteDialog";
import { ImageCard } from "./ImageCard";
import { ImageModal } from "./ImageModal";
import {
  ArrowDownTrayIcon,
  CheckIcon,
  CircleCheckIcon,
  MinusCircleIcon,
  TrashIcon,
  XMarkIcon,
} from "./icons";

interface GalleryProps {
  images: GeneratedImage[];
  /** モーダルの「再利用」で、フォームの入力欄へ流し込む。適用したら true */
  onReusePrompt: (prompt: string) => boolean;
  /** モーダルの「参考にする」で、その絵を仕込みの参考画像へ添える */
  onUseAsReference: (image: GeneratedImage) => void;
}

export function Gallery({
  images,
  onReusePrompt,
  onUseAsReference,
}: GalleryProps) {
  const [selectedImage, setSelectedImage] = useState<GeneratedImage | null>(
    null,
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  /**
   * 一括削除の対象。検索語を変えても保持するのじゃ
   * (非表示分も数えるが、確認モーダルが全件タイルを見せる)
   */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  /**
   * 編集モード中だけ選択できる。チェックボックスは置かず、タップで選ぶ
   * (スマホは長押しで入る)
   */
  const [isEditing, setIsEditing] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [, startTransition] = useTransition();

  /** 選択を終了すると選択も捨てる */
  const exitEditing = () => {
    setIsEditing(false);
    setSelectedIds(new Set());
  };

  // Escape は二段構え。確認が開いていればそれを閉じ、次に編集モードを抜ける
  useEffect(() => {
    if (!isEditing) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;

      if (isConfirmOpen) {
        if (isBulkDeleting) return;
        setIsConfirmOpen(false);
        return;
      }
      setIsEditing(false);
      setSelectedIds(new Set());
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isEditing, isConfirmOpen, isBulkDeleting]);

  // 全件が既に手元にあるので、絞り込みはクライアントで済ませる。
  // deliberate: 件数が数千規模になり仮想スクロールやサーバー検索へ移すときは、
  // 検索語の URL 同期(?q=)も併せて考える
  const visibleImages = useMemo(
    () =>
      query.trim() === ""
        ? images
        : images.filter((image) => matchesQuery(image, query)),
    [images, query],
  );

  /**
   * 開いておる画像が、表示中の並びの何番目か。見つからねば -1
   * deliberate: 位置の計算はここに閉じる(画面側にはテストの前例が無い)。
   * 仮想スクロール等でこの画面を試す器を据えるときに lib へ抜き出す
   */
  const selectedIndex = selectedImage
    ? visibleImages.findIndex((image) => image.id === selectedImage.id)
    : -1;

  const showImageAt = (index: number) => {
    const next = visibleImages[index];
    if (!next) return;
    setSelectedImage(next);
  };

  const handleDelete = (image: GeneratedImage) => {
    const confirmed = window.confirm("この画像を削除しますか?");
    if (!confirmed) return;

    // 削除した後に開くのは、削除前の並びでの次の 1 枚。果てなら閉じる。
    // revalidate 後の並びでは消した 1 枚が抜けて位置がずれるゆえ、ここで決める
    const deletedIndex = visibleImages.findIndex((i) => i.id === image.id);
    const nextImage =
      deletedIndex >= 0 ? (visibleImages[deletedIndex + 1] ?? null) : null;

    setDeletingId(image.id);
    startTransition(async () => {
      try {
        await deleteAction(image.id);
        // 削除した画像を開いたままにも、選択にも残さぬ
        setSelectedImage((current) =>
          current?.id === image.id ? nextImage : current,
        );
        setSelectedIds((current) => {
          if (!current.has(image.id)) return current;
          const next = new Set(current);
          next.delete(image.id);
          return next;
        });
      } finally {
        setDeletingId(null);
      }
    });
  };

  /** 長押しで編集モードに入り、その 1 枚を選んだ状態にする */
  const startEditingWith = (id: string) => {
    setIsEditing(true);
    setSelectedIds((current) => new Set(current).add(id));
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  /** 絞り込み中は見えておる分だけを選ぶ。画面と消えるものを一致させる */
  const selectVisible = () => {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const image of visibleImages) next.add(image.id);
      return next;
    });
  };

  const isEveryVisibleSelected =
    visibleImages.length > 0 &&
    visibleImages.every((image) => selectedIds.has(image.id));

  /** 選択した順ではなく、一覧の並び順で見せる */
  const selectedImages = useMemo(
    () => images.filter((image) => selectedIds.has(image.id)),
    [images, selectedIds],
  );

  const handleBulkDelete = () => {
    setIsBulkDeleting(true);
    startTransition(async () => {
      try {
        await deleteManyAction([...selectedIds]);
        // 成功したときだけ閉じる。失敗すれば選択もモーダルも残り、そのまま再実行できる
        // 片付いたら選択モードごと抜ける(選択も exitEditing が空にする)
        exitEditing();
        setIsConfirmOpen(false);
      } finally {
        setIsBulkDeleting(false);
      }
    });
  };

  /**
   * 選択分を 1 つの ZIP にまとめて受け取る。1 枚ずつ保存させると
   * ブラウザに「複数ファイルのダウンロード」を許すよう求められうるゆえ、束ねる
   */
  const handleBulkDownload = async () => {
    setIsDownloading(true);
    try {
      const res = await fetch(
        `/api/images/zip?ids=${[...selectedIds].join(",")}`,
      );
      if (!res.ok) {
        window.alert("まとめてダウンロードできませんでした");
        return;
      }

      // 名前はサーバーが決める(題があればそれ、無ければ id)
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const fileName =
        /filename="([^"]+)"/.exec(disposition)?.[1] ?? "images.zip";

      const url = URL.createObjectURL(await res.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // すぐ剥がすと保存が始まらぬ環境があるゆえ、少し置いてから戻す
      setTimeout(() => URL.revokeObjectURL(url), 60_000);

      // 束ねて渡せたなら用は済んだ。選択モードごと抜ける
      exitEditing();
    } finally {
      setIsDownloading(false);
    }
  };

  /** 上書き確認でキャンセルされた場合はモーダルを閉じない */
  const handleReuse = (image: GeneratedImage) => {
    if (onReusePrompt(image.prompt)) {
      setSelectedImage(null);
    }
  };

  /** 参考画像に添えて閉じる。フォームへ戻るのは親が担う */
  const handleUseAsReference = (image: GeneratedImage) => {
    onUseAsReference(image);
    setSelectedImage(null);
  };

  /**
   * revalidatePath で images props は更新されるが、モーダルが握る selectedImage は
   * 古いままなので、保存できたタイトルをその場で差し替える
   */
  const handleTitleUpdated = (title: string | null) => {
    setSelectedImage((current) => (current ? { ...current, title } : current));
  };

  if (images.length === 0) {
    return (
      <div className="flex items-center justify-center py-16">
        <p className="text-center text-zinc-500 dark:text-zinc-400 text-lg">
          まだ画像がありません
        </p>
      </div>
    );
  }

  return (
    <>
      {/*
       * 選択モードの抜け道。一覧に連れ回らず、画面の左上に貼り付ける。
       * 題と重なるが、札は影付きの不透明じゃゆえ、押す先は見失わぬ
       */}
      {isEditing && (
        <div className="fixed left-3 top-3 z-40">
          <button
            type="button"
            onClick={exitEditing}
            aria-label="選択モードを終了"
            className="flex items-center gap-2 rounded-full bg-blue-100 px-4 py-2 text-sm font-medium text-blue-900 shadow-md hover:bg-blue-200 dark:bg-blue-950 dark:text-blue-100 dark:hover:bg-blue-900 transition-colors"
          >
            <XMarkIcon className="w-4 h-4 shrink-0" />
            {selectedIds.size}
          </button>
        </div>
      )}

      <div className="mb-4 flex items-center gap-3">
        <div className="flex-1">
          <label htmlFor="gallery-search" className="sr-only">
            ギャラリーを検索
          </label>
          <input
            id="gallery-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="タイトル・プロンプトを検索(空白区切りで AND)"
            className="w-full px-3 py-2 text-sm border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400"
          />
        </div>
        {query.trim() !== "" && (
          <p className="whitespace-nowrap text-sm text-zinc-500 dark:text-zinc-400">
            {visibleImages.length} 件
          </p>
        )}
        {!isEditing && (
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            aria-label="画像を選択"
            title="画像を選択"
            className="p-2 rounded-full text-zinc-600 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700 transition-colors"
          >
            <CircleCheckIcon className="w-6 h-6 shrink-0" />
          </button>
        )}
      </div>

      {visibleImages.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16">
          <p className="text-center text-zinc-500 dark:text-zinc-400 text-lg">
            該当する画像がありません
          </p>
          <button
            type="button"
            onClick={() => setQuery("")}
            className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            検索語をクリア
          </button>
        </div>
      ) : (
        <div
          className={`grid grid-cols-2 sm:grid-cols-3 gap-4 ${
            // 下部のバーに最後の行が隠れぬよう、編集モード中は余白を足す
            isEditing ? "pb-32" : ""
          }`}
        >
          {visibleImages.map((image) => (
            <ImageCard
              key={image.id}
              image={image}
              isEditing={isEditing}
              isSelected={selectedIds.has(image.id)}
              onOpen={() => setSelectedImage(image)}
              onToggleSelected={() => toggleSelected(image.id)}
              onLongPress={() => startEditingWith(image.id)}
            />
          ))}
        </div>
      )}

      {isEditing && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white/95 backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-900/95">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3">
            <p className="text-sm font-medium text-foreground">
              {selectedIds.size > 0
                ? `${selectedIds.size} 件選択中`
                : "画像を選ぶ"}
            </p>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {visibleImages.length > 0 && (
                <button
                  type="button"
                  onClick={
                    isEveryVisibleSelected
                      ? () => setSelectedIds(new Set())
                      : selectVisible
                  }
                  aria-label={
                    isEveryVisibleSelected
                      ? "選択を全解除"
                      : `表示中の ${visibleImages.length} 件を選択`
                  }
                  title={
                    isEveryVisibleSelected
                      ? "選択を全解除"
                      : `表示中の ${visibleImages.length} 件を選択`
                  }
                  className="p-2.5 rounded-full text-zinc-600 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700 transition-colors"
                >
                  {isEveryVisibleSelected ? (
                    <MinusCircleIcon className="w-5 h-5 shrink-0" />
                  ) : (
                    <CheckIcon className="w-5 h-5 shrink-0" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handleBulkDownload}
                disabled={selectedIds.size === 0 || isDownloading}
                aria-label={isDownloading ? "準備中" : "ダウンロード"}
                title={isDownloading ? "準備中…" : "ダウンロード"}
                aria-busy={isDownloading}
                className="p-2.5 rounded-full text-zinc-600 hover:bg-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-700 dark:disabled:hover:bg-transparent transition-colors"
              >
                <ArrowDownTrayIcon
                  className={`w-5 h-5 shrink-0 ${isDownloading ? "animate-pulse" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={() => setIsConfirmOpen(true)}
                disabled={selectedIds.size === 0}
                aria-label="選択した画像を削除"
                title="削除"
                className="p-2.5 rounded-full bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-red-600 transition-colors"
              >
                <TrashIcon className="w-5 h-5 shrink-0" />
              </button>
            </div>
          </div>
        </div>
      )}

      {isConfirmOpen && (
        <BulkDeleteDialog
          images={selectedImages}
          isDeleting={isBulkDeleting}
          onCancel={() => setIsConfirmOpen(false)}
          onConfirm={handleBulkDelete}
        />
      )}

      {/* 画像が変われば別の 1 枚じゃ。折り畳みや編集中の下書きを持ち越さぬよう作り直す */}
      {selectedImage && (
        <ImageModal
          key={selectedImage.id}
          image={selectedImage}
          isDeleting={deletingId === selectedImage.id}
          position={
            selectedIndex >= 0
              ? { current: selectedIndex + 1, total: visibleImages.length }
              : null
          }
          hasPrevious={selectedIndex > 0}
          hasNext={
            selectedIndex >= 0 && selectedIndex < visibleImages.length - 1
          }
          onPrevious={() => showImageAt(selectedIndex - 1)}
          onNext={() => showImageAt(selectedIndex + 1)}
          onClose={() => setSelectedImage(null)}
          onReusePrompt={() => handleReuse(selectedImage)}
          onUseAsReference={() => handleUseAsReference(selectedImage)}
          onDelete={() => handleDelete(selectedImage)}
          onTitleUpdated={handleTitleUpdated}
        />
      )}
    </>
  );
}
