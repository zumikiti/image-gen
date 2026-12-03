/**
 * 参考画像の効かせ方(Reference Mode)の品揃え。
 *
 * 効かせ方は「強さ一つの数値」では表せぬ——強さを上げれば人物も背景も固まり、
 * 下げれば両方動く。ゆえに「何を保ち、何を変えるか」を名付けて組にする。
 * モードを増やすときはここに定義を 1 つ足すだけでよい(モデルカタログと同じ流儀)。
 */

import type { ReferenceMode } from "./types";

export interface ReferenceModeDefinition {
  id: ReferenceMode;
  /** フォームに出す名前 */
  label: string;
  /** フォームに添える一言 */
  hint: string;
  /** 選んだときに入れる縛りの既定値。選んだ後で直せる */
  defaultStrength: number;
  /**
   * 焚くときに絵を送るか。false なら vision(整え)にだけ見せ、
   * 生成は本文から焚く——場面もポーズも初めから自由になる。
   */
  keepsImage: boolean;
  /**
   * 整えに添える指示。vision に見せた絵から何を写し、何を変えてよいかを告げる。
   * ここが緩むと「別の場面に」が効かぬゆえ、変えてよい範囲を明示する。
   */
  instruction: string;
}

export const REFERENCE_MODES: readonly ReferenceModeDefinition[] = [
  {
    id: "refine",
    label: "そのまま手直し(構図ごと保つ)",
    hint: "絵を写し、指示した部分(表情・髪型・光)だけを変える",
    defaultStrength: 0.4,
    keepsImage: true,
    instruction:
      "添えた画像は参考画像です。実際に見て、人物・構図・衣装・色・光を書き写してください。" +
      "利用者が変えたいと言った部分(表情・髪型・光など)だけを、その指示に従って変えてかまいません。" +
      "絵に無い題材を勝手に足してはなりません。",
  },
  {
    id: "character",
    label: "人物を保ち、場面を変える",
    hint: "人物の見た目を詳しく写し、場面・ポーズは新しく作る",
    defaultStrength: 0.15,
    keepsImage: true,
    instruction:
      "添えた画像は参考画像です。実際に見て、人物の見た目(顔立ち・目の色・髪・体格・年齢感・肌)を具体的に書き写してください。" +
      "場面・背景・ポーズ・構図は、利用者の指示に従って新しく作ってかまいません。" +
      "人物以外の題材を勝手に足してはなりません。",
  },
  {
    id: "background",
    label: "背景を保ち、人物を変える",
    hint: "背景を写し、人物だけ指示に従って変える(効きは弱め)",
    defaultStrength: 0.3,
    keepsImage: true,
    instruction:
      "添えた画像は参考画像です。実際に見て、背景(場所・家具・光・色)を具体的に書き写してください。" +
      "人物だけは、利用者の指示に従って別の人物に変えてかまいません。" +
      "背景に無い題材を勝手に足してはなりません。",
  },
  {
    id: "vision",
    label: "絵は見るだけ(本文から焚く)",
    hint: "人物の見た目だけ写し、ほかは全部新しく作る。絵は焚くときに送らぬ",
    defaultStrength: 0,
    keepsImage: false,
    instruction:
      "添えた画像は参考画像です。実際に見て、人物の見た目(顔立ち・目の色・髪・体格・年齢感・肌)だけを具体的に書き写してください。" +
      "場面・背景・ポーズ・構図は、利用者の指示に従って新しく作ってかまいません。" +
      "絵に無い題材を勝手に足してはなりません。",
  },
];

/** 参考画像を添えたときの既定の効かせ方。今までの振る舞い(手直し)に揃えておる */
export const DEFAULT_REFERENCE_MODE: ReferenceMode = "refine";

export function isReferenceMode(value: unknown): value is ReferenceMode {
  return REFERENCE_MODES.some((mode) => mode.id === value);
}

export function findReferenceMode(
  id: string,
): ReferenceModeDefinition | undefined {
  return REFERENCE_MODES.find((mode) => mode.id === id);
}
