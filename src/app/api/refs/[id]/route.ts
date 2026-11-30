import { readRefFile } from "@/lib/storage";

/** パストラバーサル対策。id に使える文字を絞る(画像の配信と同じ規則じゃ) */
const ID_PATTERN = /^[A-Za-z0-9-]+$/;

/**
 * 参考画像(添付)を配信する。Gallery の絵と違い、生成結果ではないゆえ
 * `/api/images` とは別の器にしてある——id は内容に対して不変じゃ。
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;

  if (!ID_PATTERN.test(id)) {
    return Response.json({ error: "Invalid ID" }, { status: 400 });
  }

  const buffer = readRefFile(id);
  if (!buffer) {
    return Response.json({ error: "Reference not found" }, { status: 404 });
  }

  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
