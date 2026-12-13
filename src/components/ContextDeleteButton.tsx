"use client";

import { deleteContextAction } from "@/app/actions";

interface ContextDeleteButtonProps {
  id: string;
  name: string;
}

/**
 * コンテキストを消す札。取り返しがつかぬゆえ、押す前に一度尋ねる。
 * 消したあとの行き先(一覧へ戻す)はサーバーアクションが担う。
 */
export function ContextDeleteButton({ id, name }: ContextDeleteButtonProps) {
  return (
    <form action={deleteContextAction.bind(null, id)}>
      <button
        type="submit"
        onClick={(e) => {
          if (!window.confirm(`「${name}」を削除しますか?`)) {
            e.preventDefault();
          }
        }}
        className="px-4 py-2 border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 rounded-md text-sm hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
      >
        削除
      </button>
    </form>
  );
}
