import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isVideoAspect,
  normalizeMegapixels,
  normalizeSeconds,
  normalizeSteps,
} from "../src/lib/videos.ts";
import {
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_VIDEO_STEPS,
  VIDEO_ASPECTS,
  VIDEO_MEGAPIXELS,
  VIDEO_SECONDS,
  VIDEO_STEPS,
  isDeletableVideo,
} from "../src/lib/types.ts";

test("尺は範囲内の整数だけを受け付ける", () => {
  assert.equal(normalizeSeconds(5), 5);
  assert.equal(normalizeSeconds(5.4), 5);
  assert.equal(normalizeSeconds(VIDEO_SECONDS.min), VIDEO_SECONDS.min);
  assert.equal(normalizeSeconds(VIDEO_SECONDS.max), VIDEO_SECONDS.max);

  assert.equal(normalizeSeconds(VIDEO_SECONDS.min - 1), undefined);
  assert.equal(normalizeSeconds(VIDEO_SECONDS.max + 1), undefined);
  assert.equal(normalizeSeconds("5"), undefined);
  assert.equal(normalizeSeconds(Number.NaN), undefined);
  assert.equal(normalizeSeconds(undefined), undefined);
});

test("step 数は選択肢にある値だけを通す", () => {
  for (const steps of VIDEO_STEPS) {
    assert.equal(normalizeSteps(steps), steps);
  }
  assert.ok(VIDEO_STEPS.includes(DEFAULT_VIDEO_STEPS));

  assert.equal(normalizeSteps(20), undefined);
  assert.equal(normalizeSteps(0), undefined);
  assert.equal(normalizeSteps(8.5), undefined);
  assert.equal(normalizeSteps("8"), undefined);
  assert.equal(normalizeSteps(undefined), undefined);
});

test("解像度は選択肢にある値だけを通す", () => {
  for (const megapixels of VIDEO_MEGAPIXELS) {
    assert.equal(normalizeMegapixels(megapixels), megapixels);
  }
  assert.ok(VIDEO_MEGAPIXELS.includes(DEFAULT_VIDEO_MEGAPIXELS));

  assert.equal(normalizeMegapixels(0.5), undefined);
  assert.equal(normalizeMegapixels(0), undefined);
  assert.equal(normalizeMegapixels("0.4"), undefined);
  assert.equal(normalizeMegapixels(undefined), undefined);
});

test("アスペクトは ComfyUI が受ける 8 種だけを通す", () => {
  assert.equal(VIDEO_ASPECTS.length, 8);
  for (const aspect of VIDEO_ASPECTS) {
    assert.ok(isVideoAspect(aspect), `${aspect} が弾かれた`);
  }

  assert.equal(isVideoAspect("1:1"), false);
  assert.equal(isVideoAspect(""), false);
  assert.equal(isVideoAspect(undefined), false);
});

test("削除できるのは生成の終わった動画(完成・失敗・取り消し)だけ", () => {
  assert.equal(isDeletableVideo("succeeded"), true);
  assert.equal(isDeletableVideo("failed"), true);
  assert.equal(isDeletableVideo("canceled"), true);

  // 待ち・生成中を消すと ComfyUI 側に取り残しが出る
  assert.equal(isDeletableVideo("queued"), false);
  assert.equal(isDeletableVideo("running"), false);
});
