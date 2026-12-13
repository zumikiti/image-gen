export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { getContextTemplate } from "@/lib/db";
import { ContextForm } from "@/components/ContextForm";
import type { ContextTemplate } from "@/lib/types";

/**
 * コンテキスト設定を直すページ。
 * 一覧の新規追加フォームと同じ器を遣い、保存が済んだら詳細へ戻す。
 */
export default async function EditContextPage({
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
            href={`/admin/contexts/${context.id}`}
            className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            ← 詳細に戻る
          </Link>
          <h1 className="text-3xl font-bold tracking-tight text-foreground mt-2">
            「{context.name}」を編集
          </h1>
        </header>

        <section className="bg-white dark:bg-zinc-900 rounded-lg shadow p-4 border border-zinc-200 dark:border-zinc-800">
          <ContextForm
            context={context}
            redirectTo={`/admin/contexts/${context.id}`}
          />
        </section>
      </main>
    </div>
  );
}
