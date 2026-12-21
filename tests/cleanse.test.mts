import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  cleanseImagePrompts,
  cleansePrompt,
  cleanseTokenBudget,
  cleanseVideoPrompt,
  CLEANSE_SYSTEM_PROMPT,
  VIDEO_CLEANSE_SYSTEM_PROMPT,
  videoCleanseSystemPrompt,
} from "../src/lib/cleanse.ts";
import { H3_ANCHOR_LINE, H3_PROMPT_TEMPLATE } from "../src/lib/h3Prompt.ts";

interface CapturedRequest {
  body: Record<string, unknown>;
}

/** モックが返す本文と終了理由。呼び出しごとに変えられる */
interface MockReply {
  content: string;
  finish_reason?: string;
}

/**
 * リクエストを捕まえて固定の ChatCompletion 応答を返す簡易サーバーを立てる。
 * `respond` を渡せば、呼び出し回数に応じて本文と `finish_reason` を変えられる
 * (上限で切れた回と、伸ばして通った回を分けて再現するためじゃ)。
 */
function startMockServer(respond?: (index: number) => MockReply) {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      captured.push({ body });
      const reply = respond?.(captured.length - 1) ?? {
        content: "REDRAWN_PROMPT",
      };
      const payload = {
        choices: [
          {
            message: { content: reply.content },
            finish_reason: reply.finish_reason ?? null,
          },
        ],
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  return {
    server,
    captured: () => captured,
    async url(): Promise<string> {
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as AddressInfo;
      return `http://127.0.0.1:${port}/v1`;
    },
  };
}

test("cleansePrompt はシステム指示・コンテキスト・ユーザープロンプトを送り、応答本文を返す", async () => {
  const mock = startMockServer();
  const baseUrl = await mock.url();

  const prevBase = process.env.LOCAL_LLM_BASE_URL;
  const prevKey = process.env.LOCAL_LLM_API_KEY;
  process.env.LOCAL_LLM_API_KEY = "test-key";
  process.env.LOCAL_LLM_BASE_URL = baseUrl;

  try {
    const result = await cleansePrompt(
      "赤い船",
      "油絵調のファンタジー。暖色主体。",
    );

    assert.equal(result, "REDRAWN_PROMPT");
    const { body } = mock.captured()[0];
    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(messages.length, 3);
    assert.equal(messages[0].role, "system");
    assert.equal(messages[0].content, CLEANSE_SYSTEM_PROMPT);
    assert.equal(messages[1].role, "user");
    assert.ok(messages[1].content.includes("油絵調のファンタジー"));
    assert.equal(messages[2].role, "user");
    assert.equal(messages[2].content, "赤い船");
  } finally {
    if (prevBase === undefined) delete process.env.LOCAL_LLM_BASE_URL;
    else process.env.LOCAL_LLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LOCAL_LLM_API_KEY;
    else process.env.LOCAL_LLM_API_KEY = prevKey;
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

test("cleansePrompt はコンテキスト無しならプロンプトだけを送る", async () => {
  const mock = startMockServer();
  const baseUrl = await mock.url();

  const prevBase = process.env.LOCAL_LLM_BASE_URL;
  const prevKey = process.env.LOCAL_LLM_API_KEY;
  process.env.LOCAL_LLM_API_KEY = "test-key";
  process.env.LOCAL_LLM_BASE_URL = baseUrl;

  try {
    await cleansePrompt("青い空");

    const { body } = mock.captured()[0];
    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(messages.length, 2);
    assert.equal(messages[1].content, "青い空");
  } finally {
    if (prevBase === undefined) delete process.env.LOCAL_LLM_BASE_URL;
    else process.env.LOCAL_LLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LOCAL_LLM_API_KEY;
    else process.env.LOCAL_LLM_API_KEY = prevKey;
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

/** モックの LLM を立て、環境を差し替えてから fn を走らせる */
async function withMockLlm(
  fn: (mock: ReturnType<typeof startMockServer>) => Promise<void>,
  respond?: (index: number) => MockReply,
) {
  const mock = startMockServer(respond);
  const baseUrl = await mock.url();

  const prevBase = process.env.LOCAL_LLM_BASE_URL;
  const prevKey = process.env.LOCAL_LLM_API_KEY;
  process.env.LOCAL_LLM_API_KEY = "test-key";
  process.env.LOCAL_LLM_BASE_URL = baseUrl;

  try {
    await fn(mock);
  } finally {
    if (prevBase === undefined) delete process.env.LOCAL_LLM_BASE_URL;
    else process.env.LOCAL_LLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LOCAL_LLM_API_KEY;
    else process.env.LOCAL_LLM_API_KEY = prevKey;
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
}

test("cleanseVideoPrompt はコンテキストをルールブックとしてシステム側へ足し、尺を添える", async () => {
  await withMockLlm(async (mock) => {
    const result = await cleanseVideoPrompt("星を見上げて感動する少女", {
      context: "H3 ルール: アンカー行を必ず置く",
      seconds: 5,
    });

    assert.equal(result, "REDRAWN_PROMPT");
    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string;
    }>;

    // 画像用と違い、コンテキストは user ではなく system 側に混ぜる
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, "system");
    assert.ok(messages[0].content.startsWith(videoCleanseSystemPrompt(false)));
    assert.ok(messages[0].content.includes("H3 ルール: アンカー行を必ず置く"));

    assert.equal(messages[1].role, "user");
    assert.ok(messages[1].content.includes("5 秒"));
    assert.ok(messages[1].content.endsWith("星を見上げて感動する少女"));
  });
});

test("cleanseVideoPrompt は最初のコマの画像を vision の parts として添える", async () => {
  await withMockLlm(async (mock) => {
    const dataUrl = "data:image/jpeg;base64,AAAA";
    await cleanseVideoPrompt("窓辺の少女", { seconds: 6, images: [dataUrl] });

    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string | Array<Record<string, unknown>>;
    }>;
    assert.equal(messages.length, 2);

    // 画像を添えるときだけ content が parts に膨らむ
    const parts = messages[1].content;
    assert.ok(Array.isArray(parts), "parts になっていない");
    assert.equal(parts.length, 2);
    assert.equal(parts[0].type, "text");
    assert.ok(String(parts[0].text).includes("6 秒"));
    assert.ok(String(parts[0].text).endsWith("窓辺の少女"));
    assert.equal(parts[1].type, "image_url");
    assert.deepEqual(parts[1].image_url, { url: dataUrl });
  });
});

test("cleanseVideoPrompt は画像無しなら従来通り content を文字列で送る", async () => {
  await withMockLlm(async (mock) => {
    await cleanseVideoPrompt("静かな海", { seconds: 3 });

    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string;
    }>;
    assert.equal(typeof messages[1].content, "string");
    assert.ok(messages[1].content.includes("3 秒"));
  });
});

test("cleanseVideoPrompt はコンテキスト無しなら骨格の指示とプロンプトだけを送る", async () => {
  await withMockLlm(async (mock) => {
    await cleanseVideoPrompt("波打ち際を歩く猫");

    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string;
    }>;
    assert.equal(messages.length, 2);
    assert.equal(messages[0].content, videoCleanseSystemPrompt(false));
    assert.equal(messages[1].content, "波打ち際を歩く猫");
  });
});

test("整えの出力上限は頼んだ案の数だけ伸び、1 枚なら従来の 800 のままじゃ", async () => {
  // 固定 800 では 8 案の本文が途中で切れ、JSON が閉じぬまま読めなくなっておった
  assert.equal(cleanseTokenBudget(1), 800);
  assert.ok(cleanseTokenBudget(8) > 800);
  assert.ok(cleanseTokenBudget(8) < cleanseTokenBudget(12));

  const reply = '[{"title":"一","prompt":"a"},{"title":"二","prompt":"b"}]';
  await withMockLlm(
    async (mock) => {
      const items = await cleanseImagePrompts("狐娘", undefined, 8);
      assert.equal(items.length, 2);
      assert.equal(mock.captured()[0].body.max_tokens, cleanseTokenBudget(8));
    },
    () => ({ content: reply, finish_reason: "stop" }),
  );
});

test("整えが上限で切れたら、同じ文面ではなく上限を上げて訊き直す", async () => {
  const replies: MockReply[] = [
    // 1 つ目の案が閉じる前に切れた——拾える要素が無いゆえ訊き直しへ進む
    { content: '[{"title":"一","pro', finish_reason: "length" },
    {
      content: '[{"title":"一","prompt":"a"},{"title":"二","prompt":"b"}]',
      finish_reason: "stop",
    },
  ];
  await withMockLlm(
    async (mock) => {
      const items = await cleanseImagePrompts("狐娘", undefined, 8);
      assert.equal(items.length, 2);

      const calls = mock.captured();
      assert.equal(calls.length, 2);
      const first = calls[0].body.max_tokens as number;
      const second = calls[1].body.max_tokens as number;
      assert.equal(first, cleanseTokenBudget(8));
      assert.ok(second > first, "訊き直しで上限が上がっておらぬ");
      // 文面は同じでよい(変えるのは上限だけじゃ)
      assert.deepEqual(calls[1].body.messages, calls[0].body.messages);
    },
    (index) => replies[index],
  );
});

test("整えは上限で切れても、閉じた案だけは捨てずに返す", async () => {
  // 6 案目で切れた——1〜2 案目は閉じておるゆえ、捨てる理由が無い
  const reply =
    '[{"title":"一","prompt":"a"},{"title":"二","prompt":"b"},{"title":"三","prompt":"c';
  await withMockLlm(
    async (mock) => {
      const items = await cleanseImagePrompts("狐娘", undefined, 8);
      assert.deepEqual(items, [
        { title: "一", prompt: "a" },
        { title: "二", prompt: "b" },
      ]);
      // 拾えたゆえ訊き直しはせぬ
      assert.equal(mock.captured().length, 1);
    },
    () => ({ content: reply, finish_reason: "length" }),
  );
});

test("整えが上限で切れたままなら、JSON の崩れではなく上限切れと告げる", async () => {
  await withMockLlm(
    async () => {
      await assert.rejects(
        () => cleanseImagePrompts("狐娘", undefined, 8),
        /出力上限\(4096 トークン\)に達して途中で切れました/,
      );
    },
    () => ({ content: '[{"title":"一","pro', finish_reason: "length" }),
  );
});

test("H3 のアンカー行は略号ではなく一文で、雛形とシステム指示が同じものを指す", () => {
  // モデルが「I2VA」と略号だけを書くと、1 コマ目の縛りが弱まる
  assert.ok(VIDEO_CLEANSE_SYSTEM_PROMPT.includes(H3_ANCHOR_LINE));
  assert.ok(H3_PROMPT_TEMPLATE.startsWith(H3_ANCHOR_LINE));
  assert.ok(!VIDEO_CLEANSE_SYSTEM_PROMPT.includes("アンカー行(I2VA)"));
});

test("絵を添えぬ整えは T2VA——アンカー行を置かぬ骨格を指す", () => {
  // 添える絵が無いのに <Picture 1> のアンカー行を置かせれば、存在せぬ絵を参照する本文になる
  const t2va = videoCleanseSystemPrompt(false);
  assert.ok(!t2va.includes(H3_ANCHOR_LINE));
  assert.ok(t2va.includes("アンカー行を置かず"));
  assert.ok(t2va.includes("integrated_multimodal_description"));
});

test("参照(合成)の整えは R2VA——アンカー行を置かず <Picture n> を名指させる", () => {
  // 参照は 1 コマ目に縛られぬゆえ、I2VA のアンカー行を置けば嘘の本文になる
  const r2va = videoCleanseSystemPrompt(true, true);
  assert.ok(!r2va.includes(H3_ANCHOR_LINE));
  assert.ok(r2va.includes("<Picture 1>, <Picture 2>"));
  assert.ok(r2va.includes("integrated_multimodal_description"));
});

test("cleanseVideoPrompt は参照の絵を 2 枚とも vision の parts として添える", async () => {
  await withMockLlm(async (mock) => {
    const first = "data:image/jpeg;base64,AAAA";
    const second = "data:image/jpeg;base64,BBBB";
    await cleanseVideoPrompt("この 2 枚を 1 つの場面に", {
      images: [first, second],
      reference: true,
    });

    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string | Array<Record<string, unknown>>;
    }>;
    assert.ok(
      String(messages[0].content).includes(
        videoCleanseSystemPrompt(true, true),
      ),
    );

    const parts = messages[1].content;
    assert.ok(Array.isArray(parts), "parts になっていない");
    // 本文 + 絵 2 枚
    assert.equal(parts.length, 3);
    assert.ok(String(parts[0].text).includes("<Picture 1> と <Picture 2>"));
    assert.deepEqual(parts[1].image_url, { url: first });
    assert.deepEqual(parts[2].image_url, { url: second });
  });
});
