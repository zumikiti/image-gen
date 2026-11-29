"use client";

import { useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { DocumentDuplicateIcon } from "./icons";

type CopyStatus = "idle" | "copied" | "failed";

/** 折りたたみ時に見せる行数。これを超えたときだけ「全文を表示」を出す */
const PROMPT_CLAMP_CLASS = "line-clamp-3";

/**
 * プロンプトの全文表示とコピー。
 * 画像のモーダルと動画の一覧で同じ見え方にするため、ここへ寄せておる。
 */
export function PromptBlock({ prompt }: { prompt: string }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>("idle");
  const promptRef = useRef<HTMLParagraphElement>(null);

  // 3 行に収まらないときだけ「全文を表示」を出す。折りたたんだ高さで測る
  useEffect(() => {
    const el = promptRef.current;
    if (!el || isExpanded) return;
    setIsOverflowing(el.scrollHeight > el.clientHeight + 1);
  }, [isExpanded, prompt]);

  // 「コピーしました」はしばらくしたら戻す
  useEffect(() => {
    if (copyStatus === "idle") return;
    const timer = setTimeout(() => setCopyStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  const handleCopy = async () => {
    const copied = await copyText(prompt);
    setCopyStatus(copied ? "copied" : "failed");
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-medium text-foreground">プロンプト</h3>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="プロンプトをコピー"
          className="flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
        >
          <DocumentDuplicateIcon className="w-4 h-4 shrink-0" />
          <span aria-live="polite">
            {copyStatus === "copied"
              ? "コピーしました"
              : copyStatus === "failed"
                ? "コピーできません"
                : "コピー"}
          </span>
        </button>
      </div>
      <p
        ref={promptRef}
        className={`text-foreground whitespace-pre-wrap bg-zinc-50 dark:bg-zinc-800 p-3 rounded ${
          isExpanded ? "" : PROMPT_CLAMP_CLASS
        }`}
      >
        {prompt}
      </p>
      {isOverflowing && (
        <button
          type="button"
          onClick={() => setIsExpanded((expanded) => !expanded)}
          className="mt-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
        >
          {isExpanded ? "折りたたむ" : "全文を表示"}
        </button>
      )}
    </div>
  );
}
