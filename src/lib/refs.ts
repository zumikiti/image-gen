/**
 * 参考画像(Generation の種)の層。
 *
 * 出所は 2 つじゃ — Gallery の絵(`data/images`)と、手元から添えたファイル
 * (`data/refs`)。焚くときも整えの vision に渡すときも、この 2 つを同じように扱う。
 */

import sharp from "sharp";

import { readImageFile, readRefFile, saveRefFile } from "./storage";
import { encodeVisionDataUrl } from "./vision";
import type { ReferenceKind } from "./types";

/**
 * 添付の長辺の上限。焚くときに mflux が目的の寸法へ縮めるゆえ、これで十分じゃ。
 * 大きな写真をそのまま控えると、束で積んだときにディスクだけ食う。
 */
const REFERENCE_MAX_EDGE = 1536;

/**
 * 添付された画像を PNG に均して控え、id を返す。
 * EXIF の向きを焼き込み(`rotate()`)、長辺を詰める——以後は誰も元の形を気にせず読める。
 */
export async function saveReference(input: Buffer): Promise<string> {
  const png = await sharp(input)
    .rotate()
    .resize(REFERENCE_MAX_EDGE, REFERENCE_MAX_EDGE, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();

  const id = crypto.randomUUID();
  saveRefFile(id, png);
  return id;
}

/** 参考画像の実体を読む。kind が判らぬ/ファイルが消えておれば undefined */
export function readReference(
  kind: ReferenceKind | null,
  id: string | null,
): Buffer | undefined {
  if (!kind || !id) return undefined;
  return kind === "upload" ? readRefFile(id) : readImageFile(id);
}

/** 整えの vision に渡す data URL。絵が消えておれば undefined(整えは絵なしで回る) */
export async function referenceDataUrl(
  kind: ReferenceKind | null,
  id: string | null,
): Promise<string | undefined> {
  const data = readReference(kind, id);
  if (!data) return undefined;
  return encodeVisionDataUrl(data);
}
