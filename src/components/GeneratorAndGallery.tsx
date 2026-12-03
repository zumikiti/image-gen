"use client";

import { useEffect, useState } from "react";
import type { ContextTemplate, GeneratedImage, Generation } from "@/lib/types";
import { GenerationForm, type ReferenceSelection } from "./GenerationForm";
import { Gallery } from "./Gallery";
import { StagedGenerations } from "./StagedGenerations";

interface GeneratorAndGalleryProps {
  images: GeneratedImage[];
  contexts: ContextTemplate[];
  /** 未完の Generation(仕込み・待ち・焚き中・失敗)。Gallery には混ぜぬ */
  generations: Generation[];
}

/** トーストを出しておく時間 */
const TOAST_DURATION_MS = 2500;

/** seq は同じ文言を続けて出したときも表示時間を測り直すための番号 */
type Toast = { message: string; seq: number };

/**
 * 生成フォームとギャラリーの共通の親。
 * 「プロンプトを再利用」はフォームの入力欄とギャラリーのカードの両方に跨るため、
 * テキストエリアの値をここで保持して双方に配る。
 */
export function GeneratorAndGallery({
  images,
  contexts,
  generations,
}: GeneratorAndGalleryProps) {
  const [prompt, setPrompt] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  /**
   * 参考画像。フォームと Gallery のモーダルの両方から添えられるゆえ、
   * ここで持つ(プロンプトと同じ理屈じゃ)。
   */
  const [reference, setReference] = useState<ReferenceSelection | null>(null);
  /** モーダルから添えた回数。変わったらフォームが参考画像の欄を開く */
  const [revealReference, setRevealReference] = useState(0);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  /**
   * 流し込んだら true、上書き確認で取り止めたら false。
   * 呼び出し側(モーダル)は、適用できたときだけ閉じる。
   */
  const handleReusePrompt = (next: string): boolean => {
    // 入力済みの内容を黙って捨てない。上書きの可否を利用者に委ねる
    if (
      prompt.trim() !== "" &&
      !window.confirm("入力中のプロンプトを上書きしますか?")
    ) {
      return false;
    }
    setPrompt(next);
    setToast((prev) => ({
      message: "プロンプトを再利用しました",
      seq: (prev?.seq ?? 0) + 1,
    }));
    return true;
  };

  /** モーダルから参考画像に添える。フォームへ戻して欄を開く */
  const handleUseAsReference = (image: GeneratedImage) => {
    setReference({ kind: "image", id: image.id });
    setRevealReference((seq) => seq + 1);
    setToast((prev) => ({
      message: "参考画像に添えました",
      seq: (prev?.seq ?? 0) + 1,
    }));
    requestAnimationFrame(() => {
      document
        .getElementById("generation-form")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  return (
    <>
      <section className="mb-12">
        <GenerationForm
          prompt={prompt}
          onPromptChange={setPrompt}
          contexts={contexts}
          images={images}
          reference={reference}
          onReferenceChange={setReference}
          revealReference={revealReference}
        />
      </section>

      <StagedGenerations generations={generations} />

      <section>
        <Gallery
          images={images}
          onReusePrompt={handleReusePrompt}
          onUseAsReference={handleUseAsReference}
        />
      </section>

      {toast && (
        // 一覧下部の一括削除バーと重ならぬよう、トーストはその上に出す
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 right-6 z-50 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white shadow-lg dark:bg-zinc-100 dark:text-zinc-900"
        >
          {toast.message}
        </div>
      )}
    </>
  );
}
