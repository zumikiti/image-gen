import { test } from "node:test";
import assert from "node:assert/strict";

import { parseVariantPrompts } from "../src/lib/cleanse.ts";
import {
  normalizeCount,
  normalizeImageStrength,
  parseGenerationInput,
} from "../src/lib/generations.ts";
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

test("整えの返す N 案は、包みを剥がして拾う", () => {
  assert.deepEqual(parseVariantPrompts('["a","b","c"]'), ["a", "b", "c"]);

  // コードフェンスや前置きが付いても拾う
  assert.deepEqual(parseVariantPrompts('```json\n["夜の港", "昼の港"]\n```'), [
    "夜の港",
    "昼の港",
  ]);
  assert.deepEqual(parseVariantPrompts('案はこちらです:\n["a"]\n以上'), ["a"]);

  // 文字列でない要素・空文字は落とす
  assert.deepEqual(parseVariantPrompts('["a", 2, "", "  b  "]'), ["a", "b"]);

  assert.equal(parseVariantPrompts("配列ではありません"), null);
  assert.equal(parseVariantPrompts('{"a": 1}'), null);
  assert.equal(parseVariantPrompts("[]"), null);
  assert.equal(parseVariantPrompts(""), null);
});

test("消せるのは焚き中の 1 枚だけを除いた未完の行じゃ", () => {
  assert.equal(isDeletableGeneration("staged"), true);
  assert.equal(isDeletableGeneration("queued"), true);
  assert.equal(isDeletableGeneration("failed"), true);

  // mflux には生成を中断する口が無いゆえ、焚き中は残す
  assert.equal(isDeletableGeneration("running"), false);
});
