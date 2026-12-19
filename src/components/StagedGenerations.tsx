"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  deleteGenerationAction,
  submitStagedGenerationsAction,
  syncGenerationsAction,
} from "@/app/actions";
import {
  DEFAULT_REFERENCE_MODE,
  findReferenceMode,
} from "@/lib/referenceModes";
import { findLlmModel } from "@/lib/llmModels";
import { thumbUrl } from "@/lib/thumbnail";
import {
  isCleanseOpen,
  isDeletableGeneration,
  type CleanseStatus,
  type Generation,
  type GenerationStatus,
} from "@/lib/types";

/** 見回りの間隔。焚きは分単位じゃゆえ、15 秒の遅れは無に等しい */
const POLL_INTERVAL_MS = 15_000;

/** 整え中の間だけ詰める。数十秒の仕事ゆえ、終わりを早く見せたい */
const CLEANSE_POLL_INTERVAL_MS = 3_000;

const STATUS_LABEL: Record<GenerationStatus, string> = {
  staged: "仕込み",
  queued: "待ち",
  running: "焚き中",
  failed: "失敗",
};

const STATUS_CLASS: Record<GenerationStatus, string> = {
  staged:
    "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  queued: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  running: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  failed: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
};

/** 整えの状態は、生成の状態と混ざらぬよう必ず「整え」を冠して出す */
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

/** 画面に出す一言 */
type Notice = { kind: "info" | "error"; text: string };

/** 参考画像の見た目。Gallery の絵も添付も同じ枠に出す */
function referenceUrl(generation: Generation): string | null {
  if (!generation.referenceKind || !generation.referenceId) return null;
  return generation.referenceKind === "upload"
    ? `/api/refs/${generation.referenceId}`
    : thumbUrl(generation.referenceId, 128);
}

/**
 * 未完の Generation(仕込み・待ち・焚き中・失敗)の一覧。
 *
 * Gallery には完成した画像だけが並ぶゆえ、焚かれる前の支度はここで見せる。
 * 見回りは、整えが片付いておらぬか焚き物がある間だけ回す
 * (タブが裏に回っておれば止める。見えぬ画面のために叩かぬ)。
 */
export function StagedGenerations({
  generations,
}: {
  generations: Generation[];
}) {
  const router = useRouter();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  // listGenerations は新しい順に返すゆえ、反転して積んだ順(焚かれる順)に直す
  const ordered = [...generations].reverse();
  const staged = ordered.filter((generation) => generation.status === "staged");
  const rest = ordered.filter((generation) => generation.status !== "staged");

  const inFlight = rest.filter(
    (generation) =>
      generation.status === "queued" || generation.status === "running",
  );
  const cleanseOpen = ordered.some((generation) =>
    isCleanseOpen(generation.cleanseStatus),
  );
  const cleansing = ordered.some(
    (generation) => generation.cleanseStatus === "running",
  );
  const watched = inFlight.length > 0 || cleanseOpen;

  const syncNow = useCallback(async () => {
    const result = await syncGenerationsAction();
    if (!result.ok) {
      setNotice({ kind: "error", text: result.error });
    } else {
      setNotice((current) => (current?.kind === "error" ? null : current));
    }
    router.refresh();
  }, [router]);

  useEffect(() => {
    if (!watched) return;

    // 見回りは数十秒かかることがある(整え)。重ねて投げぬよう扉を置く
    let inFlightPoll = false;
    const tick = async () => {
      if (inFlightPoll) return;
      inFlightPoll = true;
      try {
        await syncNow();
      } finally {
        inFlightPoll = false;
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

  /** 整えが転んだ行は投入せぬ(素の本文で 1 枚だけ焚かれても困るゆえ) */
  const submittable = staged.filter(
    (generation) => generation.cleanseStatus !== "failed",
  );

  /** 仕込みを焚き場へ入れる。id を省けば積んだものすべて */
  const submitStaged = async (ids?: string[]) => {
    const count = ids ? ids.length : submittable.length;
    if (count === 0) return;

    const question =
      count === 1
        ? "この仕込みを焚き場へ入れます。よろしいか?"
        : `仕込み ${count} 枚を焚き場へ入れます。焚くのは 1 枚ずつゆえ、全部終わるまで長くかかります。よろしいか?`;
    if (!window.confirm(question)) return;

    setBatchBusy(true);
    setNotice(null);
    try {
      const result = await submitStagedGenerationsAction(ids);
      setNotice(
        result.ok
          ? {
              kind: "info",
              text: `${result.submitted ?? count} 枚を焚き場へ入れました。積んだ順に 1 枚ずつ焚きます`,
            }
          : { kind: "error", text: result.error },
      );
    } finally {
      setBatchBusy(false);
      router.refresh();
    }
  };

  const handleDelete = async (generation: Generation) => {
    if (!window.confirm("この仕込みを消しますか?")) return;
    await runAction(generation.id, () => deleteGenerationAction(generation.id));
  };

  /** 1 行のカード。仕込みも焚き中の品も同じ作りで、操作だけが違う */
  const renderRow = (generation: Generation) => {
    const isStaged = generation.status === "staged";
    const cleanseOpenHere = isCleanseOpen(generation.cleanseStatus);
    // 直せるのは、まだ積んだまま(または失敗)で、整えが片付いておる行だけじゃ
    const canEditHere =
      (generation.status === "staged" || generation.status === "failed") &&
      !cleanseOpenHere;
    // 整えが転んだ行は投入せぬ。素の本文で焚けば、頼んだ N 案が消える
    const canSubmitHere = isStaged && generation.cleanseStatus !== "failed";
    const refUrl = referenceUrl(generation);

    return (
      <li
        key={generation.id}
        className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3"
      >
        <div className="flex gap-3">
          <div className="shrink-0 w-16 h-16 overflow-hidden rounded bg-zinc-100 dark:bg-zinc-800">
            {refUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={refUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-[10px] text-zinc-400">
                参考なし
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[generation.status]}`}
              >
                {STATUS_LABEL[generation.status]}
              </span>
              {generation.cleanseStatus && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${CLEANSE_CLASS[generation.cleanseStatus]}`}
                >
                  {CLEANSE_LABEL[generation.cleanseStatus]}
                </span>
              )}
              {generation.variants > 1 && (
                <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {generation.variants} 案に分ける
                </span>
              )}
              <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                {generation.model} / {generation.size} / {generation.quality}
                {generation.cleanseLlmModel &&
                  ` / 整え ${findLlmModel(generation.cleanseLlmModel)?.label ?? generation.cleanseLlmModel}`}
                {generation.referenceKind
                  ? ` / 参考: ${
                      findReferenceMode(
                        generation.referenceMode ?? DEFAULT_REFERENCE_MODE,
                      )?.label ?? "添付"
                    }${
                      generation.referenceMode &&
                      findReferenceMode(generation.referenceMode)?.keepsImage
                        ? ` (${generation.imageStrength ?? ""})`
                        : ""
                    }`
                  : ""}
              </span>
            </div>

            {generation.title && (
              <p className="mt-1 truncate text-sm font-semibold text-foreground">
                {generation.title}
              </p>
            )}

            <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-sm text-foreground">
              {generation.prompt}
            </p>

            {generation.cleanseError && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                整え: {generation.cleanseError}
              </p>
            )}
            {generation.error && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                {generation.error}
              </p>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {isStaged && (
                <button
                  type="button"
                  onClick={() => submitStaged([generation.id])}
                  disabled={batchBusy || busyId !== null || !canSubmitHere}
                  title={
                    canSubmitHere
                      ? "焚き場へ入れる"
                      : "整えが転んだゆえ、直してから積み直してください"
                  }
                  className="rounded bg-zinc-900 px-2 py-1 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  投入
                </button>
              )}
              <Link
                href={canEditHere ? `/staged/edit/${generation.id}` : "#"}
                aria-disabled={!canEditHere}
                title={
                  !canEditHere
                    ? cleanseOpenHere
                      ? "整えが済むまで直せません"
                      : "焚き始めた行は直せません"
                    : "同じ行を上書きして直す"
                }
                className={`rounded border px-2 py-1 text-xs font-medium ${
                  canEditHere
                    ? "border-zinc-300 text-foreground hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                    : "pointer-events-none border-zinc-200 text-zinc-400 dark:border-zinc-800 dark:text-zinc-600"
                }`}
              >
                直す
              </Link>
              <button
                type="button"
                onClick={() => handleDelete(generation)}
                disabled={
                  busyId !== null || !isDeletableGeneration(generation.status)
                }
                title={
                  isDeletableGeneration(generation.status)
                    ? "消す"
                    : "焚き中の 1 枚は止められません"
                }
                className="rounded px-2 py-1 text-xs font-medium text-zinc-500 hover:text-red-600 disabled:opacity-40 dark:text-zinc-400 dark:hover:text-red-400"
              >
                削除
              </button>
            </div>
          </div>
        </div>
      </li>
    );
  };

  if (generations.length === 0) return null;

  return (
    <section className="mb-12">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          仕込み
          <span className="ml-2 text-sm font-normal text-zinc-500 dark:text-zinc-400">
            {staged.length > 0
              ? `${staged.length} 行。積んだ順に 1 枚ずつ焚かれる`
              : "未投入のものはなし"}
          </span>
        </h2>
        {submittable.length > 0 && (
          <button
            type="button"
            onClick={() => submitStaged()}
            disabled={batchBusy || busyId !== null}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            {batchBusy ? "入れています…" : `すべて投入(${submittable.length})`}
          </button>
        )}
      </div>

      <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
        焚き場は一つじゃ。画像も動画も整えも、一度に一つずつしか載らぬ。
        整えを頼んだ行は、済むと N 行に開く(1 行 = 1 枚)。
      </p>

      {notice && (
        <p
          className={`mb-3 rounded border px-3 py-2 text-sm ${
            notice.kind === "error"
              ? "border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400"
              : "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
          }`}
        >
          {notice.text}
        </p>
      )}

      {staged.length > 0 && (
        <ul className="mb-3 space-y-3">{staged.map(renderRow)}</ul>
      )}

      {rest.length > 0 && (
        <>
          <h3 className="mb-2 text-sm font-semibold text-zinc-600 dark:text-zinc-300">
            焚き場の列(待ち・焚き中・失敗)
          </h3>
          <ul className="space-y-3">{rest.map(renderRow)}</ul>
        </>
      )}
    </section>
  );
}
