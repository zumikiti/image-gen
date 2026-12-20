/**
 * MiniMax H3 の API 形式グラフ(`h3/skeleton.json`)を依頼に合わせて書き換える純関数。
 *
 * ノード ID は決め打ちせず **class_type で探し、リンクを 1 ホップ辿る**。
 * ComfyUI の UI でノードを足し引きしても番号は変わるゆえ、番号を埋め込むと
 * 静かに壊れる。壊れ方は「30 分待って出来損ないが出る」ゆえ、ここは厳しく検査する。
 */

import {
  DEFAULT_VIDEO_MODE,
  usesTurbo,
  type VideoAspect,
  type VideoMode,
} from "./types";

export interface H3Node {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: unknown;
}

/** ComfyUI の `/prompt` が受ける形。ノード ID をキーにした平坦な辞書じゃ */
export type H3Graph = Record<string, H3Node>;

export const FRAME_RATE = 24;

/**
 * 要求した秒数を H3 の尺へ丸める。skeleton の数式
 * `max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17` と同じ計算じゃ。
 */
export function framesForSeconds(seconds: number): number {
  const rounded = Math.max(5, Math.round(seconds * FRAME_RATE));
  // ComfyUI の数式は Python と同じ「負にならぬ剰余」じゃ。JS の % は負を返すゆえ畳む
  const adjust = (((5 - (rounded % 17)) % 17) + 17) % 17;
  return rounded + adjust;
}

/** フレーム数から実尺(秒)を出す。画面に「5 秒 → 5.17 秒」と出すために使う */
export function secondsForFrames(frames: number): number {
  return frames / FRAME_RATE;
}

export interface H3Overrides {
  prompt: string;
  /**
   * 最初のコマに使う絵。省く(空文字・null)なら口を開けず、テキストだけで焚く(T2VA)
   */
  firstFrameImage?: string | null;
  /**
   * 最後のコマに留める絵。省く(空文字・null)なら口を開けぬ——
   * 最初のコマだけの今までの道をそのまま保つためじゃ
   */
  lastFrameImage?: string | null;
  /**
   * 絵の効かせ方。省けば今までの「終始」じゃ。
   * `reference` なら最初・最後のコマの口を閉じ、絵は参照として添える
   */
  mode?: VideoMode;
  /**
   * 参照させる絵(`<Picture 1>`, `<Picture 2>` …)。reference のときだけ使う。
   * 省くか空なら参照無しで焚く(テキストだけの道と同じになる)
   */
  referenceImages?: readonly string[] | null;
  /**
   * 参照を何に揃えて縮めるか。`max` は 2048px の短辺で一番よく似るが数倍遅い
   */
  refImageSize?: "match" | "max";
  /** 要求した秒数。丸めはここで行う */
  seconds: number;
  /** サンプリングの step 数。turbo LoRA の有無に関わらずこの値で回す */
  steps: number;
  seed: number;
  aspect: VideoAspect;
  /** 出力の解像度(メガピクセル)。縦横は ResolutionSelector がアスペクトから決める */
  megapixels: number;
  /** 出力の filename_prefix。動画 ID を混ぜて識別できるようにする */
  prefix: string;
}

function findAll(graph: H3Graph, classType: string): H3Node[] {
  return Object.values(graph).filter((node) => node?.class_type === classType);
}

function findOne(graph: H3Graph, classType: string, what: string): H3Node {
  return findOneEntry(graph, classType, what)[1];
}

/** ノードと、その番号を一緒に取る。品を差し替えるときは番号が要るゆえじゃ */
function findOneEntry(
  graph: H3Graph,
  classType: string,
  what: string,
): [string, H3Node] {
  const found = Object.entries(graph).find(
    ([, node]) => node?.class_type === classType,
  );
  if (!found) {
    throw new Error(
      `グラフに ${classType} がありません(${what})。ComfyUI で workflow を確かめ、skeleton を取り直してください`,
    );
  }
  return found;
}

/**
 * 空いておるノード番号を取る。subgraph の `105:104` とは名前空間が別ゆえ、
 * 素の番号だけを見れば足りる
 */
function freeNodeId(graph: H3Graph): string {
  let max = 0;
  for (const key of Object.keys(graph)) {
    if (/^\d+$/.test(key)) max = Math.max(max, Number(key));
  }
  let id = max + 1;
  while (graph[String(id)]) id += 1;
  return String(id);
}

/** 絵を読む LoadImage を足し、そのノード ID を返す */
function addLoadImage(graph: H3Graph, image: string): string {
  const id = freeNodeId(graph);
  graph[id] = { class_type: "LoadImage", inputs: { image } };
  return id;
}

/** `[ノードID, 出力番号]` のリンクを 1 ホップ辿る */
function resolveLink(graph: H3Graph, value: unknown): H3Node | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [id] = value;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  return graph[String(id)];
}

/** どこかからリンクされておるノード ID を集める(リンクは入れ子にもなり得る) */
function referencedNodeIds(graph: H3Graph): Set<string> {
  const referenced = new Set<string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) {
      if (
        value.length === 2 &&
        (typeof value[0] === "string" || typeof value[0] === "number") &&
        typeof value[1] === "number"
      ) {
        referenced.add(String(value[0]));
        return;
      }
      for (const item of value) collect(item);
      return;
    }
    if (value && typeof value === "object") {
      for (const item of Object.values(value)) collect(item);
    }
  };
  for (const node of Object.values(graph)) collect(node?.inputs);
  return referenced;
}

/**
 * 絵を読むためだけのノード。テキストだけで焚くときは参照する者が居なくなるゆえ、
 * 残すと ComfyUI が「空の画像路」で 400 を返す。
 */
const IMAGE_ONLY_NODE_TYPES = [
  "LoadImage",
  "ImageScaleToTotalPixels",
  "GetImageSize",
];

/**
 * 誰からも参照されておらぬ絵のノードを落とす。
 * 落とした結果また参照されなくなった品が出るゆえ、落ちなくなるまで繰り返す
 * (GetImageSize が消えれば、その上流の ImageScaleToTotalPixels も消える)。
 */
function pruneImageNodes(graph: H3Graph): void {
  let dropped = true;
  while (dropped) {
    dropped = false;
    const referenced = referencedNodeIds(graph);
    for (const [id, node] of Object.entries(graph)) {
      if (!IMAGE_ONLY_NODE_TYPES.includes(node?.class_type ?? "")) continue;
      if (referenced.has(id)) continue;
      delete graph[id];
      dropped = true;
    }
  }
}

/**
 * turbo LoRA の on/off を書き換える。skeleton では 2 つの ComfySwitchNode が
 * 同じ真偽値で「LoRA の有無」と「step 数」を選んでおるゆえ、その上流を掴む。
 */
function setTurbo(graph: H3Graph, enabled: boolean): void {
  for (const switchNode of findAll(graph, "ComfySwitchNode")) {
    const upstream = resolveLink(graph, switchNode.inputs.switch);
    if (upstream?.class_type === "PrimitiveBoolean") {
      upstream.inputs.value = enabled;
      return;
    }
  }
  throw new Error(
    "グラフに turbo LoRA の切り替え(ComfySwitchNode)が見つかりません。skeleton を取り直してください",
  );
}

/**
 * 尺の入力(秒を保持する上流ノード)を探す。
 * 数式ノードの `values.a` を辿るゆえ、丸めの式を書き換えずに済む。
 */
function findDurationInput(graph: H3Graph): H3Node {
  for (const expression of findAll(graph, "ComfyMathExpression")) {
    if (!String(expression.inputs.expression ?? "").includes("24")) continue;
    const upstream = resolveLink(graph, expression.inputs["values.a"]);
    if (upstream && typeof upstream.inputs.value === "number") {
      return upstream;
    }
  }
  throw new Error(
    "グラフに尺(秒)の入力が見つかりません。skeleton を取り直してください",
  );
}

/**
 * 最初・最後のコマの口を持つ品を、参照(`<Picture n>`)の品へ入れ替える。
 *
 * 口の名前も意味も違うゆえ、`first_frame` / `last_frame` を消して回るより
 * 品ごと替える方が確かじゃ。`clip` や `width` の繋がりはそのまま引き継ぐ。
 */
function swapToReferenceNode(graph: H3Graph, overrides: H3Overrides): void {
  const [id, videoNode] = findOneEntry(
    graph,
    "MiniMaxH3ImageToVideo",
    "プロンプト",
  );
  const { clip, vae, width, height, length } = videoNode.inputs;

  const images = (overrides.referenceImages ?? [])
    .map((image) => image.trim())
    .filter((image) => image !== "");

  const node: H3Node = {
    class_type: "MiniMaxH3ReferenceToVideo",
    inputs: {
      prompt: overrides.prompt,
      clip,
      vae,
      width,
      height,
      length,
      ref_image_size: overrides.refImageSize ?? "match",
    },
  };

  if (images.length > 0) {
    // ComfyUI の autogrow は `ref_image_0`, `ref_image_1` … と平らに並べる
    const refs: Record<string, [string, number]> = {};
    images.forEach((image, index) => {
      refs[`ref_image_${index}`] = [addLoadImage(graph, image), 0];
    });
    node.inputs.ref_images = refs;
  }

  graph[id] = node;

  // 最初のコマを読む LoadImage(空の道)は参照されなくなるゆえ落とす
  pruneImageNodes(graph);
}

/**
 * 依頼を反映した新しいグラフを返す。引数のグラフは書き換えぬ
 * (テンプレートを毎回そのまま使い回すためじゃ)。
 */
export function applyH3Overrides(
  graph: H3Graph,
  overrides: H3Overrides,
): H3Graph {
  const next = structuredClone(graph);

  const videoNode = findOne(next, "MiniMaxH3ImageToVideo", "プロンプト");
  videoNode.inputs.prompt = overrides.prompt;

  if ((overrides.mode ?? DEFAULT_VIDEO_MODE) === "reference") {
    swapToReferenceNode(next, overrides);
  } else {
    // 最初のコマは任意じゃ。省く(空文字・null)なら口を開けず、テキストだけで焚く
    const firstFrameImage = overrides.firstFrameImage?.trim() ?? "";
    if (firstFrameImage !== "") {
      findOne(next, "LoadImage", "最初のコマ").inputs.image = firstFrameImage;
    } else {
      delete videoNode.inputs.first_frame;
    }

    // 最後のコマも任意じゃ。指定があれば読む口を足して繋ぐ
    // (最初のコマが無い依頼に留め先だけを渡す道は無い——T2VA には留め先が無い)
    const lastFrameImage = overrides.lastFrameImage?.trim() ?? "";
    if (firstFrameImage !== "" && lastFrameImage !== "") {
      const lastFrameNodeId = addLoadImage(next, lastFrameImage);
      videoNode.inputs.last_frame = [lastFrameNodeId, 0];
    }

    // テキストだけで焚くなら、参照されなくなった絵のノードを落とす
    if (firstFrameImage === "") pruneImageNodes(next);
  }

  findDurationInput(next).inputs.value = overrides.seconds;

  // step 数は BasicScheduler が持つ。skeleton では switch 越しに繋がっておるが、
  // 選ばれた値を直に入れる(switch は turbo の真偽で 8 か 20 かを選ぶだけじゃ)
  findOne(next, "BasicScheduler", "step 数").inputs.steps = overrides.steps;

  // turbo LoRA は蒸留済みの短い step 用じゃ。長く焚くなら外す——付けたままだと絵が焼ける
  setTurbo(next, usesTurbo(overrides.steps));

  findOne(next, "RandomNoise", "seed").inputs.noise_seed = overrides.seed;

  // ResolutionSelector は無くても動く(幅と高さが直に書かれた workflow もある)
  const resolution = findAll(next, "ResolutionSelector")[0];
  if (resolution) {
    resolution.inputs.aspect_ratio = overrides.aspect;
    resolution.inputs.megapixels = overrides.megapixels;
  }

  const save = findAll(next, "SaveVideo")[0] ?? findAll(next, "SaveImage")[0];
  if (!save) {
    throw new Error(
      "グラフに保存ノードがありません。skeleton を取り直してください",
    );
  }
  save.inputs.filename_prefix = overrides.prefix;

  return next;
}
