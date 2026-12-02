"use client";

import { useEffect, useMemo, useState } from "react";
import { matchesQuery } from "@/lib/search";
import { thumbUrl } from "@/lib/thumbnail";
import type { GeneratedImage } from "@/lib/types";
import { useBodyScrollLock } from "./useBodyScrollLock";

interface ImagePickerSheetProps {
  /** 選べる画像(全件)。新しい順で渡される */
  images: GeneratedImage[];
  /** いま添えておる画像。印を付ける */
  selectedId: string | null;
  /** 選んだら即座に閉じる(参考画像は 1 枚じゃ) */
  onSelect: (image: GeneratedImage) => void;
  onClose: () => void;
}

/**
 * Gallery の全件から 1 枚を選ぶシート。
 *
 * 直近の数十枚では古い絵に届かぬゆえ、全件を出して検索で絞る。
 * 画像は既にブラウザへ渡っておるゆえ、追加の取得はせぬ。
 * スマホでは下から立ち上がり、広い画面では中央の dialog になる。
 */
export function ImagePickerSheet({
  images,
  selectedId,
  onSelect,
  onClose,
}: ImagePickerSheetProps) {
  useBodyScrollLock();
  const [query, setQuery] = useState("");

  // 絞り込みはギャラリーと同じ規則(表記ゆれを吸収した部分一致・AND)
  const visible = useMemo(
    () =>
      query.trim() === ""
        ? images
        : images.filter((image) => matchesQuery(image, query)),
    [images, query],
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center sm:justify-center">
      {/* 背景を押せば閉じる */}
      <div
        className="absolute inset-0 bg-black/50"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="参考画像を選ぶ"
        className="relative flex w-full max-h-[85vh] flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl dark:bg-zinc-900 sm:mx-4 sm:max-w-3xl sm:max-h-[75vh] sm:rounded-2xl"
      >
        <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-foreground">
              参考画像を選ぶ
              <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                {visible.length} / {images.length} 枚
              </span>
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="text-zinc-400 hover:text-foreground dark:text-zinc-500 dark:hover:text-zinc-300"
              aria-label="閉じる"
            >
              <svg
                className="h-5 w-5"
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

          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="タイトルとプロンプトで絞り込む"
            className="mt-2 w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm text-foreground placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-zinc-700 dark:bg-zinc-800 dark:placeholder-zinc-500"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {visible.length === 0 ? (
            <p className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
              当たる画像がありません
            </p>
          ) : (
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
              {visible.map((image) => {
                const selected = image.id === selectedId;
                return (
                  <button
                    key={image.id}
                    type="button"
                    onClick={() => onSelect(image)}
                    aria-pressed={selected}
                    title={image.title ?? "無題"}
                    className={`relative aspect-square overflow-hidden rounded bg-zinc-100 transition-all dark:bg-zinc-800 ${
                      selected
                        ? "ring-2 ring-blue-500"
                        : "opacity-90 hover:opacity-100"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={thumbUrl(image.id, 256)}
                      alt={image.title ?? "無題"}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-zinc-200 px-4 py-2 text-center text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          選ぶと添えて閉じます。効かせ方と縛りはフォームで決められます
        </div>
      </div>
    </div>
  );
}
