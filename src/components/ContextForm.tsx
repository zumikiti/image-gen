"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { saveContextAction } from "@/app/actions";
import type { ContextTemplate } from "@/lib/types";

interface ContextFormProps {
  /** 直す対象。省けば新規追加じゃ */
  context?: ContextTemplate;
  /** 保存が済んだあとの行き先。省けばその場で払い直す */
  redirectTo?: string;
  /** 保存が済んだときに呼ぶ(親がフォームを閉じるなど) */
  onSaved?: () => void;
  /** 取り消しを押したとき。省けば取り消しの札を出さぬ */
  onCancel?: () => void;
}

/**
 * コンテキストの名前と本文を書くフォーム。
 * 一覧の新規追加と、詳細からの直しで同じものを遣う。
 */
export function ContextForm({
  context,
  redirectTo,
  onSaved,
  onCancel,
}: ContextFormProps) {
  const router = useRouter();
  const [saveState, formAction, isPending] = useActionState(
    saveContextAction,
    null,
  );

  // 保存が済んだら、呼び出し元へ片付けを任せてから行き先へ移る
  useEffect(() => {
    if (!saveState?.ok) return;
    onSaved?.();
    if (redirectTo) {
      router.replace(redirectTo);
    } else {
      router.refresh();
    }
  }, [saveState, redirectTo, onSaved, router]);

  return (
    <form key={context?.id ?? "new"} action={formAction} className="space-y-3">
      {context && <input type="hidden" name="id" value={context.id} />}

      <div>
        <label
          htmlFor="context-name"
          className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
        >
          名前
        </label>
        <input
          id="context-name"
          name="name"
          defaultValue={context?.name ?? ""}
          required
          placeholder="例: 油絵調ファンタジー"
          className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400"
        />
      </div>

      <div>
        <label
          htmlFor="context-content"
          className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
        >
          本文
        </label>
        <textarea
          id="context-content"
          name="content"
          defaultValue={context?.content ?? ""}
          required
          rows={8}
          placeholder="画像生成に添えるベースコンテキストを書く(AGENTS.md / SKILL.md 的)"
          className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 resize-y"
        />
      </div>

      {saveState && !saveState.ok && (
        <p className="text-sm text-red-600 dark:text-red-400">
          {saveState.error}
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={isPending}
          className="px-4 py-2 bg-blue-600 dark:bg-blue-500 text-white font-medium text-sm rounded-md hover:bg-blue-700 dark:hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isPending ? "保存中…" : "保存"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            キャンセル
          </button>
        )}
      </div>
    </form>
  );
}
