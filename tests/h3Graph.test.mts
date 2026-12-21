import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  applyH3Overrides,
  framesForSeconds,
  secondsForFrames,
  type H3Graph,
  type H3Node,
  type H3Overrides,
} from "../src/lib/h3Graph.ts";

const SKELETON_PATH = path.join(process.cwd(), "h3", "skeleton.json");

function loadSkeleton(): H3Graph {
  return JSON.parse(fs.readFileSync(SKELETON_PATH, "utf8")) as H3Graph;
}

function findByClass(graph: H3Graph, classType: string): H3Node | undefined {
  return Object.values(graph).find((node) => node.class_type === classType);
}

const OVERRIDES: H3Overrides = {
  prompt: "テスト用のプロンプト",
  firstFrameImage: "abc.png",
  seconds: 5,
  steps: 4,
  seed: 12345,
  aspect: "9:16 (Portrait Widescreen)",
  megapixels: 0.3,
  prefix: "video/test",
};

test("尺は 17k+5 フレームに丸まる", () => {
  assert.equal(framesForSeconds(5), 124);
  assert.equal(secondsForFrames(124), 124 / 24);

  for (let seconds = 3; seconds <= 10; seconds += 1) {
    const frames = framesForSeconds(seconds);
    assert.equal(frames % 17, 5, `${seconds} 秒が 17k+5 になっていない`);
    assert.ok(frames >= 5);
    // 要求した尺より短くならぬ(丸めは切り上げ側)
    assert.ok(frames >= seconds * 24, `${seconds} 秒が短く丸まりすぎておる`);
  }
});

test("要求した尺が長いほどフレームも増える", () => {
  const frames = [3, 4, 5, 6, 7, 8, 9, 10].map(framesForSeconds);
  for (let i = 1; i < frames.length; i += 1) {
    assert.ok(frames[i] > frames[i - 1], `単調増加でない: ${frames}`);
  }
});

test("同梱の skeleton に、差し替えるべきノードが揃っておる", () => {
  const skeleton = loadSkeleton();

  for (const classType of [
    "MiniMaxH3ImageToVideo",
    "LoadImage",
    "RandomNoise",
    "ResolutionSelector",
    "SaveVideo",
    "ComfyMathExpression",
    "BasicScheduler",
  ]) {
    assert.ok(
      findByClass(skeleton, classType),
      `${classType} が skeleton に無い`,
    );
  }
});

test("skeleton を書き換えると、依頼の値が入る", () => {
  const skeleton = loadSkeleton();
  const graph = applyH3Overrides(skeleton, OVERRIDES);

  assert.equal(
    findByClass(graph, "MiniMaxH3ImageToVideo")?.inputs.prompt,
    OVERRIDES.prompt,
  );
  assert.equal(findByClass(graph, "LoadImage")?.inputs.image, "abc.png");
  assert.equal(findByClass(graph, "RandomNoise")?.inputs.noise_seed, 12345);
  assert.equal(
    findByClass(graph, "ResolutionSelector")?.inputs.aspect_ratio,
    "9:16 (Portrait Widescreen)",
  );
  assert.equal(
    findByClass(graph, "ResolutionSelector")?.inputs.megapixels,
    0.3,
  );
  assert.equal(
    findByClass(graph, "SaveVideo")?.inputs.filename_prefix,
    "video/test",
  );

  // step 数は BasicScheduler へ直に入る(switch 越しの 8/20 を上書きする)
  assert.equal(findByClass(graph, "BasicScheduler")?.inputs.steps, 4);

  // 尺は数式ノードの上流(秒を保持する側)へ入る
  const expression = findByClass(graph, "ComfyMathExpression");
  assert.equal(expression?.inputs["values.a"]?.constructor, Array);
  const [upstreamId] = expression?.inputs["values.a"] as [string, number];
  assert.equal(graph[upstreamId]?.inputs.value, 5);
});

test("最後のコマを渡すと、その絵を読む口を足して繋ぐ", () => {
  const graph = applyH3Overrides(loadSkeleton(), {
    ...OVERRIDES,
    lastFrameImage: "last.png",
  });

  const video = findByClass(graph, "MiniMaxH3ImageToVideo");
  const link = video?.inputs.last_frame;
  assert.ok(Array.isArray(link), "last_frame が繋がっておらぬ");

  const lastNode = graph[String((link as [string, number])[0])];
  assert.equal(lastNode?.class_type, "LoadImage");
  assert.equal(lastNode?.inputs.image, "last.png");

  // 最初のコマの口は据え置き(足したことで壊れておらぬ)
  const firstLink = video?.inputs.first_frame as [string, number];
  assert.equal(graph[String(firstLink[0])]?.inputs.image, "abc.png");
});

test("最後のコマを省けば、口を開けぬ(1 枚だけの道を保つ)", () => {
  const graph = applyH3Overrides(loadSkeleton(), OVERRIDES);

  assert.equal(
    findByClass(graph, "MiniMaxH3ImageToVideo")?.inputs.last_frame,
    undefined,
  );
  assert.equal(
    Object.values(graph).filter((node) => node.class_type === "LoadImage")
      .length,
    1,
  );

  // 空白だけも「指定なし」と同じ扱いじゃ
  const blank = applyH3Overrides(loadSkeleton(), {
    ...OVERRIDES,
    lastFrameImage: "  ",
  });
  assert.equal(
    findByClass(blank, "MiniMaxH3ImageToVideo")?.inputs.last_frame,
    undefined,
  );
});

test("元のグラフは書き換えぬ(テンプレートを使い回すため)", () => {
  const skeleton = loadSkeleton();
  const before = JSON.stringify(skeleton);

  applyH3Overrides(skeleton, {
    ...OVERRIDES,
    prompt: "別のプロンプト",
    lastFrameImage: "last.png",
  });
  applyH3Overrides(skeleton, { ...OVERRIDES, prompt: "さらに別" });

  assert.equal(JSON.stringify(skeleton), before);
});

test("ノード ID が変わっても class_type で追従する", () => {
  // UI でノードを足し引きすれば番号は変わる。番号を埋め込んでおらぬことを確かめる
  const synthetic: H3Graph = {
    "901": { class_type: "MiniMaxH3ImageToVideo", inputs: { prompt: "" } },
    "902": { class_type: "LoadImage", inputs: { image: "" } },
    "903": {
      class_type: "ComfyMathExpression",
      inputs: {
        expression:
          "max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17",
        "values.a": ["904", 0],
      },
    },
    "904": { class_type: "PrimitiveFloat", inputs: { value: 5 } },
    "908": {
      class_type: "BasicScheduler",
      inputs: { steps: ["909", 0], scheduler: "simple", denoise: 1.0 },
    },
    "909": { class_type: "PrimitiveInt", inputs: { value: 20 } },
    "910": {
      class_type: "ComfySwitchNode",
      inputs: {
        switch: ["911", 0],
        on_false: ["909", 0],
        on_true: ["909", 0],
      },
    },
    "911": { class_type: "PrimitiveBoolean", inputs: { value: true } },
    "905": { class_type: "RandomNoise", inputs: { noise_seed: 0 } },
    "906": {
      class_type: "ResolutionSelector",
      inputs: { aspect_ratio: "1:1 (Square)" },
    },
    "907": { class_type: "SaveVideo", inputs: { filename_prefix: "old" } },
  };

  const graph = applyH3Overrides(synthetic, OVERRIDES);

  assert.equal(graph["901"].inputs.prompt, OVERRIDES.prompt);
  assert.equal(graph["902"].inputs.image, "abc.png");
  assert.equal(graph["904"].inputs.value, 5);
  assert.equal(graph["908"].inputs.steps, 4);
  assert.equal(graph["905"].inputs.noise_seed, 12345);
  assert.equal(graph["906"].inputs.aspect_ratio, OVERRIDES.aspect);
  assert.equal(graph["906"].inputs.megapixels, OVERRIDES.megapixels);
  assert.equal(graph["907"].inputs.filename_prefix, "video/test");
});

test("最初のコマを省けば、絵の口を外してテキストだけで焚く", () => {
  const skeleton = loadSkeleton();
  const graph = applyH3Overrides(skeleton, {
    ...OVERRIDES,
    firstFrameImage: null,
  });

  // first_frame が繋がったままだと、空の画像路で ComfyUI が 400 を返す
  assert.equal(
    findByClass(graph, "MiniMaxH3ImageToVideo")?.inputs.first_frame,
    undefined,
  );
  assert.equal(
    findByClass(graph, "MiniMaxH3ImageToVideo")?.inputs.last_frame,
    undefined,
  );

  // 絵を読むだけのノードは参照する者が居なくなるゆえ落とす
  for (const classType of [
    "LoadImage",
    "ImageScaleToTotalPixels",
    "GetImageSize",
  ]) {
    assert.equal(
      findByClass(graph, classType),
      undefined,
      `${classType} が残っておる`,
    );
  }

  // 焚くのに要るノードは据え置き
  for (const classType of [
    "UNETLoader",
    "CLIPLoader",
    "SamplerCustomAdvanced",
    "SaveVideo",
  ]) {
    assert.ok(findByClass(graph, classType), `${classType} を落としてしまった`);
  }

  // 空白だけも「絵なし」と同じ扱いじゃ
  const blank = applyH3Overrides(skeleton, {
    ...OVERRIDES,
    firstFrameImage: "  ",
  });
  assert.equal(findByClass(blank, "LoadImage"), undefined);
});

test("長い step 数では蒸留 LoRA を外す", () => {
  const turboFlag = (steps: number): unknown => {
    const graph = applyH3Overrides(loadSkeleton(), { ...OVERRIDES, steps });
    for (const node of Object.values(graph)) {
      if (node.class_type !== "ComfySwitchNode") continue;
      const [upstreamId] = node.inputs.switch as [string, number];
      return graph[upstreamId]?.inputs.value;
    }
    return undefined;
  };

  // 8 step までは蒸留 LoRA を付けたまま、20 step は素のモデルで回す
  assert.equal(turboFlag(2), true);
  assert.equal(turboFlag(4), true);
  assert.equal(turboFlag(8), true);
  assert.equal(turboFlag(20), false);
});

test("要るノードが欠けておれば、黙って進まずに弾く", () => {
  const broken: H3Graph = {
    "1": { class_type: "MiniMaxH3ImageToVideo", inputs: { prompt: "" } },
  };

  assert.throws(() => applyH3Overrides(broken, OVERRIDES), /LoadImage/);
});

test("合成では参照の品に入れ替え、2 枚を <Picture n> として繋ぐ", () => {
  const graph = applyH3Overrides(loadSkeleton(), {
    ...OVERRIDES,
    mode: "reference",
    firstFrameImage: null,
    referenceImages: ["ref1.png", "ref2.png"],
  });

  // 最初・最後のコマの品は残らぬ
  assert.equal(findByClass(graph, "MiniMaxH3ImageToVideo"), undefined);

  const node = findByClass(graph, "MiniMaxH3ReferenceToVideo");
  assert.ok(node, "参照の品に入れ替わっておらぬ");
  assert.equal(node.inputs.prompt, OVERRIDES.prompt);
  assert.equal(node.inputs.ref_image_size, "match");
  // clip や尺の繋がりは据え置き
  assert.deepEqual(node.inputs.length, ["105:107", 1]);

  const refs = node.inputs.ref_images as Record<string, [string, number]>;
  assert.deepEqual(Object.keys(refs), ["ref_image_0", "ref_image_1"]);
  assert.equal(graph[refs.ref_image_0[0]]?.inputs.image, "ref1.png");
  assert.equal(graph[refs.ref_image_1[0]]?.inputs.image, "ref2.png");

  // 空の画像路で 400 にならぬよう、1 コマ目の LoadImage は落とす
  assert.equal(
    Object.values(graph).filter((entry) => entry.class_type === "LoadImage")
      .length,
    2,
  );
});

test("合成で絵を省いても、参照の品で焚く(口を開けぬ)", () => {
  const graph = applyH3Overrides(loadSkeleton(), {
    ...OVERRIDES,
    mode: "reference",
    firstFrameImage: null,
    referenceImages: [],
  });

  const node = findByClass(graph, "MiniMaxH3ReferenceToVideo");
  assert.ok(node);
  assert.equal(node.inputs.ref_images, undefined);
  assert.equal(findByClass(graph, "LoadImage"), undefined);
});
