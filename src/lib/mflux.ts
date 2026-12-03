import * as http from "node:http";
import * as https from "node:https";
import type { GenerationInput } from "./types";

/**
 * MFlux バックエンドクライアント。
 * olmx を起動している PC 上で稼働する OpenAI 互換サーバー(LAN)を叩く。
 * MFLUX_BASE_URL に例: http://192.168.x.x:8080/v1 のように設定する。
 * MFLUX_MODEL でサーバー側のモデル名を上書き可能(未設定ならカタログ ID をそのまま使う)。
 */

function resolveEndpoint(kind: "generations" | "edits"): string {
  const baseUrl = process.env.MFLUX_BASE_URL;
  if (!baseUrl || baseUrl.trim() === "") {
    throw new Error(
      "MFlux バックエンドが設定されていません。.env に MFLUX_BASE_URL を設定してください(例: http://<olmx起動PCのLAN IP>:8080/v1)",
    );
  }
  return baseUrl.replace(/\/+$/, "") + `/images/${kind}`;
}

/** 大判は 8 分ほどかかるため、既定の 5 分では足りぬ。無限待ちは避けて 20 分で切る */
const GENERATION_TIMEOUT_MS = 20 * 60 * 1000;

interface RawResponse {
  status: number;
  statusText: string;
  text: string;
}

/**
 * Node 組み込みの fetch(undici) は、応答ヘッダを受け取るまでに既定 300 秒の
 * 上限(headersTimeout)を課す。ローカル生成は大判だと分単位にかかり、生成が
 * 成功しても 5 分で打ち切られてしまう。ゆえに node:http(s) で直接叩き、
 * 既定より長い上限(下の GENERATION_TIMEOUT_MS)を自分で持たせる。
 */
function postRaw(
  endpoint: string,
  body: Buffer,
  contentType: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint);
    const client = url.protocol === "https:" ? https : http;

    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: {
          "Content-Type": contentType,
          "Content-Length": body.length,
        },
        timeout: GENERATION_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );

    req.on("timeout", () => {
      req.destroy(
        new Error(
          `MFlux サーバーの応答が ${GENERATION_TIMEOUT_MS / 60000} 分以内に返りませんでした`,
        ),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** multipart/form-data の本文を組む(参考画像を送る `/images/edits` 用) */
function buildMultipart(
  fields: Record<string, string>,
  file: {
    field: string;
    filename: string;
    contentType: string;
    data: Uint8Array;
  },
): { body: Buffer; boundary: string } {
  const boundary = `----imagegen${crypto.randomUUID().replace(/-/g, "")}`;
  const chunks: Buffer[] = [];
  const push = (text: string) => chunks.push(Buffer.from(text, "utf8"));

  for (const [name, value] of Object.entries(fields)) {
    push(`--${boundary}\r\n`);
    push(`Content-Disposition: form-data; name="${name}"\r\n\r\n`);
    push(`${value}\r\n`);
  }

  push(`--${boundary}\r\n`);
  push(
    `Content-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\n`,
  );
  push(`Content-Type: ${file.contentType}\r\n\r\n`);
  chunks.push(Buffer.from(file.data));
  push(`\r\n--${boundary}--\r\n`);

  return { body: Buffer.concat(chunks), boundary };
}

/** OpenAI 互換のエラー封筒 `{ error: { message } }` から文言を取り出す */
function errorFromResponse(res: RawResponse): Error {
  let message = res.statusText || `HTTP ${res.status}`;
  try {
    const body = JSON.parse(res.text) as { error?: { message?: string } };
    if (body.error?.message) {
      message = body.error.message;
    }
  } catch {
    // JSON でなければ statusText をそのまま使う
  }
  return new Error(message);
}

async function toBuffer(
  data: Array<{ b64_json?: string; url?: string }>,
): Promise<Buffer> {
  const first = data[0];
  if (!first) {
    throw new Error("MFlux サーバーの応答に画像データが含まれていません");
  }

  if (first.b64_json) {
    return Buffer.from(first.b64_json, "base64");
  }

  if (first.url) {
    const res = await fetch(first.url);
    if (!res.ok) {
      throw new Error(
        `MFlux サーバーの画像ダウンロードに失敗しました: ${res.status}`,
      );
    }
    return Buffer.from(await res.arrayBuffer());
  }

  throw new Error("MFlux サーバーの応答に b64_json も url も含まれていません");
}

export async function generateWithMflux(
  input: GenerationInput,
): Promise<Buffer> {
  const model = process.env.MFLUX_MODEL?.trim() || input.model;
  const reference = input.reference ?? null;

  // 参考画像があれば img2img(`/images/edits`)、無ければ従来の text-to-image。
  // edits は quality を受け付けぬゆえ、送らぬ(向こうで黙って捨てられる)
  let response: RawResponse;
  if (reference) {
    const { body, boundary } = buildMultipart(
      {
        model,
        prompt: input.prompt,
        size: input.size,
        n: "1",
        response_format: "b64_json",
        image_strength: String(reference.strength),
      },
      {
        field: "image",
        filename: "reference.png",
        contentType: "image/png",
        data: reference.data,
      },
    );
    response = await postRaw(
      resolveEndpoint("edits"),
      body,
      `multipart/form-data; boundary=${boundary}`,
    );
  } else {
    response = await postRaw(
      resolveEndpoint("generations"),
      Buffer.from(
        JSON.stringify({
          model,
          prompt: input.prompt,
          size: input.size,
          quality: input.quality,
          n: 1,
        }),
      ),
      "application/json",
    );
  }

  if (response.status < 200 || response.status >= 300) {
    throw errorFromResponse(response);
  }

  let data: { data?: Array<{ b64_json?: string; url?: string }> };
  try {
    data = JSON.parse(response.text) as typeof data;
  } catch {
    throw new Error("MFlux サーバーの応答を JSON として解釈できませんでした");
  }

  if (!data.data || data.data.length === 0) {
    throw new Error("MFlux サーバーの応答に画像データが含まれていません");
  }

  return toBuffer(data.data);
}
