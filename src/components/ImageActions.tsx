"use client";

import Link from "next/link";
import { ArrowPathIcon, TrashIcon } from "./icons";

interface ImageActionsProps {
  /** プロンプトを再利用する。上書き確認は呼び出し側が担う */
  onReusePrompt: () => void;
  /** この絵を仕込みの参考画像に添える。閉じるのは呼び出し側が担う */
  onUseAsReference: () => void;
  /** 画像を削除する。確認は呼び出し側が担う */
  onDelete: () => void;
  /** この絵を最初のコマにして動画を作る行き先 */
  videoHref: string;
  isDeleting?: boolean;
}

/**
 * 詳細モーダルの操作ボタン。
 * 一覧のカードは写真とタイトルだけを見せるため、ここはモーダル専用じゃ。
 */
export function ImageActions({
  onReusePrompt,
  onUseAsReference,
  onDelete,
  videoHref,
  isDeleting = false,
}: ImageActionsProps) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        onClick={onReusePrompt}
        className="flex-1 gap-1.5 py-2 px-3 flex items-center justify-center bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700 font-medium text-sm rounded transition-colors"
      >
        <ArrowPathIcon className="w-4 h-4 shrink-0" />
        再利用
      </button>
      <button
        type="button"
        onClick={onUseAsReference}
        className="flex-1 gap-1.5 py-2 px-3 flex items-center justify-center bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700 font-medium text-sm rounded transition-colors"
      >
        参考にする
      </button>
      <Link
        href={videoHref}
        className="flex-1 gap-1.5 py-2 px-3 flex items-center justify-center bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700 font-medium text-sm rounded transition-colors"
      >
        動かす
      </Link>
      <button
        type="button"
        onClick={onDelete}
        disabled={isDeleting}
        className="flex-1 gap-1.5 py-2 px-3 flex items-center justify-center bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/30 disabled:opacity-50 disabled:cursor-not-allowed font-medium text-sm rounded transition-colors"
      >
        <TrashIcon className="w-4 h-4 shrink-0" />
        {isDeleting ? "削除中…" : "削除"}
      </button>
    </div>
  );
}
