export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { getContextTemplate } from "@/lib/db";
import { ContextDeleteButton } from "@/components/ContextDeleteButton";
import type { ContextTemplate } from "@/lib/types";

/**
 * コンテキスト設定の詳細。本文を省略せずに読ませ、直す・削除へはここから分ける。
 */
export default async function ContextDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let context: ContextTemplate | null = null;
  try {
    context = getContextTemplate(id) ?? null;
  } catch {
    // DB 層が未実装でも画面は開けるようにする(他のページと同じ扱い)
    context = null;
  }

  if (!context) notFound();

  return (
    <div className="flex flex-col min-h-screen bg-zinc-50 dark:bg-zinc-950">
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 py-8 sm:px-6 lg:px-8">
        <header className="mb-8">
          <Link
            href="/admin"
            className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            ← コンテキスト設定に戻る
          </Link>
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-3xl font-bold tracking-tight text-foreground min-w-0 break-words">
              {context.name}
            </h1>
            {/* 直す・消すは題の右端に寄せ、本文を読む幅を削らぬ */}
            <div className="flex gap-2 shrink-0">
              <Link
                href={`/admin/contexts/${context.id}/edit`}
                className="px-4 py-2 bg-blue-600 dark:bg-blue-500 text-white font-medium text-sm rounded-md hover:bg-blue-700 dark:hover:bg-blue-600 transition-colors"
              >
                編集
              </Link>
              <ContextDeleteButton id={context.id} name={context.name} />
            </div>
          </div>
        </header>

        <section className="bg-white dark:bg-zinc-900 rounded-lg shadow p-4 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-2">
            本文
          </h2>
          <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">
            {context.content}
          </div>
        </section>
      </main>
    </div>
  );
}
