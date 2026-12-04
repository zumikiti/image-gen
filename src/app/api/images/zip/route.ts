import { getImage } from "@/lib/db";
import { readImageFile } from "@/lib/storage";
import { createZip, type ZipEntry } from "@/lib/zip";

/** パストラバーサル対策。id に使える文字を絞る(画像の配信と同じ規則じゃ) */
const ID_PATTERN = /^[A-Za-z0-9-]+$/;

/**
 * 一度に束ねる上限。総バイト数ではなく件数で抑える
 * (実際の重さは 1 枚ごとの絵に依り、ここでは測れぬ)。
 * deliberate: 数百枚を選ぶ遊びが常態になったら、上限を見直すか分割配信にする
 */
const MAX_IDS = 300;

/** ファイル名に使えぬ文字 */
const UNSUITABLE = /[/\\:*?"<>|\u0000-\u001f]/g;

function jsonError(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}

/** カンマ区切りの id を読む。壊れた 1 件でも混ざれば全体を撥ねる */
function parseIds(raw: string | null): string[] | undefined {
  if (raw === null) return undefined;

  const ids = [...new Set(raw.split(",").map((id) => id.trim()))].filter(
    (id) => id !== "",
  );
  if (ids.length === 0 || ids.length > MAX_IDS) return undefined;
  if (!ids.every((id) => ID_PATTERN.test(id))) return undefined;

  return ids;
}

/** Title を名にする。名が無ければ id を使い、必ず .png で終わる */
function fileNameFor(title: string | null, id: string): string {
  const base = (title ?? "").replace(UNSUITABLE, "_").trim();
  return `${base === "" ? id : base}.png`;
}

/** 同名があれば「(2)」を挟む。ZIP は同名を許すが、取り出した側で潰し合う */
function uniqueName(name: string, used: Map<string, number>): string {
  const count = used.get(name) ?? 0;
  used.set(name, count + 1);
  if (count === 0) return name;

  const stem = name.endsWith(".png") ? name.slice(0, -".png".length) : name;
  return `${stem} (${count + 1}).png`;
}

/**
 * 選択した画像を 1 つの ZIP にまとめて返す。
 * `?ids=<id>,<id>` で対象を指定し、無い id は黙って飛ばす
 * (別の画面で消された絵が混ざっていても、残りだけは持ち帰れるように)。
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const ids = parseIds(url.searchParams.get("ids"));
  if (!ids) {
    return jsonError(400, `ids は 1〜${MAX_IDS} 件の id をカンマ区切りで`);
  }

  const used = new Map<string, number>();
  const entries: ZipEntry[] = [];

  for (const id of ids) {
    const png = readImageFile(id);
    if (!png) continue;

    entries.push({
      name: uniqueName(fileNameFor(getImage(id)?.title ?? null, id), used),
      data: png,
    });
  }

  if (entries.length === 0) {
    return jsonError(404, "指定された画像が見つかりません");
  }

  const zip = createZip(entries);
  const stamp = new Date()
    .toISOString()
    .slice(0, 16)
    .replace(/[-:]/g, "")
    .replace("T", "-");

  return new Response(zip, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="images-${stamp}.zip"`,
      "Content-Length": String(zip.length),
      "Cache-Control": "no-store",
    },
  });
}
