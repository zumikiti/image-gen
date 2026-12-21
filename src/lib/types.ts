export const QUALITIES = ["auto", "low", "medium", "high"] as const;
export type Quality = (typeof QUALITIES)[number];

/** OpenAI 系が受け付ける標準 3 種 */
export const STANDARD_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;

/**
 * ローカル生成(mflux)向けの大判。辺は 4096 以下、かつ 16 の倍数にする
 * (mflux は 16 で割り切れない辺を切り捨て、サーバー側の上限は 4096)
 */
export const LARGE_SIZES = ["2048x2048", "2304x1536", "1536x2304"] as const;

export const SIZES = [...STANDARD_SIZES, ...LARGE_SIZES] as const;
export type Size = (typeof SIZES)[number];

/** 生成を実行するバックエンド(openai=OpenAI API / mflux=別PC上のローカルサーバー) */
export type Provider = "openai" | "mflux";

export interface ModelDefinition {
  /** OpenAI API に渡すモデル ID(mflux の場合はカタログ内の識別用) */
  id: string;
  /** フォームに表示する名前 */
  label: string;
  /** 価格帯の目安(フォームの選択肢に添えて表示する) */
  priceHint: string;
  sizes: readonly Size[];
  qualities: readonly Quality[];
  /** どのバックエンドで生成するか。未指定なら openai */
  provider?: Provider;
}

/** ギャラリーに並ぶ 1 件の生成結果。画像本体は /api/images/[id] で配信される */
export interface GeneratedImage {
  id: string;
  /** 任意の 1 行の名前。未設定は null(空文字では表さぬ) */
  title: string | null;
  prompt: string;
  model: string;
  size: Size;
  quality: Quality;
  /** 参考画像の出所。未設定なら null(image=Gallery の絵 / upload=data/refs の添付) */
  referenceKind: ReferenceKind | null;
  referenceId: string | null;
  /** 参考画像に掛けた縛り(0〜1)。参考画像が無ければ null */
  imageStrength: number | null;
  /** 参考画像の効かせ方。参考画像が無ければ null */
  referenceMode: ReferenceMode | null;
  /** 整えに使ったローカル LLM のモデル(lib/llmModels.ts の id)。整えておらねば null */
  cleanseLlmModel: string | null;
  /** ISO 8601 */
  createdAt: string;
}

/** 参考画像の出所。Gallery の絵か、手元から添えたファイルか */
export type ReferenceKind = "image" | "upload";

/** 受け取った値が ReferenceKind か。DB の列もフォームの生の値も同じ規則で検める */
export function isReferenceKind(value: unknown): value is ReferenceKind {
  return value === "image" || value === "upload";
}

/**
 * 参考画像の効かせ方。定義は `referenceModes.ts` に置くが、id の一覧はここに持つ
 * (DB の列にもなる語彙ゆえ、型として 1 箇所に固定する)。
 */
export const REFERENCE_MODE_IDS = [
  "refine",
  "character",
  "background",
  "vision",
] as const;
export type ReferenceMode = (typeof REFERENCE_MODE_IDS)[number];

/** img2img の種。画廊の絵も添付も、読む側が PNG に均して渡す */
export interface ReferenceImage {
  /** PNG の実体 */
  data: Uint8Array;
  /** 0〜1。大きいほど元絵に引き寄せる(mflux の流儀じゃ) */
  strength: number;
}

export interface GenerationInput {
  prompt: string;
  model: string;
  size: Size;
  quality: Quality;
  /** 添えれば img2img になる。無ければ従来の text-to-image */
  reference?: ReferenceImage | null;
}

/** 1 回の生成で焚く枚数の受付範囲(画面のプルダウンはここに従う) */
export const GENERATION_COUNT = { min: 1, max: 20 } as const;

/** 参考画像の縛りの既定値。mflux 自身の既定と同じじゃ */
export const DEFAULT_IMAGE_STRENGTH = 0.4;

/**
 * 未完の Generation の状態。完成すると `images` へ写ってこの行は消えるゆえ、
 * 成功を表す状態は持たぬ。敷居は焚き場が一つじゃから、待ちは焚かれる順番待ちじゃ。
 */
export const GENERATION_STATUSES = [
  "staged",
  "queued",
  "running",
  "failed",
] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

/**
 * 消してよい未完の Generation か。焚き中の 1 枚は止める手立てが無いゆえ残す
 * (mflux には生成を中断する口が無く、接続を切っても向こうは焚き続ける)。
 */
export function isDeletableGeneration(status: GenerationStatus): boolean {
  return status !== "running";
}

/** 未完の Generation 1 行。完成すると images へ写り、この行は消える */
export interface Generation {
  id: string;
  /** 整えに作らせた題名。整えを頼まねば null(完成後もギャラリーで付け直せる) */
  title: string | null;
  prompt: string;
  model: string;
  size: Size;
  quality: Quality;
  referenceKind: ReferenceKind | null;
  referenceId: string | null;
  imageStrength: number | null;
  /** 参考画像の効かせ方。参考画像が無ければ null */
  referenceMode: ReferenceMode | null;
  /** 整えを頼んだときの案の数。整えが済むと案の数だけ行に開く(開いた後は 1) */
  variants: number;
  status: GenerationStatus;
  /** 失敗の理由。成功した行は残らぬゆえ、理由は失敗のときだけ */
  error: string | null;
  cleanseStatus: CleanseStatus | null;
  cleanseContextId: string | null;
  /** 整えに使うモデル(lib/llmModels.ts の id)。後から回すゆえ行に控える */
  cleanseLlmModel: string | null;
  cleanseError: string | null;
  cleanseStartedAt: string | null;
  /** 焚き始めた時刻。宙吊り(サーバが途中で落ちた品)の見極めに使う */
  startedAt: string | null;
  /** ISO 8601 */
  createdAt: string;
}

/**
 * プロンプト調整に添えるベースコンテキスト(AGENTS.md / SKILL.md 的なテンプレート)。
 * 管理画面(/admin)で一覧・新規・編集・削除できる。
 */
export interface ContextTemplate {
  id: string;
  name: string;
  content: string;
  /** ISO 8601 */
  createdAt: string;
}

/**
 * 動画生成(MiniMax H3 / ComfyUI)の状態。
 * ComfyUI の queue と history を真実とし、こちらは写しを持つだけじゃ。
 * ただし `staged`(仕込み)だけは例外じゃ — まだ ComfyUI に存在せず、
 * こちらの DB だけが真実の、投入を待つ支度じゃ。
 */
export const VIDEO_STATUSES = [
  "staged",
  "queued",
  "running",
  "succeeded",
  "failed",
  "canceled",
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

/**
 * 削除してよい状態か。待ち・生成中を消せば ComfyUI 側に取り残しが出るゆえ、
 * 生成の終わった完成・失敗・取り消し、そして仕込み(未投入)のものだけ消せる。
 * UI の出し分けと server action の門が同じ規則を使えるよう、ここに置く。
 */
export function isDeletableVideo(status: VideoStatus): boolean {
  return (
    status === "staged" ||
    status === "succeeded" ||
    status === "failed" ||
    status === "canceled"
  );
}

/**
 * 整え(Cleanse)の進み具合。動画の状態とは別物ゆえ、画面でも DB でも
 * 必ず「整え」を冠して呼ぶ(「待ち」だけの語は ComfyUI の queue に譲る)。
 *
 * pending = 整え待ち(焚いておる品が片付くのを待っておる)、running = 整え中。
 */
export const CLEANSE_STATUSES = [
  "pending",
  "running",
  "done",
  "failed",
] as const;
export type CleanseStatus = (typeof CLEANSE_STATUSES)[number];

/**
 * 整えがまだ片付いておらぬか。
 *
 * 走っておる LLM を降ろせば整えが途中で死ぬゆえ、片付くまで焚かぬ。
 * 投入の門と「直す」の門が同じ規則を使えるよう、ここに置く。
 */
export function isCleanseOpen(status: CleanseStatus | null): boolean {
  return status === "pending" || status === "running";
}

/**
 * 絵の効かせ方。
 *
 * frames = 終始。1 枚目から動き始め、2 枚目があればそこへ留める(fl2va)。
 * reference = 合成。2 枚を `<Picture 1>` `<Picture 2>` として参照させ、1 つの場面に組む(r2va)。
 * 参照には補間の決まりが無いゆえ、1 コマ目は絵に縛られぬ——出だしは焚き手に任せる。
 */
export const VIDEO_MODES = ["frames", "reference"] as const;
export type VideoMode = (typeof VIDEO_MODES)[number];

/** 既定は今までの道(終始)じゃ。古い行もこの値で読む */
export const DEFAULT_VIDEO_MODE: VideoMode = "frames";

/** その値が絵の効かせ方として通るか */
export function isVideoMode(value: unknown): value is VideoMode {
  return (
    typeof value === "string" &&
    (VIDEO_MODES as readonly string[]).includes(value)
  );
}

/**
 * 出力の縦横比。ComfyUI の ResolutionSelector が受ける値と同一じゃ
 * (勝手に増やすと `POST /prompt` が 400 で弾かれる)。
 */
export const VIDEO_ASPECTS = [
  "1:1 (Square)",
  "2:3 (Portrait Photo)",
  "3:2 (Photo)",
  "3:4 (Portrait Standard)",
  "4:3 (Standard)",
  "9:16 (Portrait Widescreen)",
  "16:9 (Widescreen)",
  "21:9 (Ultrawide)",
] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number];

/**
 * 尺の受付範囲(秒)。5 秒で約 30 分かかるゆえ、上限は控えめにする。
 * クライアントからも読むゆえ node 依存を持たぬここに置く。
 */
export const VIDEO_SECONDS = { min: 3, max: 10 } as const;

/**
 * step 数の選択肢。skeleton の turbo LoRA は蒸留済みの短い step 用じゃゆえ、
 * 減らすほど速いが崩れやすい。20 は蒸留 LoRA を外した素のモデルで回す道じゃ。
 */
export const VIDEO_STEPS = [2, 4, 8, 20] as const;
export type VideoSteps = (typeof VIDEO_STEPS)[number];

/** 既定の step 数。skeleton の turbo LoRA が 4 step 用ゆえ、そこに揃えておる */
export const DEFAULT_VIDEO_STEPS: VideoSteps = 4;

/**
 * turbo LoRA(蒸留済みの短い step 用)を使う上限じゃ。
 * これを超える step 数は素のモデルで回す——蒸留 LoRA を付けたまま長く焚けば絵が焼ける。
 */
export const TURBO_MAX_STEPS = 8;

/** その step 数で turbo LoRA を使って回すか */
export function usesTurbo(steps: number): boolean {
  return steps <= TURBO_MAX_STEPS;
}

/**
 * 出力の解像度(メガピクセル)。アスペクト比と組み合わせて縦横を決める。
 * トークン数は面積に比例し、時間はそれのほぼ二乗で増えるゆえ、ここが一番重い釣り合いじゃ。
 */
export const VIDEO_MEGAPIXELS = [0.2, 0.3, 0.4, 0.6] as const;
export type VideoMegapixels = (typeof VIDEO_MEGAPIXELS)[number];

/** 既定の解像度。skeleton が組まれたときの値と同じじゃ */
export const DEFAULT_VIDEO_MEGAPIXELS: VideoMegapixels = 0.4;

/** 動画の 1 件。mp4 は /api/videos/[id] で配信される */
export interface GeneratedVideo {
  id: string;
  /** 任意の 1 行の名前。未設定は null(空文字では表さぬ) */
  title: string | null;
  prompt: string;
  /** 最初のコマに使った絵。消えておれば null(テキストのみで焚いた動画も null) */
  firstFrameImageId: string | null;
  /** 最初のコマの出所。Gallery の絵か、手元から添えたファイルか。絵が無ければ null */
  firstFrameKind: ReferenceKind | null;
  /** 最後のコマに使った絵。指定せぬ動画は null */
  lastFrameImageId: string | null;
  /** 最後のコマの出所。指定せぬ動画は null */
  lastFrameKind: ReferenceKind | null;
  /** 絵の効かせ方。古い行は「終始」じゃ */
  mode: VideoMode;
  aspect: VideoAspect;
  /** 要求した解像度(メガピクセル) */
  megapixels: VideoMegapixels;
  /** 要求した秒数 */
  seconds: number;
  /** 丸めた実フレーム数(17k+5)。実尺は frames / 24 秒 */
  frames: number;
  /** サンプリングの step 数 */
  steps: VideoSteps;
  seed: number | null;
  status: VideoStatus;
  /** ComfyUI の prompt_id。状態照会と取り消しに使う */
  comfyPromptId: string | null;
  /** 失敗・取り消しの理由。成功時は null */
  error: string | null;
  /** 整えの進み具合。頼んでおらねば null */
  cleanseStatus: CleanseStatus | null;
  /** 整えに添えるコンテキスト表。後から回すゆえ行に控える */
  cleanseContextId: string | null;
  /** 整えに使うモデル(lib/llmModels.ts の id)。後から回すゆえ行に控える */
  cleanseLlmModel: string | null;
  /** 整えが失敗した理由。成功・未要求は null */
  cleanseError: string | null;
  /** 整えを始めた時刻。宙吊り(サーバが途中で落ちた品)の見極めに使う */
  cleanseStartedAt: string | null;
  /** ISO 8601 */
  createdAt: string;
}

/** 動画生成の依頼。投入に要る最小限じゃ */
export interface VideoGenerationInput {
  prompt: string;
  /** 最初のコマの絵。無ければテキストだけで焚く(T2VA) */
  firstFrameImageId: string | null;
  firstFrameKind: ReferenceKind | null;
  /** 最後のコマに留める絵。指定せぬなら null(最初のコマから自由に動く) */
  lastFrameImageId: string | null;
  lastFrameKind: ReferenceKind | null;
  /** 絵の効かせ方。reference なら 2 枚は参照(<Picture 1>, <Picture 2>)になる */
  mode: VideoMode;
  seconds: number;
  aspect: VideoAspect;
  megapixels: VideoMegapixels;
  steps: VideoSteps;
  /** 未指定なら乱数を振る */
  seed?: number;
}

export type VideoGenerationResult =
  | {
      ok: true;
      video: GeneratedVideo;
      /** 投入前に oMLX をどうしたか(画面に出す一言) */
      note?: string;
    }
  | { ok: false; error: string };
