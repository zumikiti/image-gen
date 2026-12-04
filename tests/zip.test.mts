import { test } from "node:test";
import assert from "node:assert/strict";

import { crc32, createZip, type ZipEntry } from "../src/lib/zip.ts";

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const FLAG_UTF8 = 0x0800;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 中央ディレクトリを読み、名前と中身を取り出す小さな読み手 */
function readZip(zip: Uint8Array): { name: string; data: Uint8Array }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), END_SIGNATURE);

  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const entries: { name: string; data: Uint8Array }[] = [];

  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(cursor, true), CENTRAL_SIGNATURE);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const storedCrc = view.getUint32(cursor + 16, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const name = decoder.decode(
      zip.subarray(cursor + 46, cursor + 46 + nameLength),
    );

    assert.equal(flags & FLAG_UTF8, FLAG_UTF8);
    assert.equal(method, 0);

    // 中身はローカル見出し側に置いてあるゆえ、そこから切り出す
    assert.equal(view.getUint32(localOffset, true), LOCAL_SIGNATURE);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = zip.subarray(start, start + size);

    assert.equal(crc32(data), storedCrc);
    entries.push({ name, data });

    cursor += 46 + nameLength;
  }

  return entries;
}

test("crc32 は ZIP の規格どおりの値を返す", () => {
  assert.equal(crc32(new Uint8Array()), 0);
  assert.equal(crc32(encoder.encode("hello")), 0x3610a686);
  assert.equal(crc32(encoder.encode("The quick brown fox")), 0xb74574de);
});

test("包んだ中身は、与えた順のまま名と中身で取り出せる", () => {
  const entries: ZipEntry[] = [
    { name: "a.png", data: encoder.encode("first") },
    { name: "b.png", data: new Uint8Array([1, 2, 3, 4]) },
  ];

  const read = readZip(createZip(entries));

  assert.deepEqual(
    read.map((entry) => entry.name),
    ["a.png", "b.png"],
  );
  assert.equal(decoder.decode(read[0].data), "first");
  assert.deepEqual([...read[1].data], [1, 2, 3, 4]);
});

test("日本語の題でも UTF-8 のまま名に載る", () => {
  const read = readZip(
    createZip([{ name: "灯台の絵.png", data: encoder.encode("x") }]),
  );

  assert.deepEqual(
    read.map((entry) => entry.name),
    ["灯台の絵.png"],
  );
});

test("空の一覧でも、読める空のアーカイブを返す", () => {
  const zip = createZip([]);

  assert.equal(zip.length, 22);
  assert.deepEqual(readZip(zip), []);
});
