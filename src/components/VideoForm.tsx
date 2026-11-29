"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  cleanseVideoAction,
  restageVideoAction,
  stageVideoAction,
} from "@/app/actions";
import type { RawVideoInput } from "@/lib/videos";
import { framesForSeconds, secondsForFrames } from "@/lib/h3Graph";
import { H3_PROMPT_TEMPLATE } from "@/lib/h3Prompt";
import { thumbUrl } from "@/lib/thumbnail";
import {
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_VIDEO_STEPS,
  VIDEO_ASPECTS,
  VIDEO_MEGAPIXELS,
  VIDEO_SECONDS,
  VIDEO_STEPS,
  type ContextTemplate,
  type GeneratedVideo,
  type VideoMegapixels,
  type VideoSteps,
} from "@/lib/types";

/** 最初のコマの候補。ピッカーに並べる分だけを渡す */
export interface FirstFrameCandidate {
  id: string;
  title: string | null;
}

/** 一覧の「調整」でフォームへ写す、過去の動画・仕込みの条件 */
export type VideoPrefill = Pick<
  GeneratedVideo,
  | "id"
  | "title"
  | "prompt"
  | "firstFrameImageId"
  | "seconds"
  | "aspect"
  | "megapixels"
  | "steps"
  | "seed"
>;

interface VideoFormProps {
  images: FirstFrameCandidate[];
  contexts: ContextTemplate[];
  /** 画像の詳細から「動かす」で来たときの初期選択 */
  defaultFirstFrameId: string;
  /** 片付いた動画の条件を写して、別の 1 本として仕込む */
  prefill?: VideoPrefill | null;
  /** 積んだ仕込みを直す(`?edit=` で来たとき)。保存は同じ行の上書きになる */
  editing?: VideoPrefill | null;
}

type Phase = "idle" | "cleansing" | "saving";

/**
 * 動画の仕込みフォーム。
 *
 * ここでは ComfyUI に触れず、「焚く前の支度」を積むだけじゃ。
 * ローカル LLM と ComfyUI は同じ Mac mini のメモリを争うゆえ、LLM が空いておる間に
 * 何本も仕込み、あとで一覧からまとめて投入する。
 */
export function VideoForm({
  images,
  contexts,
  defaultFirstFrameId,
  prefill = null,
  editing = null,
}: VideoFormProps) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);

  // 写す元は、上書きする仕込み(`edit=`)が優先じゃ
  const source = editing ?? prefill;
  const editingId = editing?.id ?? null;

  const [prompt, setPrompt] = useState(source?.prompt ?? "");
  const [firstFrameId, setFirstFrameId] = useState(
    source?.firstFrameImageId ?? defaultFirstFrameId,
  );
  const [seconds, setSeconds] = useState<number>(source?.seconds ?? 5);
  const [aspect, setAspect] = useState<string>(
    source?.aspect ?? VIDEO_ASPECTS[0],
  );
  const [megapixels, setMegapixels] = useState<VideoMegapixels>(
    source?.megapixels ?? DEFAULT_VIDEO_MEGAPIXELS,
  );
  const [steps, setSteps] = useState<VideoSteps>(
    source?.steps ?? DEFAULT_VIDEO_STEPS,
  );
  // 条件を引き継いだときは seed も残す。1 つだけ変えて比べられるようにするためじゃ
  const [seed, setSeed] = useState(
    source?.seed != null ? String(source.seed) : "",
  );
  const [useCleanse, setUseCleanse] = useState(false);
  const [contextId, setContextId] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const isPending = phase !== "idle";
  const frames = framesForSeconds(seconds);
  const sourceId = source?.id ?? null;

  // 一覧の下の方を開いておっても、条件を読み込んだらフォームが見える所まで戻る
  useEffect(() => {
    if (!sourceId) return;
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [sourceId]);

  const insertTemplate = () => {
    if (
      prompt.trim() !== "" &&
      !window.confirm("入力中のプロンプトを雛形で置き換えますか?")
    ) {
      return;
    }
    setPrompt(H3_PROMPT_TEMPLATE);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isPending) return;
    setMessage(null);

    let text = prompt.trim();
    if (!text) {
      setMessage({ kind: "error", text: "プロンプトは空にできません" });
      return;
    }
    if (!firstFrameId) {
      setMessage({ kind: "error", text: "最初のコマの画像を選んでください" });
      return;
    }

    // 画像側と同じ調整の口を使う。型を守るのは雛形の役目ゆえ、調整は補助じゃ
    if (useCleanse) {
      setPhase("cleansing");
      const cleansed = await cleanseVideoAction(
        text,
        contextId,
        seconds,
        firstFrameId,
      );
      if (!cleansed.ok) {
        setMessage({ kind: "error", text: cleansed.error });
        setPhase("idle");
        return;
      }
      text = cleansed.prompt;
    }

    setPhase("saving");
    try {
      const raw: RawVideoInput = {
        prompt: text,
        firstFrameImageId: firstFrameId,
        seconds,
        aspect,
        megapixels,
        steps,
        seed,
      };

      const result = editingId
        ? await restageVideoAction(editingId, raw)
        : await stageVideoAction(raw);

      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }

      // 続けて仕込めるよう、本文だけ空ける(画像と重い値は据え置き)。
      // 消した本文を惜しむときは、積んだカードの「調整」で呼び戻せる
      setPrompt("");
      setMessage({
        kind: "ok",
        text: editingId
          ? "仕込み直しました。一覧の「仕込み」からまとめて投入できます"
          : "仕込みに積みました。一覧の「仕込み」からまとめて投入できます",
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
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className="scroll-mt-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-4"
    >
      {editing && (
        <p className="rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
          {`積んだ仕込み${editing.title ? `「${editing.title}」` : ""}を直しておる。保存すれば同じ行が上書きされ、投入の順番は変わらぬ。`}
          <Link
            href="/videos"
            className="ml-2 font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            解除
          </Link>
        </p>
      )}

      {!editing && prefill && (
        <p className="rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
          {`「${prefill.title ?? "無題"}」の条件を読み込んでおる。値を変えて仕込めば、別の 1 本として積まれる。`}
          <Link
            href="/videos"
            className="ml-2 font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            解除
          </Link>
        </p>
      )}

      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            htmlFor="video-prompt"
            className="text-sm font-medium text-foreground"
          >
            プロンプト
          </label>
          <button
            type="button"
            onClick={insertTemplate}
            className="text-xs font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors"
          >
            型の雛形を入れる
          </button>
        </div>
        <textarea
          id="video-prompt"
          name="prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={6}
          placeholder="何がどう動くか、誰が何を言うかを書く。型は「雛形を入れる」から"
          className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-foreground placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:focus:ring-zinc-600 resize-y"
        />
      </div>

      <div>
        <p className="text-sm font-medium text-foreground mb-2">
          最初のコマ(Gallery の画像)
        </p>
        {images.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            まだ画像がありません。先に画像を作ってください
          </p>
        ) : (
          <div className="grid grid-cols-5 sm:grid-cols-8 gap-2">
            {images.map((image) => {
              const selected = image.id === firstFrameId;
              return (
                <button
                  key={image.id}
                  type="button"
                  onClick={() => setFirstFrameId(image.id)}
                  aria-pressed={selected}
                  title={image.title ?? "無題"}
                  className={`relative aspect-square overflow-hidden rounded bg-zinc-100 dark:bg-zinc-800 transition-all ${
                    selected
                      ? "ring-2 ring-zinc-900 dark:ring-zinc-100"
                      : "opacity-80 hover:opacity-100"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={thumbUrl(image.id)}
                    alt={image.title ?? "無題"}
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <label className="text-sm text-foreground">
          <span className="block font-medium mb-1">尺(秒)</span>
          <input
            type="number"
            min={VIDEO_SECONDS.min}
            max={VIDEO_SECONDS.max}
            step={1}
            value={seconds}
            onChange={(e) => setSeconds(Number(e.target.value))}
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1.5 text-sm"
          />
          <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
            {frames} フレーム = {secondsForFrames(frames).toFixed(2)} 秒
          </span>
        </label>

        <label className="text-sm text-foreground">
          <span className="block font-medium mb-1">アスペクト</span>
          <select
            value={aspect}
            onChange={(e) => setAspect(e.target.value)}
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1.5 text-sm"
          >
            {VIDEO_ASPECTS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-foreground">
          <span className="block font-medium mb-1">解像度</span>
          <select
            value={megapixels}
            onChange={(e) =>
              setMegapixels(Number(e.target.value) as VideoMegapixels)
            }
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1.5 text-sm"
          >
            {VIDEO_MEGAPIXELS.map((value) => (
              <option key={value} value={value}>
                {value} MP
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
            小さいほど速い
          </span>
        </label>

        <label className="text-sm text-foreground">
          <span className="block font-medium mb-1">step 数</span>
          <select
            value={steps}
            onChange={(e) => setSteps(Number(e.target.value) as VideoSteps)}
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1.5 text-sm"
          >
            {VIDEO_STEPS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
            少ないほど速いが崩れやすい
          </span>
        </label>

        <label className="text-sm text-foreground">
          <span className="block font-medium mb-1">seed</span>
          <input
            type="text"
            inputMode="numeric"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            placeholder="空なら乱数"
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1.5 text-sm"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={useCleanse}
            onChange={(e) => setUseCleanse(e.target.checked)}
            className="h-4 w-4"
          />
          ローカルLLMで H3 の型に整えてから投入
        </label>

        {useCleanse && (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <span className="text-zinc-500 dark:text-zinc-400">
              コンテキスト
            </span>
            <select
              value={contextId}
              onChange={(e) => setContextId(e.target.value)}
              className="rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-sm"
            >
              <option value="">なし</option>
              {contexts.map((context) => (
                <option key={context.id} value={context.id}>
                  {context.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded bg-zinc-900 dark:bg-zinc-100 px-4 py-2 text-sm font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {phase === "cleansing"
            ? "整えています…"
            : phase === "saving"
              ? editingId
                ? "仕込み直しています…"
                : "積んでいます…"
              : editingId
                ? "仕込み直す"
                : "仕込みに積む"}
        </button>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          ここでは焚かぬ。投入は一覧の「仕込み」からまとめて行う
        </span>
      </div>

      {message && (
        <div role="status">
          <p
            className={`text-sm ${
              message.kind === "ok"
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-red-600 dark:text-red-400"
            }`}
          >
            {message.text}
          </p>
        </div>
      )}
    </form>
  );
}
