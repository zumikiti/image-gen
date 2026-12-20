import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isVideoAspect,
  normalizeMegapixels,
  normalizeSeconds,
  normalizeSteps,
  parseVideoInput,
} from "../src/lib/videos.ts";
import {
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_VIDEO_STEPS,
  VIDEO_ASPECTS,
  VIDEO_MEGAPIXELS,
  VIDEO_SECONDS,
  VIDEO_STEPS,
  isCleanseOpen,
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

  assert.equal(normalizeSteps(16), undefined);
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

test("削除できるのは生成の終わった動画(完成・失敗・取り消し)と仕込みだけ", () => {
  assert.equal(isDeletableVideo("staged"), true);
  assert.equal(isDeletableVideo("succeeded"), true);
  assert.equal(isDeletableVideo("failed"), true);
  assert.equal(isDeletableVideo("canceled"), true);

  // 待ち・生成中を消すと ComfyUI 側に取り残しが出る
  assert.equal(isDeletableVideo("queued"), false);
  assert.equal(isDeletableVideo("running"), false);
});

test("整えが片付いておらぬのは、待ちと中のときだけ", () => {
  assert.equal(isCleanseOpen("pending"), true);
  assert.equal(isCleanseOpen("running"), true);

  // 片付いた品は投入も「直す」も妨げぬ
  assert.equal(isCleanseOpen("done"), false);
  assert.equal(isCleanseOpen("failed"), false);
  assert.equal(isCleanseOpen(null), false);
});

test("仕込みの検めは、型と範囲を一箇所で均す", () => {
  const valid = {
    prompt: "  夜の市場を歩くホロ  ",
    firstFrameImageId: " img-1 ",
    firstFrameKind: "image",
    lastFrameImageId: "",
    lastFrameKind: "",
    seconds: 5,
    aspect: VIDEO_ASPECTS[0],
    megapixels: DEFAULT_VIDEO_MEGAPIXELS,
    steps: DEFAULT_VIDEO_STEPS,
    seed: "",
  };

  const parsed = parseVideoInput(valid);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.input.prompt, "夜の市場を歩くホロ");
  assert.equal(parsed.input.firstFrameImageId, "img-1");
  assert.equal(parsed.input.firstFrameKind, "image");
  // 空の seed は「投入のときに振る」を意味するゆえ、undefined のまま通す
  assert.equal(parsed.input.seed, undefined);

  const seeded = parseVideoInput({ ...valid, seed: " 42 " });
  assert.equal(seeded.ok, true);
  if (seeded.ok) assert.equal(seeded.input.seed, 42);

  assert.equal(parseVideoInput({ ...valid, prompt: "   " }).ok, false);
  // 最初のコマの出所は Gallery の絵か手元の添付だけじゃ
  assert.equal(
    parseVideoInput({ ...valid, firstFrameKind: "upload" }).ok,
    true,
  );
  assert.equal(parseVideoInput({ ...valid, firstFrameKind: "url" }).ok, false);
  assert.equal(parseVideoInput({ ...valid, firstFrameKind: "" }).ok, false);
  assert.equal(
    parseVideoInput({ ...valid, seconds: VIDEO_SECONDS.max + 1 }).ok,
    false,
  );
  assert.equal(parseVideoInput({ ...valid, aspect: "1:1" }).ok, false);
  assert.equal(parseVideoInput({ ...valid, megapixels: 0.5 }).ok, false);
  assert.equal(parseVideoInput({ ...valid, steps: 16 }).ok, false);
  // 蒸留 LoRA を外す 20 step も選べる
  assert.equal(parseVideoInput({ ...valid, steps: 20 }).ok, true);
  assert.equal(parseVideoInput({ ...valid, seed: "-1" }).ok, false);
  assert.equal(parseVideoInput({ ...valid, seed: "1.5" }).ok, false);
});

test("最初のコマは任意じゃが、最後のコマはそれを伴うときだけ通す", () => {
  const textOnly = {
    prompt: "星を見上げる少女",
    firstFrameImageId: "",
    firstFrameKind: "",
    lastFrameImageId: "",
    lastFrameKind: "",
    seconds: 5,
    aspect: VIDEO_ASPECTS[0],
    megapixels: DEFAULT_VIDEO_MEGAPIXELS,
    steps: DEFAULT_VIDEO_STEPS,
    seed: "",
  };

  // 絵が無ければテキストだけで焚く。出所も「無い」で均す
  const parsed = parseVideoInput(textOnly);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.input.firstFrameImageId, null);
    assert.equal(parsed.input.firstFrameKind, null);
  }

  // 絵が無いのに留め先だけを渡す道は無い(アンカー行の無い FL2VA は組めぬ)
  assert.equal(
    parseVideoInput({
      ...textOnly,
      lastFrameImageId: "img-2",
      lastFrameKind: "image",
    }).ok,
    false,
  );
});

test("最後のコマは任意じゃが、選んだなら出所も揃う", () => {
  const valid = {
    prompt: "夜の市場を歩くホロ",
    firstFrameImageId: "img-1",
    firstFrameKind: "image",
    lastFrameImageId: "",
    lastFrameKind: "",
    seconds: 5,
    aspect: VIDEO_ASPECTS[0],
    megapixels: DEFAULT_VIDEO_MEGAPIXELS,
    steps: DEFAULT_VIDEO_STEPS,
    seed: "",
  };

  // 未指定は null で通す
  const none = parseVideoInput(valid);
  assert.equal(none.ok, true);
  if (none.ok) {
    assert.equal(none.input.lastFrameImageId, null);
    assert.equal(none.input.lastFrameKind, null);
  }

  // 空白だけも「指定なし」じゃ
  const blank = parseVideoInput({
    ...valid,
    lastFrameImageId: "  ",
    lastFrameKind: "",
  });
  assert.equal(blank.ok, true);
  if (blank.ok) assert.equal(blank.input.lastFrameImageId, null);

  // 選んだなら前後の空白を落として控える
  const picked = parseVideoInput({
    ...valid,
    lastFrameImageId: " img-2 ",
    lastFrameKind: "upload",
  });
  assert.equal(picked.ok, true);
  if (picked.ok) {
    assert.equal(picked.input.lastFrameImageId, "img-2");
    assert.equal(picked.input.lastFrameKind, "upload");
  }

  // 絵はあるのに出所が判らぬ/不正なら弾く
  assert.equal(
    parseVideoInput({
      ...valid,
      lastFrameImageId: "img-2",
      lastFrameKind: "",
    }).ok,
    false,
  );
  assert.equal(
    parseVideoInput({
      ...valid,
      lastFrameImageId: "img-2",
      lastFrameKind: "url",
    }).ok,
    false,
  );
});

test("合成では 2 枚目だけでも通り、参照の効かせ方で通す", () => {
  const base = {
    prompt: "この 2 枚を 1 つの場面に",
    firstFrameImageId: "",
    firstFrameKind: "",
    lastFrameImageId: "img-2",
    lastFrameKind: "image",
    seconds: 5,
    aspect: VIDEO_ASPECTS[0],
    megapixels: DEFAULT_VIDEO_MEGAPIXELS,
    steps: DEFAULT_VIDEO_STEPS,
    seed: "",
  };

  // 終始では留め先だけを渡せぬ
  assert.equal(parseVideoInput(base).ok, false);

  // 合成では 2 枚目は参照ゆえ、1 枚目が無くても通す
  const reference = parseVideoInput({ ...base, mode: "reference" });
  assert.equal(reference.ok, true);
  if (reference.ok) assert.equal(reference.input.mode, "reference");

  // 知らぬ値は既定(終始)へ均す
  const unknown = parseVideoInput({ ...base, mode: "unknown" });
  assert.equal(unknown.ok, false);
  const fallback = parseVideoInput({
    ...base,
    firstFrameImageId: "img-1",
    firstFrameKind: "image",
    mode: "unknown",
  });
  assert.equal(fallback.ok, true);
  if (fallback.ok) assert.equal(fallback.input.mode, "frames");
});
