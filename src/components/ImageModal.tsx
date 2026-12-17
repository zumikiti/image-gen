"use client";

import { useEffect, useState } from "react";
import { updateTitleAction } from "@/app/actions";
import { findLlmModel } from "@/lib/llmModels";
import { MAX_TITLE_LENGTH } from "@/lib/title";
import type { GeneratedImage } from "@/lib/types";
import { ImageActions } from "./ImageActions";
import { originalUrl } from "@/lib/thumbnail";
import { PixivPostPanel } from "./PixivPostPanel";
import { PromptBlock } from "./PromptBlock";
import { ChevronLeftIcon, ChevronRightIcon, PencilIcon } from "./icons";
import { useBodyScrollLock } from "./useBodyScrollLock";

interface ImageModalProps {
  image: GeneratedImage;
  isDeleting?: boolean;
  /** 表示中の並びで、この画像が何番目か(1 始まり)。見つからねば null */
  position: { current: number; total: number } | null;
  /** 前後が無ければ端じゃ。ボタンは無効になり、キーも効かぬ */
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onReusePrompt: () => void;
  /** この絵を仕込みの参考画像に添える */
  onUseAsReference: () => void;
  onDelete: () => void;
  /** 保存できたタイトルを親へ返す(revalidate では selectedImage が更新されぬため) */
  onTitleUpdated: (title: string | null) => void;
}

export function ImageModal({
  image,
  isDeleting = false,
  position,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onClose,
  onReusePrompt,
  onUseAsReference,
  onDelete,
  onTitleUpdated,
}: ImageModalProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(image.title ?? "");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [isSavingTitle, setIsSavingTitle] = useState(false);

  useBodyScrollLock();

  // Escape は二段構え。編集中なら編集だけを取り消し、モーダルは閉じぬ
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;

      if (isEditingTitle) {
        setIsEditingTitle(false);
        setTitleDraft(image.title ?? "");
        setTitleError(null);
        return;
      }
      onClose();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, isEditingTitle, image.title]);

  // ←→ で前後へ。入力欄にフォーカスがある間は、文字カーソルの移動に譲る
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "ArrowLeft") {
        if (!hasPrevious) return;
        e.preventDefault();
        onPrevious();
        return;
      }
      if (!hasNext) return;
      e.preventDefault();
      onNext();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [hasPrevious, hasNext, onPrevious, onNext]);

  const startEditingTitle = () => {
    setTitleDraft(image.title ?? "");
    setTitleError(null);
    setIsEditingTitle(true);
  };

  const cancelEditingTitle = () => {
    setIsEditingTitle(false);
    setTitleDraft(image.title ?? "");
    setTitleError(null);
  };

  const handleSaveTitle = async () => {
    if (isSavingTitle) return;
    setIsSavingTitle(true);
    setTitleError(null);
    try {
      const result = await updateTitleAction(image.id, titleDraft);
      if (!result.ok) {
        setTitleError(result.error);
        return;
      }
      onTitleUpdated(result.title);
      setIsEditingTitle(false);
    } catch (e) {
      setTitleError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSavingTitle(false);
    }
  };

  const formattedDate = new Date(image.createdAt).toLocaleString("ja-JP");

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      {/* 前後への矢印はパネルの外、画面の左右端に据える。
          狭い画面では画像の端に少しかかるゆえ、内側へ寄せるのじゃ */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPrevious();
        }}
        disabled={!hasPrevious}
        aria-label="前の画像"
        className="absolute left-1 sm:left-6 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-black/40"
      >
        <ChevronLeftIcon className="w-6 h-6 shrink-0" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onNext();
        }}
        disabled={!hasNext}
        aria-label="次の画像"
        className="absolute right-1 sm:right-6 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-black/40"
      >
        <ChevronRightIcon className="w-6 h-6 shrink-0" />
      </button>

      <div
        className="bg-white dark:bg-zinc-900 rounded-lg max-w-3xl w-full max-h-[90vh] overflow-y-auto shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: タイトル(未設定なら「画像詳細」)と編集・閉じる */}
        <div className="sticky top-0 bg-white dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 px-6 py-4">
          <div className="flex items-center justify-between gap-2">
            {isEditingTitle ? (
              <div className="flex flex-1 items-center gap-2">
                <label htmlFor="image-title" className="sr-only">
                  タイトル
                </label>
                <input
                  id="image-title"
                  autoFocus
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveTitle();
                    }
                  }}
                  maxLength={MAX_TITLE_LENGTH}
                  placeholder="タイトル(空で保存すると解除)"
                  disabled={isSavingTitle}
                  className="flex-1 min-w-0 px-3 py-1.5 text-base border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveTitle()}
                  disabled={isSavingTitle}
                  className="shrink-0 px-3 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {isSavingTitle ? "保存中…" : "保存"}
                </button>
                <button
                  type="button"
                  onClick={cancelEditingTitle}
                  disabled={isSavingTitle}
                  className="shrink-0 px-3 py-1.5 text-sm font-medium rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  キャンセル
                </button>
              </div>
            ) : (
              <>
                <h2 className="text-lg font-semibold text-foreground truncate">
                  {image.title ?? "画像詳細"}
                </h2>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={startEditingTitle}
                    className="text-zinc-400 hover:text-foreground dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors"
                    aria-label="タイトルを編集"
                    title="タイトルを編集"
                  >
                    <PencilIcon className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="text-zinc-400 hover:text-foreground dark:text-zinc-500 dark:hover:text-zinc-300 transition-colors"
                    aria-label="Close"
                  >
                    <svg
                      className="w-6 h-6"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                </div>
              </>
            )}
          </div>
          {titleError && (
            <p className="mt-2 text-xs text-red-600 dark:text-red-400">
              {titleError}
            </p>
          )}
        </div>

        {/* Modal body */}
        <div className="p-6 space-y-6">
          {/* Image */}
          <div>
            <div className="bg-zinc-100 dark:bg-zinc-800 rounded-lg overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={originalUrl(image.id)}
                alt={image.title ?? image.prompt}
                className="w-full h-auto"
              />
            </div>
            {/* 何枚目か。端で止まるゆえ、果てまでの残りが測れる */}
            {position && (
              <p className="mt-2 text-center text-xs text-zinc-500 dark:text-zinc-400">
                {position.current} / {position.total}
              </p>
            )}
          </div>

          {/* Prompt */}
          <PromptBlock prompt={image.prompt} />

          {/* Metadata */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wide mb-1">
                モデル
              </p>
              <p className="text-foreground font-medium">{image.model}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wide mb-1">
                サイズ
              </p>
              <p className="text-foreground font-medium">{image.size}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wide mb-1">
                品質
              </p>
              <p className="text-foreground font-medium">{image.quality}</p>
            </div>
            {image.cleanseLlmModel && (
              <div>
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wide mb-1">
                  LLMモデル
                </p>
                <p className="text-foreground font-medium">
                  {findLlmModel(image.cleanseLlmModel)?.label ??
                    image.cleanseLlmModel}
                </p>
              </div>
            )}
            <div>
              <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 uppercase tracking-wide mb-1">
                作成日時
              </p>
              <p className="text-foreground font-medium text-sm">
                {formattedDate}
              </p>
            </div>
          </div>

          {/* pixiv 投稿の下ごしらえ */}
          <PixivPostPanel image={image} />

          {/* Actions (modal footer) */}
          <ImageActions
            onReusePrompt={onReusePrompt}
            onUseAsReference={onUseAsReference}
            onDelete={onDelete}
            videoHref={`/videos?first=${image.id}`}
            isDeleting={isDeleting}
          />
        </div>
      </div>
    </div>
  );
}
