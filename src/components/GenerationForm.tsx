"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { restageGenerationAction, stageGenerationAction } from "@/app/actions";
import {
  DEFAULT_LLM_MODEL_ID,
  LLM_MODELS,
  normalizeLlmModel,
} from "@/lib/llmModels";
import { MODEL_CATALOG, DEFAULT_MODEL_ID, findModel } from "@/lib/models";
import {
  DEFAULT_REFERENCE_MODE,
  REFERENCE_MODES,
  findReferenceMode,
  isReferenceMode,
} from "@/lib/referenceModes";
import { thumbUrl } from "@/lib/thumbnail";
import {
  DEFAULT_IMAGE_STRENGTH,
  GENERATION_COUNT,
  type ContextTemplate,
  type GeneratedImage,
  type Generation,
  type ReferenceMode,
} from "@/lib/types";
import { ImagePickerSheet } from "./ImagePickerSheet";

/**
 * 添える参考画像。Gallery の絵、既に控えた添付(編集中)、
 * これから送るファイルの 3 つじゃ。状態は親が持ち、フォームと Gallery で共有する
 * (モーダルの「参考にする」からも添えられるようにするため)。
 */
export type ReferenceSelection =
  | { kind: "image"; id: string }
  | { kind: "upload"; id: string }
  | { kind: "file"; file: File; previewUrl: string };

/** 積んだ仕込みを直すときに写す条件 */
export type GenerationPrefill = Pick<
  Generation,
  | "id"
  | "prompt"
  | "model"
  | "size"
  | "quality"
  | "referenceKind"
  | "referenceId"
  | "imageStrength"
  | "referenceMode"
  | "cleanseStatus"
  | "cleanseLlmModel"
>;

interface GenerationFormProps {
  /** テキストエリアの値。ギャラリーの「プロンプトを再利用」から差し替えられる */
  prompt: string;
  onPromptChange: (value: string) => void;
  /** プロンプト調整に添えるコンテキスト(管理画面 /admin で管理) */
  contexts: ContextTemplate[];
  /** 参考画像の候補(全件・新しい順)。シートで搜す */
  images: GeneratedImage[];
  /** 添えておる参考画像。フォームと Gallery で同じものを指す */
  reference: ReferenceSelection | null;
  onReferenceChange: (next: ReferenceSelection | null) => void;
  /**
   * Gallery のモーダルから添えたときに増える番号。変わったら
   * 参考画像の欄を開いて見せる(自分で選んだときは既に開いておる)
   */
  revealReference?: number;
  /** 積んだ仕込みを直す(`/staged/edit/<id>`)。保存は同じ行の上書きになる */
  editing?: GenerationPrefill | null;
}

const COUNT_OPTIONS = Array.from(
  { length: GENERATION_COUNT.max - GENERATION_COUNT.min + 1 },
  (_, index) => GENERATION_COUNT.min + index,
);

/**
 * 画像の仕込みフォーム。
 *
 * ここでは焚かぬ。条件を積み、焚くのは焚き場(サーバの時計)じゃ。
 * 焚き始めるのは一覧の「投入」から——ゆえに積んだものを確かめてから流せる。
 */
export function GenerationForm({
  prompt,
  onPromptChange,
  contexts,
  images,
  reference,
  onReferenceChange,
  revealReference = 0,
  editing = null,
}: GenerationFormProps) {
  const router = useRouter();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const referenceDetailsRef = useRef<HTMLDetailsElement>(null);
  const [isSheetOpen, setIsSheetOpen] = useState(false);

  const [selectedModelId, setSelectedModelId] = useState(
    editing?.model ?? DEFAULT_MODEL_ID,
  );
  const defaultModel = findModel(editing?.model ?? DEFAULT_MODEL_ID);
  const [selectedSize, setSelectedSize] = useState<string>(
    editing?.size ?? defaultModel?.sizes[0] ?? "",
  );
  const [selectedQuality, setSelectedQuality] = useState<string>(
    editing?.quality ?? defaultModel?.qualities[0] ?? "",
  );
  const [selectedContextId, setSelectedContextId] = useState("");
  const [selectedLlmModel, setSelectedLlmModel] = useState(
    normalizeLlmModel(editing?.cleanseLlmModel ?? DEFAULT_LLM_MODEL_ID),
  );
  const [count, setCount] = useState<number>(1);
  const [useCleanse, setUseCleanse] = useState(false);
  const [referenceMode, setReferenceMode] = useState<ReferenceMode>(
    editing?.referenceMode ?? DEFAULT_REFERENCE_MODE,
  );
  const [strength, setStrength] = useState(
    String(
      editing?.imageStrength ??
        findReferenceMode(editing?.referenceMode ?? DEFAULT_REFERENCE_MODE)
          ?.defaultStrength ??
        DEFAULT_IMAGE_STRENGTH,
    ),
  );

  const [phase, setPhase] = useState<"idle" | "saving">("idle");
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const isPending = phase !== "idle";
  const currentModel = findModel(selectedModelId);
  const editingId = editing?.id ?? null;

  // Reset size/quality when model changes
  useEffect(() => {
    const model = findModel(selectedModelId);
    if (model) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedSize(model.sizes[0]);
      setSelectedQuality(model.qualities[0]);
    }
  }, [selectedModelId]);

  // 入力の長さに合わせて伸び縮みさせる。2 行を下限、上限は CSS(max-h)に任せる
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = "auto";
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${el.scrollHeight + border}px`;
  }, [prompt, editingId]);

  // Gallery のモーダルから添えられたら、欄を開いて見せる
  useEffect(() => {
    if (revealReference === 0) return;
    const details = referenceDetailsRef.current;
    if (details) details.open = true;
  }, [revealReference]);

  /** 添付の選択を差し替える。古い preview の URL はここで捨てる */
  const replaceReference = (next: ReferenceSelection | null) => {
    if (reference?.kind === "file") {
      URL.revokeObjectURL(reference.previewUrl);
    }
    onReferenceChange(next);
  };

  const pickFile = (file: File | null) => {
    if (!file) {
      replaceReference(null);
      return;
    }
    replaceReference({
      kind: "file",
      file,
      previewUrl: URL.createObjectURL(file),
    });
  };

  const clearReference = () => {
    replaceReference(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const selectedImageId = reference?.kind === "image" ? reference.id : null;
  const referencePreview =
    reference?.kind === "image"
      ? thumbUrl(reference.id, 128)
      : reference?.kind === "upload"
        ? `/api/refs/${reference.id}`
        : reference?.kind === "file"
          ? reference.previewUrl
          : null;

  const modeDefinition = findReferenceMode(referenceMode);

  // 効かせ方を選んだら、その既定の縛りを入れる(その後で人が直せる)
  const pickMode = (id: string) => {
    if (!isReferenceMode(id)) return;
    setReferenceMode(id);
    const picked = findReferenceMode(id);
    if (picked) setStrength(String(picked.defaultStrength));
  };

  // Ctrl/Cmd + Enter で「積む」。Enter 単独は改行のままにする
  const handlePromptKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter" || isPending) return;
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isPending) return;
    setMessage(null);

    const formData = new FormData(e.currentTarget);
    // 添付が届いておればサーバがそちらを優先する(画廊の選択は空にしておく)
    formData.set(
      "referenceKind",
      reference ? (reference.kind === "file" ? "upload" : reference.kind) : "",
    );
    formData.set(
      "referenceId",
      reference && reference.kind !== "file" ? reference.id : "",
    );
    if (reference?.kind === "file") {
      formData.set("referenceFile", reference.file);
    }
    formData.set("count", String(count));
    formData.set("cleanse", useCleanse ? "on" : "off");
    formData.set("llmModel", selectedLlmModel);

    setPhase("saving");
    try {
      const result = editingId
        ? await restageGenerationAction(editingId, formData)
        : await stageGenerationAction(formData);

      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }

      // 上書きしたなら一覧へ戻す。編集のまま居座ると、続けて積んだつもりの
      // 本文がまた同じ行を潰してしまうゆえじゃ
      if (editingId) {
        router.push("/");
        return;
      }

      // 続けて積めるよう、本文と参考画像だけ空ける(重い値は据え置き)
      onPromptChange("");
      clearReference();
      setMessage({
        kind: "ok",
        text: useCleanse
          ? "積みました。整えが済むと N 行に開くゆえ、見てから投入してください"
          : "仕込みに積みました。下の「仕込み」からまとめて投入できます",
      });
      router.refresh();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPhase("idle");
    }
  };

  return (
    <div
      id="generation-form"
      className="scroll-mt-4 bg-white dark:bg-zinc-900 rounded-lg shadow p-4 border border-zinc-200 dark:border-zinc-800"
    >
      {editingId && (
        <p className="mb-3 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
          積んだ仕込みを直しておる。保存すれば同じ行が上書きされ、焚かれる順番は変わらぬ。
          <Link
            href="/"
            className="ml-2 font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            解除
          </Link>
        </p>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        {/* 常時表示: プロンプト / 枚数 / サイズ / 焚く。タイトルは生成時には訊かず、後から付ける */}
        <div className="flex flex-col sm:flex-row gap-3 sm:items-start">
          <div className="flex-1">
            <label htmlFor="prompt" className="sr-only">
              プロンプト
            </label>
            <textarea
              id="prompt"
              name="prompt"
              ref={promptRef}
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              onKeyDown={handlePromptKeyDown}
              required
              rows={2}
              placeholder="生成したい画像について説明してください… (Ctrl/⌘+Enter で積む)"
              className="w-full min-h-[4.5rem] max-h-64 px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 resize-y overflow-y-auto"
              disabled={isPending}
            />
          </div>

          <div className="flex gap-2 sm:flex-col sm:w-40">
            {!editingId && (
              <div className="flex-1 sm:w-full">
                <label htmlFor="count" className="sr-only">
                  枚数
                </label>
                <select
                  id="count"
                  name="count"
                  value={count}
                  onChange={(e) => setCount(Number(e.target.value))}
                  disabled={isPending}
                  className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                >
                  {COUNT_OPTIONS.map((value) => (
                    <option key={value} value={value}>
                      {value} 枚
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex-1 sm:w-full">
              <label htmlFor="size" className="sr-only">
                サイズ
              </label>
              <select
                id="size"
                name="size"
                value={selectedSize}
                onChange={(e) => setSelectedSize(e.target.value)}
                disabled={isPending}
                className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
              >
                {currentModel?.sizes.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={isPending}
              className="flex-1 sm:w-full flex items-center justify-center gap-2 py-2 px-4 bg-blue-600 dark:bg-blue-500 text-white font-medium text-sm rounded-md hover:bg-blue-700 dark:hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isPending ? "…" : editingId ? "保存" : "積む"}
            </button>
          </div>
        </div>

        {/* 参考画像: 普段は閉じておく。添えれば img2img になる */}
        <details
          ref={referenceDetailsRef}
          className="rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/50 px-3 py-2"
        >
          <summary className="cursor-pointer select-none text-sm font-medium text-zinc-600 dark:text-zinc-300">
            参考画像
            {referencePreview && (
              <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                (添えておる)
              </span>
            )}
          </summary>

          <div className="mt-3 space-y-3">
            <div className="flex items-start gap-3">
              {referencePreview ? (
                <div className="shrink-0 w-16 h-16 overflow-hidden rounded border border-zinc-200 dark:border-zinc-700">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={referencePreview}
                    alt="参考画像"
                    className="w-full h-full object-cover"
                  />
                </div>
              ) : (
                <div className="shrink-0 w-16 h-16 flex items-center justify-center rounded border border-dashed border-zinc-300 dark:border-zinc-700 text-[10px] text-zinc-400">
                  なし
                </div>
              )}

              <div className="flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="cursor-pointer rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs font-medium text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-700">
                    ファイルを選ぶ
                    <input
                      ref={fileRef}
                      type="file"
                      name="referenceFile"
                      accept="image/*"
                      disabled={isPending}
                      onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
                      className="hidden"
                    />
                  </label>
                  {referencePreview && (
                    <button
                      type="button"
                      onClick={clearReference}
                      disabled={isPending}
                      className="rounded px-2 py-1 text-xs font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200"
                    >
                      外す
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsSheetOpen(true)}
                    disabled={isPending}
                    className="rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs font-medium text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-700 disabled:opacity-50"
                  >
                    Gallery から選ぶ
                  </button>
                  <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                    全件から検索して選べる。添えると img2img になる
                  </span>
                </div>

                <div>
                  <label
                    htmlFor="referenceMode"
                    className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
                  >
                    効かせ方
                  </label>
                  <select
                    id="referenceMode"
                    name="referenceMode"
                    value={referenceMode}
                    onChange={(e) => pickMode(e.target.value)}
                    disabled={isPending}
                    className="w-full px-2 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                  >
                    {REFERENCE_MODES.map((mode) => (
                      <option key={mode.id} value={mode.id}>
                        {mode.label}
                      </option>
                    ))}
                  </select>
                  {modeDefinition && (
                    <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                      {modeDefinition.hint}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="imageStrength"
                    className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
                  >
                    元絵への縛り
                  </label>
                  <input
                    id="imageStrength"
                    name="imageStrength"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={strength}
                    onChange={(e) => setStrength(e.target.value)}
                    disabled={
                      isPending ||
                      !referencePreview ||
                      !modeDefinition?.keepsImage
                    }
                    className="w-20 px-2 py-1 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                  />
                  <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                    {modeDefinition?.keepsImage
                      ? "0〜1。大きいほど元絵に寄る(mflux の流儀じゃ)"
                      : "この効かせ方は絵を焚きに送らぬゆえ、縛りは効かぬ"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </details>

        {/* 詳細設定: 普段は閉じておく */}
        <details className="rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/50 px-3 py-2">
          <summary className="cursor-pointer select-none text-sm font-medium text-zinc-600 dark:text-zinc-300">
            詳細設定
          </summary>

          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="model"
                  className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
                >
                  モデル
                </label>
                <select
                  id="model"
                  name="model"
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  disabled={isPending}
                  className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                >
                  {MODEL_CATALOG.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label} ({model.priceHint})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="quality"
                  className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
                >
                  品質
                </label>
                <select
                  id="quality"
                  name="quality"
                  value={selectedQuality}
                  onChange={(e) => setSelectedQuality(e.target.value)}
                  disabled={isPending}
                  className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
                >
                  {currentModel?.qualities.map((quality) => (
                    <option key={quality} value={quality}>
                      {quality}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="context"
                className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
              >
                コンテキスト
              </label>
              <select
                id="context"
                name="context"
                value={selectedContextId}
                onChange={(e) => setSelectedContextId(e.target.value)}
                disabled={isPending}
                className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
              >
                <option value="">なし</option>
                {contexts.map((context) => (
                  <option key={context.id} value={context.id}>
                    {context.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-zinc-400 dark:text-zinc-500 mt-1">
                プロンプト調整に添えるベースコンテキスト。
                <Link
                  href="/admin"
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  設定画面で管理
                </Link>
              </p>
            </div>

            <div>
              <label
                htmlFor="llmModel"
                className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1"
              >
                LLMモデル
              </label>
              <select
                id="llmModel"
                name="llmModel"
                value={selectedLlmModel}
                onChange={(e) => setSelectedLlmModel(e.target.value)}
                disabled={isPending}
                className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-800 text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 disabled:opacity-50"
              >
                {LLM_MODELS.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}({model.hint})
                  </option>
                ))}
              </select>
              <p className="text-xs text-zinc-400 dark:text-zinc-500 mt-1">
                整えを頼むときに使うローカルLLMのモデル。
              </p>
            </div>

            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                id="cleanse"
                name="cleanse"
                checked={useCleanse}
                onChange={(e) => setUseCleanse(e.target.checked)}
                disabled={isPending}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
              />
              <label htmlFor="cleanse" className="text-sm text-foreground">
                <span className="font-medium">
                  ローカルLLMでプロンプトを整えてから焚く
                </span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {editingId
                    ? "直すときに頼めば、また裏で整え直します"
                    : count > 1
                      ? `この本文から ${count} 通りの案を作り、${count} 行に開きます`
                      : "入力を画像生成向けに書き直してから焚きます(裏で回るゆえ待たせません)"}
                </span>
              </label>
            </div>
          </div>
        </details>

        {/* 送信の結果 */}
        {message && (
          <div
            className={
              message.kind === "ok"
                ? "p-3 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-md"
                : "p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md"
            }
          >
            <p
              className={
                message.kind === "ok"
                  ? "text-emerald-700 dark:text-emerald-400 text-sm"
                  : "text-red-700 dark:text-red-400 text-sm"
              }
            >
              {message.text}
            </p>
          </div>
        )}
      </form>

      {isSheetOpen && (
        <ImagePickerSheet
          images={images}
          selectedId={selectedImageId}
          onSelect={(image) => {
            // 同じ絵をもう一度選んだら外す(グリッドの頃と同じ振る舞いじゃ)
            if (reference?.kind === "image" && reference.id === image.id) {
              replaceReference(null);
            } else {
              replaceReference({ kind: "image", id: image.id });
            }
            setIsSheetOpen(false);
          }}
          onClose={() => setIsSheetOpen(false)}
        />
      )}
    </div>
  );
}
