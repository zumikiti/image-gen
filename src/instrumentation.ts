/**
 * サーバの時計。
 *
 * 整えは「積んだら片付く」ものとして扱いたい。されどブラウザの見回りだけに
 * 任せると、タブを閉じておる間・古い JS のままのタブしか無い間は止まってしまう。
 * ゆえにサーバの側でも同じ見回しを回す——プロセスが生きておれば進む。
 *
 * 炉(焚き場)は一つじゃ。画像の焚き、動画の焚き、どちらの整えも同じ Mac の
 * メモリを争うゆえ、`withHearth` の中で一度に一つずつしか回さぬ。
 *
 * `register` はサーバの起動時に一度だけ呼ばれる。dev の再評価で二重に回らぬよう
 * globalThis に印を置き、間隔は `unref` して終了を妨げぬ。
 */

/** 見回しの間隔。整え 1 本は数十秒じゃゆえ、これで十分に早い */
const POLL_INTERVAL_MS = 15_000;

export async function register(): Promise<void> {
  // 端の実行環境では node の道具(better-sqlite3 など)が無いゆえ、回さぬ
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const marker = globalThis as { __imageGenPolling?: boolean };
  if (marker.__imageGenPolling) return;
  marker.__imageGenPolling = true;

  // register はサーバが要求を受ける前に走るゆえ、重いものは遅延で読む
  const { pollVideos } = await import("./lib/videos");
  const { pollGenerations } = await import("./lib/generations");
  const { withHearth } = await import("./lib/hearth");

  const timer = setInterval(() => {
    void withHearth(async () => {
      // 動画の失敗(ComfyUI に繋がらぬ等)で画像の番を潰さぬよう、別々に受ける
      try {
        await pollVideos();
      } catch {
        // 見回しの失敗は画面が知る(ブラウザの見回しが同じ口を叩く)
      }
      await pollGenerations();
    }).catch(() => {
      // 同上。次の間隔でまた試す
    });
  }, POLL_INTERVAL_MS);

  timer.unref();
}
