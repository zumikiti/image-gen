"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { restageVideoAction, stageVideoAction } from "@/app/actions";
import { framesForSeconds, secondsForFrames } from "@/lib/h3Graph";
import {
  H3_PROMPT_TEMPLATE,
  H3_REFERENCE_PROMPT_TEMPLATE,
} from "@/lib/h3Prompt";
import {
  DEFAULT_LLM_MODEL_ID,
  LLM_MODELS,
  normalizeLlmModel,
} from "@/lib/llmModels";
import { frameUrl } from "@/lib/thumbnail";
import { ImagePickerSheet } from "./ImagePickerSheet";
import {
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_VIDEO_MODE,
  DEFAULT_VIDEO_STEPS,
  TURBO_MAX_STEPS,
  VIDEO_ASPECTS,
  VIDEO_MEGAPIXELS,
  VIDEO_MODES,
  VIDEO_SECONDS,
  VIDEO_STEPS,
  usesTurbo,
  type ContextTemplate,
  type GeneratedImage,
  type GeneratedVideo,
  type ReferenceKind,
  type VideoMegapixels,
  type VideoMode,
  type VideoSteps,
} from "@/lib/types";

/**
 * コマに選んだ絵。Gallery の絵、既に控えた添付、これから送るファイルの 3 つじゃ
 * (画像の参考画像と同じ流儀。送る前にプレビューを見せるため、ファイルはまだ控えぬ)。
 */
export type FrameSelection =
  | { kind: "image"; id: string }
  | { kind: "upload"; id: string }
  | { kind: "file"; file: File; previewUrl: string };

/** コマの欄。最初と最後で同じ流儀(選び方・解除)を使う */
type FrameSlot = "first" | "last";

/** 絵の効かせ方の名乗り。フォームでは id ではなく言葉で選ばせる */
const MODE_LABEL: Record<VideoMode, string> = {
  frames: "終始(最初と最後のコマ)",
  reference: "合成(2 枚を 1 つの場面に組む)",
};

const MODE_HINT: Record<VideoMode, string> = {
  frames: "1 枚目から動き始め、2 枚目があればそこへ留める",
  reference:
    "2 枚を <Picture 1> / <Picture 2> として参照させ、1 つの場面に組む(1 コマ目には縛られぬ)",
};

/** コマの欄の名乗り。合成では「参照」と呼び名が変わる */
const SLOT_LABEL: Record<VideoMode, Record<FrameSlot, string>> = {
  frames: { first: "最初のコマ(任意)", last: "最後のコマ(任意)" },
  reference: { first: "参照 1(<Picture 1>)", last: "参照 2(<Picture 2>)" },
};

/** フォームへ渡す既定の最初のコマ */
export type FirstFrameDefault = { kind: ReferenceKind; id: string };

/** 一覧の「調整」でフォームへ写す、過去の動画・仕込みの条件 */
export type VideoPrefill = Pick<
  GeneratedVideo,
  | "id"
  | "title"
  | "prompt"
  | "firstFrameImageId"
  | "firstFrameKind"
  | "lastFrameImageId"
  | "lastFrameKind"
  | "mode"
  | "seconds"
  | "aspect"
  | "megapixels"
  | "steps"
  | "seed"
  | "cleanseLlmModel"
>;

interface VideoFormProps {
  /** 最初のコマの候補(全件・新しい順)。シートで搜す */
  images: GeneratedImage[];
  contexts: ContextTemplate[];
  /** 画像の詳細から「動かす」で来たときの初期選択 */
  defaultFirstFrame: FirstFrameDefault | null;
  /** 片付いた動画の条件を写して、別の 1 本として仕込む */
  prefill?: VideoPrefill | null;
  /** 積んだ仕込みを直す(`/videos/edit/<id>`)。保存は同じ行の上書きになる */
  editing?: VideoPrefill | null;
}

type Phase = "idle" | "saving";

/** 選択のプレビュー URL。ファイルは控える前ゆえ object URL を使う */
function previewUrlOf(selection: FrameSelection | null): string | null {
  if (selection === null) return null;
  return selection.kind === "file"
    ? selection.previewUrl
    : frameUrl(selection.kind, selection.id, 128);
}

/**
 * 選択をフォームの欄へ載せる。添付は送るまで控えぬゆえ、ファイルをそのまま持たせる
 * (サーバが data/refs へ均す)。
 */
function appendFrame(
  formData: FormData,
  name: "firstFrame" | "lastFrame",
  selection: FrameSelection | null,
): void {
  if (selection === null) return;
  if (selection.kind === "file") {
    formData.set(`${name}File`, selection.file);
    return;
  }
  formData.set(`${name}Kind`, selection.kind);
  formData.set(`${name}Id`, selection.id);
}

interface FrameFieldProps {
  label: string;
  hint: string;
  selection: FrameSelection | null;
  /** 未選択のときに枠へ出す一言 */
  emptyLabel: string;
  disabled: boolean;
  canPickGallery: boolean;
  onOpenSheet: () => void;
  onPickFile: (file: File | null) => void;
  /** 最後のコマは任意ゆえ、選ばれておれば解除できる */
  onClear?: () => void;
}

/** コマ 1 つ分の欄。最初と最後で同じ見た目に揃える */
function FrameField({
  label,
  hint,
  selection,
  emptyLabel,
  disabled,
  canPickGallery,
  onOpenSheet,
  onPickFile,
  onClear,
}: FrameFieldProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const preview = previewUrlOf(selection);

  return (
    <div>
      <p className="text-sm font-medium text-foreground mb-2">{label}</p>
      <div className="flex items-start gap-3">
        <div className="shrink-0 w-16 h-16 overflow-hidden rounded bg-zinc-100 dark:bg-zinc-800">
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview}
              alt={label}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[10px] text-zinc-400">
              {emptyLabel}
            </div>
          )}
        </div>

        <div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenSheet}
              disabled={disabled || !canPickGallery}
              className="rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs font-medium text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-700 disabled:opacity-50"
            >
              Gallery から選ぶ
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={disabled}
              className="rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs font-medium text-foreground hover:bg-zinc-100 dark:hover:bg-zinc-700 disabled:opacity-50"
            >
              ファイルを選ぶ
            </button>
            {onClear && selection && (
              <button
                type="button"
                onClick={onClear}
                disabled={disabled}
                className="rounded px-2 py-1 text-xs font-medium text-zinc-500 hover:text-foreground dark:text-zinc-400 dark:hover:text-zinc-200 disabled:opacity-50"
              >
                解除
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
              className="hidden"
            />
          </div>
          <p className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500">
            {hint}
          </p>
        </div>
      </div>
    </div>
  );
}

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
  defaultFirstFrame,
  prefill = null,
  editing = null,
}: VideoFormProps) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);

  // 写す元は、上書きする仕込み(`edit=`)が優先じゃ
  const source = editing ?? prefill;
  const editingId = editing?.id ?? null;

  const [sheetSlot, setSheetSlot] = useState<FrameSlot | null>(null);
  const [prompt, setPrompt] = useState(source?.prompt ?? "");
  const [mode, setMode] = useState<VideoMode>(
    source?.mode ?? DEFAULT_VIDEO_MODE,
  );
  const [selections, setSelections] = useState<
    Record<FrameSlot, FrameSelection | null>
  >(() => ({
    first:
      source?.firstFrameKind && source.firstFrameImageId
        ? { kind: source.firstFrameKind, id: source.firstFrameImageId }
        : defaultFirstFrame,
    last:
      source?.lastFrameImageId && source.lastFrameKind
        ? { kind: source.lastFrameKind, id: source.lastFrameImageId }
        : null,
  }));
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
  const [llmModel, setLlmModel] = useState(
    normalizeLlmModel(source?.cleanseLlmModel ?? DEFAULT_LLM_MODEL_ID),
  );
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
    setPrompt(
      mode === "reference" ? H3_REFERENCE_PROMPT_TEMPLATE : H3_PROMPT_TEMPLATE,
    );
  };

  /** 選び直したら前のプレビューは捨てる(ファイルの object URL は解放が要る) */
  const replaceFrame = (slot: FrameSlot, next: FrameSelection | null) => {
    const old = selections[slot];
    if (old?.kind === "file") URL.revokeObjectURL(old.previewUrl);
    setSelections((prev) => ({ ...prev, [slot]: next }));
  };

  const pickFile = (slot: FrameSlot, file: File | null) => {
    if (!file) return;
    replaceFrame(slot, {
      kind: "file",
      file,
      previewUrl: URL.createObjectURL(file),
    });
  };

  const sheetSelection = sheetSlot === null ? null : selections[sheetSlot];
  const sheetSelectedId =
    sheetSelection?.kind === "image" ? sheetSelection.id : null;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isPending) return;
    setMessage(null);

    const text = prompt.trim();
    if (!text) {
      setMessage({ kind: "error", text: "プロンプトは空にできません" });
      return;
    }
    // 終始では留め先だけを渡せぬ。合成では 2 枚目は参照ゆえ、その縛りは無い
    if (mode === "frames" && !selections.first && selections.last) {
      setMessage({
        kind: "error",
        text: "最後のコマは、最初のコマと組み合わせてのみ指定できます",
      });
      return;
    }

    setPhase("saving");
    try {
      // 添付は送るまで控えぬゆえ、ファイルをそのまま持たせる(サーバが data/refs へ均す)
      const formData = new FormData();
      formData.set("prompt", text);
      appendFrame(formData, "firstFrame", selections.first);
      appendFrame(formData, "lastFrame", selections.last);
      formData.set("mode", mode);
      formData.set("seconds", String(seconds));
      formData.set("aspect", aspect);
      formData.set("megapixels", String(megapixels));
      formData.set("steps", String(steps));
      formData.set("seed", seed);
      // 整えはここで待たぬ。頼みを預けて、回すのは一覧の見回りじゃ
      formData.set("cleanse", useCleanse ? "on" : "off");
      formData.set("context", contextId);
      formData.set("llmModel", llmModel);

      const result = editingId
        ? await restageVideoAction(editingId, formData)
        : await stageVideoAction(formData);

      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }

      // 上書きしたなら一覧へ戻す。編集のまま居座ると、続けて積んだつもりの
      // 本文がまた同じ行を潰してしまうゆえじゃ
      if (editingId) {
        router.push("/videos");
        return;
      }

      // 続けて仕込めるよう、本文だけ空ける(画像と重い値は据え置き)。
      // 消した本文を惜しむときは、積んだカードの「直す」で呼び戻せる
      setPrompt("");
      setMessage({
        kind: "ok",
        text: useCleanse
          ? "積みました。整えを頼んでおるゆえ、済むまで投入はできません"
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
    <>
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="scroll-mt-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-4"
      >
        {prefill && (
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
            placeholder={
              mode === "reference"
                ? "<Picture 1> と <Picture 2> の何を取り、どう 1 つの場面に組むかを書く。型は「雛形を入れる」から"
                : "何がどう動くか、誰が何を言うかを書く。型は「雛形を入れる」から"
            }
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-foreground placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:focus:ring-zinc-600 resize-y"
          />
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-foreground">
            絵の効かせ方
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {VIDEO_MODES.map((value) => (
              <label
                key={value}
                className="flex items-start gap-2 text-sm text-foreground"
              >
                <input
                  type="radio"
                  name="mode"
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                  disabled={isPending}
                  className="mt-1 h-4 w-4"
                />
                <span>
                  {MODE_LABEL[value]}
                  <span className="mt-0.5 block text-[11px] text-zinc-400 dark:text-zinc-500">
                    {MODE_HINT[value]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <FrameField
            label={SLOT_LABEL[mode].first}
            hint={
              mode === "reference"
                ? images.length === 0
                  ? "この絵の人物・衣装・場所を取る。まだ Gallery に絵がないゆえ、手元のファイルから選べる"
                  : "この絵から取るもの(人物・衣装・場所)を本文で名指す。空なら参照なしで焚く"
                : images.length === 0
                  ? "まだ Gallery に画像がないゆえ、手元のファイルから選べる。空ならテキストだけで焚く"
                  : "Gallery は全件から検索して選べる。この絵から動き始める。空ならテキストだけで焚く"
            }
            selection={selections.first}
            emptyLabel={mode === "reference" ? "参照なし" : "テキストのみ"}
            disabled={isPending}
            canPickGallery={images.length > 0}
            onOpenSheet={() => setSheetSlot("first")}
            onPickFile={(file) => pickFile("first", file)}
            onClear={() => replaceFrame("first", null)}
          />
          <FrameField
            label={SLOT_LABEL[mode].last}
            hint={
              mode === "reference"
                ? "1 枚目と組み合わせる絵。場面を借りるなら背景の絵を選ぶ。空なら 1 枚だけを参照する"
                : "指定すると、この絵で終わるように焚く。空なら終わりは焚き手に任せる"
            }
            selection={selections.last}
            emptyLabel={mode === "reference" ? "参照なし" : "指定なし"}
            disabled={isPending}
            canPickGallery={images.length > 0}
            onOpenSheet={() => setSheetSlot("last")}
            onPickFile={(file) => pickFile("last", file)}
            onClear={() => replaceFrame("last", null)}
          />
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
                  {usesTurbo(value) ? value : `${value}(素のモデル)`}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
              {`少ないほど速いが崩れやすい。${TURBO_MAX_STEPS} を超えると蒸留 LoRA を外す`}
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
            積んだあと、ローカルLLMで H3 の型に整える
          </label>

          {useCleanse && (
            <>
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
              <label className="flex items-center gap-2 text-sm text-foreground">
                <span className="text-zinc-500 dark:text-zinc-400">
                  LLMモデル
                </span>
                <select
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  className="rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-sm"
                >
                  {LLM_MODELS.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label}({model.hint})
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={isPending}
            className="rounded bg-zinc-900 dark:bg-zinc-100 px-4 py-2 text-sm font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {phase === "saving"
              ? editingId
                ? "仕込み直しています…"
                : "積んでいます…"
              : editingId
                ? "仕込み直す"
                : "仕込みに積む"}
          </button>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {useCleanse
              ? "整えは動画が流れておらぬ隙に回る。整え中は投入できぬ"
              : "ここでは焚かぬ。投入は一覧の「仕込み」からまとめて行う"}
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

      {sheetSlot !== null && (
        <ImagePickerSheet
          images={images}
          selectedId={sheetSelectedId}
          onSelect={(image) => {
            replaceFrame(sheetSlot, { kind: "image", id: image.id });
            setSheetSlot(null);
          }}
          onClose={() => setSheetSlot(null)}
        />
      )}
    </>
  );
}
