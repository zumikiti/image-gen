/**
 * ローカル LLM の vision に渡す画像を data URL にする層。
 *
 * 原本の PNG は 1MB 超のこともあるが、LLM 側で結局縮められるゆえ、
 * 長辺を落とした JPEG にしてから base64 で運ぶ。
 */

import sharp from "sharp";

/** vision に渡す画像の長辺。これ以上は運ぶだけ無駄じゃ */
export const VISION_MAX_EDGE = 768;

/** JPEG の品質。プロンプト調整に要る描写は保てる範囲まで詰める */
const QUALITY = 80;

/** PNG(またはその他の形式)を vision 用の data URL に落とす */
export async function encodeVisionDataUrl(image: Buffer): Promise<string> {
  const jpeg = await sharp(image)
    .resize(VISION_MAX_EDGE, VISION_MAX_EDGE, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: QUALITY })
    .toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}
