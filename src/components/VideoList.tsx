"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  cancelVideoAction,
  deleteVideoAction,
  retryVideoAction,
  submitStagedVideosAction,
  syncVideosAction,
  updateVideoTitleAction,
} from "@/app/actions";
import { PlayIcon } from "./icons";
import { PromptBlock } from "./PromptBlock";
import { secondsForFrames } from "@/lib/h3Graph";
import { findLlmModel } from "@/lib/llmModels";
import { MAX_TITLE_LENGTH } from "@/lib/title";
import { frameUrl } from "@/lib/thumbnail";
import {
  isCleanseOpen,
  isDeletableVideo,
  type CleanseStatus,
  type GeneratedVideo,
  type VideoStatus,
} from "@/lib/types";

/** 見回りの間隔。30 分待つ前では 15 秒の遅れは無に等しい */
const POLL_INTERVAL_MS = 15_000;

/** 整え中の間だけ詰める。数十秒の仕事ゆえ、終わりを早く見せたい */
const CLEANSE_POLL_INTERVAL_MS = 3_000;

const STATUS_LABEL: Record<VideoStatus, string> = {
  staged: "仕込み",
  queued: "待ち",
  running: "生成中",
  succeeded: "完成",
  failed: "失敗",
  canceled: "取り消し",
};

const STATUS_CLASS: Record<VideoStatus, string> = {
  staged:
    "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  queued: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  running: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  succeeded:
    "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  failed: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  canceled:
    "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
};

/** 整えの状態は、動画の状態と混ざらぬよう必ず「整え」を冠して出す */
const CLEANSE_LABEL: Record<CleanseStatus, string> = {
  pending: "整え待ち",
  running: "整え中",
  done: "整え済み",
  failed: "整え失敗",
};

const CLEANSE_CLASS: Record<CleanseStatus, string> = {
  pending: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  running: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  done: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  failed: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
};

function isUnsettled(video: GeneratedVideo): boolean {
  return video.status === "queued" || video.status === "running";
}

/** 画面に出す一言。info は操作の結果、error は見回りや操作の失敗じゃ */
type Notice = { kind: "info" | "error"; text: string };

/** 束ねた投入の結果を、画面に出す一言へ均す */
function summarizeSubmit(result: {
  submitted: number;
  failed: Array<{ label: string; error: string }>;
  note: string;
}): string {
  const parts: string[] = [];

  if (result.submitted > 0) {
    parts.push(
      `${result.submitted} 本を投入しました。完成まで 30 分ほどかかります`,
    );
  }

  if (result.failed.length > 0) {
    const details = result.failed
      .map((failure) => `「${failure.label}」${failure.error}`)
      .join(" / ");
    parts.push(`${result.failed.length} 本は積んだままじゃ(${details})`);
  }

  if (result.note) parts.push(result.note);

  return parts.join("。");
}

/**
 * 動画の一覧と操作。
 *
 * 上に「仕込み(未投入)」、下に ComfyUI へ流した品を並べる。
 * 見回りは、未完了の動画があるか整えが片付いておらぬ間だけ回す。
 * タブが裏に回っておれば止める(見えぬ画面のために叩かぬ)。
 */
export function VideoList({ videos }: { videos: GeneratedVideo[] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 再生を押された動画だけ `<video>` を置く。押すまで 1 バイトも取りに行かぬ */
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");

  // listVideos は新しい順に返すゆえ、仕込みは反転して積んだ順(流れる順)に直す
  const staged = videos.filter((video) => video.status === "staged").reverse();
  const rest = videos.filter((video) => video.status !== "staged");

  const unsettled = rest.filter(isUnsettled);
  const hasUnsettled = unsettled.length > 0;
  const running = unsettled.filter(
    (video) => video.status === "running",
  ).length;
  const queued = unsettled.length - running;

  // 整えが片付いておらぬ間は焚かぬ(走っておる LLM を降ろせば整えが死ぬ)
  const cleanseOpen = staged.some((video) =>
    isCleanseOpen(video.cleanseStatus),
  );
  const cleansing = staged.some((video) => video.cleanseStatus === "running");
  const watched = hasUnsettled || cleanseOpen;

  const syncNow = useCallback(async () => {
    const result = await syncVideosAction();
    if (!result.ok) {
      setNotice({ kind: "error", text: result.error });
    } else {
      // 見回りが通ったら、前の失敗の一言だけ引っ込める(操作の結果は残す)
      setNotice((current) => (current?.kind === "error" ? null : current));
    }
    router.refresh();
  }, [router]);

  useEffect(() => {
    if (!watched) return;

    // 見回りは数十秒かかることがある(整え)。重ねて投げぬよう扉を置く
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await syncNow();
      } finally {
        inFlight = false;
      }
    };

    void tick();

    const timer = window.setInterval(
      () => {
        if (document.visibilityState !== "visible") return;
        void tick();
      },
      cleansing ? CLEANSE_POLL_INTERVAL_MS : POLL_INTERVAL_MS,
    );

    return () => window.clearInterval(timer);
  }, [watched, cleansing, syncNow]);

  const runAction = async (
    id: string,
    action: () => Promise<{ ok: boolean; error?: string }>,
  ) => {
    setBusyId(id);
    setNotice(null);
    try {
      const result = await action();
      if (!result.ok) {
        setNotice({ kind: "error", text: result.error ?? "失敗しました" });
      }
    } finally {
      setBusyId(null);
      router.refresh();
    }
  };

  /** 仕込みを ComfyUI の queue へ投入する。id を省けば積んだものすべて */
  const submitStaged = async (ids?: string[]) => {
    const count = ids ? ids.length : staged.length;
    if (count === 0) return;

    const question =
      count === 1
        ? "この仕込みを投入します。完成まで 30 分ほどじゃ。よろしいか?"
        : `仕込み ${count} 本をまとめて投入します。およそ ${count * 30} 分じゃ。よろしいか?`;
    if (!window.confirm(question)) return;

    setBatchBusy(true);
    setNotice(null);
    try {
      const result = await submitStagedVideosAction(ids);
      setNotice(
        result.ok
          ? { kind: "info", text: summarizeSubmit(result) }
          : { kind: "error", text: result.error },
      );
    } finally {
      setBatchBusy(false);
      router.refresh();
    }
  };

  const handleCancel = (video: GeneratedVideo) => {
    const question =
      video.status === "running"
        ? "実行中の生成を止めます。いま流れておるものすべてが止まります。よろしいか?"
        : "この待ちを取り消しますか?";
    if (!window.confirm(question)) return;
    void runAction(video.id, () => cancelVideoAction(video.id));
  };

  const handleRetry = (video: GeneratedVideo) => {
    void runAction(video.id, () => retryVideoAction(video.id));
  };

  const handleDelete = async (video: GeneratedVideo) => {
    const name = video.title ? `「${video.title}」` : "この動画";
    if (!window.confirm(`${name}を削除しますか?(mp4 も消えます)`)) return;
    setBusyId(video.id);
    setNotice(null);
    try {
      const result = await deleteVideoAction(video.id);
      if (!result.ok) setNotice({ kind: "error", text: result.error });
    } finally {
      setBusyId(null);
      router.refresh();
    }
  };

  const startEditingTitle = (video: GeneratedVideo) => {
    setEditingId(video.id);
    setTitleDraft(video.title ?? "");
  };

  const saveTitle = async (id: string) => {
    const result = await updateVideoTitleAction(id, titleDraft);
    if (!result.ok) setNotice({ kind: "error", text: result.error });
    setEditingId(null);
    router.refresh();
  };

  /** 1 本のカード。仕込みも流した品も同じ作りで、操作だけが違う */
  const renderCard = (video: GeneratedVideo) => {
    const isStaged = video.status === "staged";
    const cleanseOpenHere = isCleanseOpen(video.cleanseStatus);

    return (
      <li
        key={video.id}
        className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 sm:p-4"
      >
        <div className="flex gap-3">
          <div className="shrink-0 w-20 h-20 sm:w-24 sm:h-24 overflow-hidden rounded bg-zinc-100 dark:bg-zinc-800">
            {video.firstFrameKind && video.firstFrameImageId ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={frameUrl(video.firstFrameKind, video.firstFrameImageId)}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-[10px] text-zinc-400">
                {video.mode === "reference" ? "参照なし" : "元画像なし"}
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-foreground">
                {video.title ?? "無題"}
              </h3>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[video.status]}`}
              >
                {STATUS_LABEL[video.status]}
              </span>
              {video.cleanseStatus && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${CLEANSE_CLASS[video.cleanseStatus]}`}
                >
                  {CLEANSE_LABEL[video.cleanseStatus]}
                </span>
              )}
              {/* 合成は絵の効かせ方が違う(1 コマ目に縛られぬ)ゆえ、一目で分ける */}
              {video.mode === "reference" && (
                <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  合成
                </span>
              )}
            </div>

            <div className="mt-2">
              <PromptBlock prompt={video.prompt} />
            </div>

            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              {video.aspect} / {video.megapixels} MP /{" "}
              {secondsForFrames(video.frames).toFixed(2)} 秒 / {video.steps}{" "}
              step
              {video.seed !== null && ` / seed ${video.seed}`}
              {video.cleanseLlmModel &&
                ` / 整え ${findLlmModel(video.cleanseLlmModel)?.label ?? video.cleanseLlmModel}`}
            </p>

            {video.lastFrameImageId && video.lastFrameKind && (
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span>
                  {video.mode === "reference" ? "参照 2" : "最後のコマ"}
                </span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={frameUrl(
                    video.lastFrameKind,
                    video.lastFrameImageId,
                    64,
                  )}
                  alt={video.mode === "reference" ? "参照 2" : "最後のコマ"}
                  className="h-6 w-6 rounded object-cover"
                />
              </p>
            )}

            {video.error && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {video.error}
              </p>
            )}

            {video.cleanseError && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {video.cleanseError}
              </p>
            )}

            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => startEditingTitle(video)}
                className="rounded px-2 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                名前
              </button>

              {/* 仕込みは専用のページで同じ行を上書きし、片付いた動画は
                  このフォームへ写して別の 1 本として積む。
                  整えが片付くまで直せぬ(中身が入れ替わるゆえ) */}
              {isStaged ? (
                cleanseOpenHere ? (
                  <span
                    title="整えが済むまで直せません"
                    className="rounded px-2 py-1 text-xs font-medium text-zinc-400 dark:text-zinc-600"
                  >
                    直す
                  </span>
                ) : (
                  <Link
                    href={`/videos/edit/${video.id}`}
                    className="rounded px-2 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    直す
                  </Link>
                )
              ) : (
                // 待ち・生成中はまず終わらせる(または取り消す)べきゆえ出さぬ
                !isUnsettled(video) && (
                  <Link
                    href={`/videos?from=${video.id}`}
                    scroll={false}
                    className="rounded px-2 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    調整して再実行
                  </Link>
                )
              )}

              {isStaged && (
                <button
                  type="button"
                  onClick={() => void submitStaged([video.id])}
                  disabled={batchBusy || cleanseOpen}
                  title={
                    cleanseOpen ? "整えが片付くまで投入できません" : undefined
                  }
                  className="rounded bg-zinc-900 dark:bg-zinc-100 px-2 py-1 text-xs font-medium text-white dark:text-zinc-900 disabled:opacity-50 transition-colors"
                >
                  投入
                </button>
              )}

              {isUnsettled(video) && (
                <button
                  type="button"
                  onClick={() => handleCancel(video)}
                  disabled={busyId === video.id}
                  className="rounded px-2 py-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-50 transition-colors"
                >
                  取り消し
                </button>
              )}

              {(video.status === "failed" || video.status === "canceled") && (
                <button
                  type="button"
                  onClick={() => handleRetry(video)}
                  disabled={busyId === video.id || cleanseOpen}
                  className="rounded px-2 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                >
                  もう一度
                </button>
              )}

              {/* 生成が終わっておらぬ間は、押せぬボタンを並べずに隠す */}
              {isDeletableVideo(video.status) && (
                <button
                  type="button"
                  onClick={() => void handleDelete(video)}
                  disabled={busyId === video.id}
                  className="rounded px-2 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 transition-colors"
                >
                  削除
                </button>
              )}
            </div>

            {editingId === video.id && (
              <div className="mt-2 flex gap-2">
                <input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  maxLength={MAX_TITLE_LENGTH}
                  placeholder="この動画の名前"
                  className="min-w-0 flex-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void saveTitle(video.id)}
                  className="rounded bg-zinc-900 dark:bg-zinc-100 px-2 py-1 text-xs font-medium text-white dark:text-zinc-900"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="rounded px-2 py-1 text-xs text-zinc-500 dark:text-zinc-400"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>

        {video.status === "succeeded" &&
          (playingId === video.id ? (
            <video
              autoPlay
              controls
              src={`/api/videos/${video.id}`}
              poster={
                video.firstFrameKind && video.firstFrameImageId
                  ? frameUrl(video.firstFrameKind, video.firstFrameImageId)
                  : undefined
              }
              className="mt-3 w-full rounded-lg bg-black"
            />
          ) : (
            <button
              type="button"
              onClick={() => setPlayingId(video.id)}
              aria-label="動画を再生"
              className="group relative mt-3 block aspect-video w-full overflow-hidden rounded-lg bg-black"
            >
              {video.firstFrameKind && video.firstFrameImageId && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={frameUrl(video.firstFrameKind, video.firstFrameImageId)}
                  alt=""
                  className="h-full w-full object-cover opacity-70 transition-opacity group-hover:opacity-85"
                />
              )}
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-zinc-900 shadow-lg">
                  <PlayIcon className="h-6 w-6" />
                </span>
              </span>
            </button>
          ))}
      </li>
    );
  };

  return (
    <>
      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={`mb-3 rounded border px-3 py-2 text-sm ${
            notice.kind === "error"
              ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
              : "border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
          }`}
        >
          {notice.text}
        </p>
      )}

      {staged.length > 0 && (
        <section className="mb-8">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <p className="text-sm font-semibold text-foreground">
              仕込み(未投入)
              <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                {staged.length} 本。積んだ順に流れる
              </span>
            </p>
            <div className="flex items-center gap-2">
              {cleanseOpen && (
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  整えが片付くまで投入できぬ
                </span>
              )}
              <button
                type="button"
                onClick={() => void submitStaged()}
                disabled={batchBusy || cleanseOpen}
                title={
                  cleanseOpen ? "整えが片付くまで投入できません" : undefined
                }
                className="rounded bg-zinc-900 dark:bg-zinc-100 px-3 py-1.5 text-xs font-medium text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {batchBusy ? "投入しています…" : `すべて投入(${staged.length})`}
              </button>
            </div>
          </div>

          <ul className="space-y-3">{staged.map(renderCard)}</ul>
        </section>
      )}

      <section>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            {rest.length === 0
              ? "まだ動画はありません"
              : `全 ${rest.length} 本`}
            {unsettled.length > 0 && (
              <span className="ml-2">
                実行中 {running} / 待ち {queued}
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={() => void syncNow()}
            className="rounded border border-zinc-300 dark:border-zinc-700 px-3 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            今すぐ見る
          </button>
        </div>

        <ul className="space-y-3">{rest.map(renderCard)}</ul>
      </section>
    </>
  );
}
