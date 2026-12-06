import { test } from "node:test";
import assert from "node:assert/strict";

import { parseCleanseItems } from "../src/lib/cleanse.ts";
import {
  normalizeCount,
  normalizeImageStrength,
  parseGenerationInput,
} from "../src/lib/generations.ts";
import {
  DEFAULT_REFERENCE_MODE,
  REFERENCE_MODES,
} from "../src/lib/referenceModes.ts";
import {
  DEFAULT_IMAGE_STRENGTH,
  GENERATION_COUNT,
  isDeletableGeneration,
} from "../src/lib/types.ts";

test("枚数は 1〜20 の整数だけを受け付ける", () => {
  assert.equal(normalizeCount(1), 1);
  assert.equal(normalizeCount(GENERATION_COUNT.max), 20);
  assert.equal(normalizeCount(" 15 "), 15);

  assert.equal(normalizeCount(0), undefined);
  assert.equal(normalizeCount(GENERATION_COUNT.max + 1), undefined);
  assert.equal(normalizeCount(2.5), undefined);
  assert.equal(normalizeCount(""), undefined);
  assert.equal(normalizeCount("十五"), undefined);
  assert.equal(normalizeCount(undefined), undefined);
});

test("縛りは 0〜1 の数だけを通す", () => {
  assert.equal(normalizeImageStrength(0), 0);
  assert.equal(normalizeImageStrength(1), 1);
  assert.equal(normalizeImageStrength("0.35"), 0.35);

  assert.equal(normalizeImageStrength(-0.1), undefined);
  assert.equal(normalizeImageStrength(1.1), undefined);
  assert.equal(normalizeImageStrength(""), undefined);
  assert.equal(normalizeImageStrength(Number.NaN), undefined);
});

test("仕込みの検めは、枚数と参考画像の組を一箇所で均す", () => {
  const valid = {
    prompt: "  夕暮れの港に立つホロ  ",
    model: "mflux",
    size: "1024x1024",
    quality: "auto",
    count: "15",
    referenceKind: "",
    referenceId: "",
    imageStrength: "",
    referenceMode: "",
  };

  const parsed = parseGenerationInput(valid);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.input.prompt, "夕暮れの港に立つホロ");
  assert.equal(parsed.input.count, 15);
  // 参考画像を添えねば縛りは持たぬ(条件の組に残さぬ)
  assert.equal(parsed.input.referenceKind, null);
  assert.equal(parsed.input.referenceId, null);
  assert.equal(parsed.input.imageStrength, null);

  const withReference = parseGenerationInput({
    ...valid,
    count: "1",
    referenceKind: "image",
    referenceId: " img-1 ",
    imageStrength: "",
  });
  assert.equal(withReference.ok, true);
  if (withReference.ok) {
    assert.equal(withReference.input.referenceKind, "image");
    assert.equal(withReference.input.referenceId, "img-1");
    // 空の縛りは既定へ落ちる(mflux 自身の既定と同じ)
    assert.equal(withReference.input.imageStrength, DEFAULT_IMAGE_STRENGTH);
  }

  assert.equal(parseGenerationInput({ ...valid, prompt: "   " }).ok, false);
  assert.equal(parseGenerationInput({ ...valid, model: "nope" }).ok, false);
  assert.equal(parseGenerationInput({ ...valid, size: "640x640" }).ok, false);
  assert.equal(parseGenerationInput({ ...valid, quality: "ultra" }).ok, false);
  assert.equal(
    parseGenerationInput({ ...valid, count: GENERATION_COUNT.max + 1 }).ok,
    false,
  );
  // 出所と id は揃っておらねばならぬ
  assert.equal(
    parseGenerationInput({ ...valid, referenceKind: "image" }).ok,
    false,
  );
  assert.equal(
    parseGenerationInput({ ...valid, referenceId: "img-1" }).ok,
    false,
  );
  assert.equal(
    parseGenerationInput({ ...valid, referenceKind: "url", referenceId: "x" })
      .ok,
    false,
  );
  assert.equal(
    parseGenerationInput({
      ...valid,
      referenceKind: "image",
      referenceId: "img-1",
      imageStrength: "2",
    }).ok,
    false,
  );
});

test("効かせ方は品揃えから選び、既定の縛りを入れる", () => {
  // 品揃えそのものの健全さ(縛りの範囲・id の重複なし・既定が居る)
  for (const mode of REFERENCE_MODES) {
    assert.ok(
      mode.defaultStrength >= 0 && mode.defaultStrength <= 1,
      `${mode.id} の縛りが範囲外`,
    );
  }
  assert.equal(
    new Set(REFERENCE_MODES.map((mode) => mode.id)).size,
    REFERENCE_MODES.length,
  );
  assert.ok(REFERENCE_MODES.some((mode) => mode.id === DEFAULT_REFERENCE_MODE));

  const withReference = {
    prompt: "窓辺の狐",
    model: "mflux",
    size: "1024x1024",
    quality: "auto",
    count: "1",
    referenceKind: "image",
    referenceId: "img-1",
    imageStrength: "",
    referenceMode: "character",
  };

  const character = parseGenerationInput(withReference);
  assert.equal(character.ok, true);
  if (character.ok) {
    assert.equal(character.input.referenceMode, "character");
    // 空の縛りはモードの既定へ(人物を保つなら 0.15)
    assert.equal(character.input.imageStrength, 0.15);
  }

  // 絵を焚きに送らぬモードは、縛りを持たぬ(0 で控える)
  const vision = parseGenerationInput({
    ...withReference,
    referenceMode: "vision",
    imageStrength: "0.6",
  });
  assert.equal(vision.ok, true);
  if (vision.ok) assert.equal(vision.input.imageStrength, 0);

  // 空なら既定(手直し)
  const fallback = parseGenerationInput({
    ...withReference,
    referenceMode: "",
    imageStrength: "",
  });
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    assert.equal(fallback.input.referenceMode, DEFAULT_REFERENCE_MODE);
    assert.equal(fallback.input.imageStrength, DEFAULT_IMAGE_STRENGTH);
  }

  // 知らぬ効かせ方は弾く
  assert.equal(
    parseGenerationInput({ ...withReference, referenceMode: "nope" }).ok,
    false,
  );
});

test("整えの返す案は、題名と本文の組で拾う", () => {
  // 1 枚ならオブジェクト、N 枚なら配列
  assert.deepEqual(parseCleanseItems('{"title":"窓辺の狐","prompt":"a"}'), [
    { title: "窓辺の狐", prompt: "a" },
  ]);
  assert.deepEqual(
    parseCleanseItems('[{"title":"夜の港","prompt":"a"},{"prompt":"b"}]'),
    [
      { title: "夜の港", prompt: "a" },
      { title: null, prompt: "b" },
    ],
  );

  // コードフェンスや前置きが付いても拾う。前後の空白は詰める
  assert.deepEqual(
    parseCleanseItems('```json\n{"title":" 雪原 ", "prompt":"  b  "}\n```'),
    [{ title: "雪原", prompt: "b" }],
  );
  assert.deepEqual(parseCleanseItems('案はこちらです:\n["a"]\n以上'), [
    { title: null, prompt: "a" },
  ]);

  // 末尾に余分なカンマが付いても読む(LLM のよくある崩れ方じゃ)
  assert.deepEqual(parseCleanseItems('[{"title":"a","prompt":"b"},]'), [
    { title: "a", prompt: "b" },
  ]);

  // 本文が空のものは落とし、全部落ちれば null
  assert.equal(parseCleanseItems('[{"title":"t","prompt":"   "}]'), null);
  assert.equal(parseCleanseItems("配列ではありません"), null);
  assert.equal(parseCleanseItems(""), null);
});

test("上限で切れた配列でも、閉じた案だけは拾う", () => {
  // 8 案を頼んで 6 案目の途中で切れた形。拾える分を捨てる理由が無い
  assert.deepEqual(
    parseCleanseItems(
      '[{"title":"一","prompt":"a"},{"title":"二","prompt":"b"},{"title":"三","pro',
    ),
    [
      { title: "一", prompt: "a" },
      { title: "二", prompt: "b" },
    ],
  );

  // 本文の中の鉤括弧は数えず、波括弧の釣り合いだけを見る
  assert.deepEqual(
    parseCleanseItems('[{"title":"一","prompt":"{ 夜 } の港"},{"title":"二'),
    [{ title: "一", prompt: "{ 夜 } の港" }],
  );

  // 閉じた案が一つも無ければ、従来通り読めぬ返答として扱う
  assert.equal(parseCleanseItems('[{"title":"一","pro'), null);
});

test("消せるのは焚き中の 1 枚だけを除いた未完の行じゃ", () => {
  assert.equal(isDeletableGeneration("staged"), true);
  assert.equal(isDeletableGeneration("queued"), true);
  assert.equal(isDeletableGeneration("failed"), true);

  // mflux には生成を中断する口が無いゆえ、焚き中は残す
  assert.equal(isDeletableGeneration("running"), false);
});
