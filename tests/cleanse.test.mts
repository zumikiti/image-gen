import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  cleansePrompt,
  cleanseVideoPrompt,
  CLEANSE_SYSTEM_PROMPT,
  VIDEO_CLEANSE_SYSTEM_PROMPT,
} from "../src/lib/cleanse.ts";
import { H3_ANCHOR_LINE, H3_PROMPT_TEMPLATE } from "../src/lib/h3Prompt.ts";

interface CapturedRequest {
  body: Record<string, unknown>;
}

/** リクエストを捕まえて固定の ChatCompletion 応答を返す簡易サーバーを立てる */
function startMockServer() {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      captured.push({ body });
      const reply = {
        choices: [{ message: { content: "REDRAWN_PROMPT" } }],
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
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
) {
  const mock = startMockServer();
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
    const result = await cleanseVideoPrompt(
      "星を見上げて感動する少女",
      "H3 ルール: アンカー行を必ず置く",
      5,
    );

    assert.equal(result, "REDRAWN_PROMPT");
    const messages = mock.captured()[0].body.messages as Array<{
      role: string;
      content: string;
    }>;

    // 画像用と違い、コンテキストは user ではなく system 側に混ぜる
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, "system");
    assert.ok(messages[0].content.startsWith(VIDEO_CLEANSE_SYSTEM_PROMPT));
    assert.ok(messages[0].content.includes("H3 ルール: アンカー行を必ず置く"));

    assert.equal(messages[1].role, "user");
    assert.ok(messages[1].content.includes("5 秒"));
    assert.ok(messages[1].content.endsWith("星を見上げて感動する少女"));
  });
});

test("cleanseVideoPrompt は最初のコマの画像を vision の parts として添える", async () => {
  await withMockLlm(async (mock) => {
    const dataUrl = "data:image/jpeg;base64,AAAA";
    await cleanseVideoPrompt("窓辺の少女", undefined, 6, dataUrl);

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
    await cleanseVideoPrompt("静かな海", undefined, 3);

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
    assert.equal(messages[0].content, VIDEO_CLEANSE_SYSTEM_PROMPT);
    assert.equal(messages[1].content, "波打ち際を歩く猫");
  });
});

test("H3 のアンカー行は略号ではなく一文で、雛形とシステム指示が同じものを指す", () => {
  // モデルが「I2VA」と略号だけを書くと、1 コマ目の縛りが弱まる
  assert.ok(VIDEO_CLEANSE_SYSTEM_PROMPT.includes(H3_ANCHOR_LINE));
  assert.ok(H3_PROMPT_TEMPLATE.startsWith(H3_ANCHOR_LINE));
  assert.ok(!VIDEO_CLEANSE_SYSTEM_PROMPT.includes("アンカー行(I2VA)"));
});
