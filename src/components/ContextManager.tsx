"use client";

import { useState } from "react";
import Link from "next/link";
import { ContextForm } from "./ContextForm";
import type { ContextTemplate } from "@/lib/types";

interface ContextManagerProps {
  initialContexts: ContextTemplate[];
}

/**
 * コンテキスト設定の一覧と新規追加を担うクライアントコンポーネント。
 * 行は詳細画面への導線に絞り、直す・削除は詳細から選ばせる——
 * 一覧で本文を読み切れぬうえ、取り返しのつかぬ削除を一覧に置かぬためじゃ。
 */
export function ContextManager({ initialContexts }: ContextManagerProps) {
  // 一覧はサーバーコンポーネントが渡す props をそのまま使う。サーバーアクション後の
  // revalidate / router.refresh() で最新の一覧が再配布される。
  const contexts = initialContexts;
  // 新規追加のフォームを開いておるか
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-6">
      {/* 一覧 */}
      <section className="bg-white dark:bg-zinc-900 rounded-lg shadow p-4 border border-zinc-200 dark:border-zinc-800">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold">一覧({contexts.length})</h2>
          {!creating && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="px-3 py-1.5 bg-blue-600 dark:bg-blue-500 text-white font-medium text-sm rounded-md hover:bg-blue-700 dark:hover:bg-blue-600 transition-colors"
            >
              新規追加
            </button>
          )}
        </div>

        {contexts.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            コンテキストはまだありません。「新規追加」から作ってください。
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {contexts.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/admin/contexts/${c.id}`}
                  className="py-3 flex items-center justify-between gap-4 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                >
                  <span className="min-w-0 font-medium">{c.name}</span>
                  <span className="shrink-0 px-3 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-md text-sm">
                    詳細
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 新規追加フォーム */}
      {creating && (
        <section className="bg-white dark:bg-zinc-900 rounded-lg shadow p-4 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold mb-3">新規追加</h2>
          <ContextForm
            onSaved={() => setCreating(false)}
            onCancel={() => setCreating(false)}
          />
        </section>
      )}
    </div>
  );
}
