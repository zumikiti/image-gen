/**
 * 選択した画像を 1 つの ZIP にまとめて返すための、最小限の ZIP 書き出し。
 * 中身は既に圧縮済みの PNG ゆえ、包むだけでよい(無圧縮の STORE を使う)。
 * 新規依存を増やさぬため、必要な部分だけをここに閉じておる。
 */

export interface ZipEntry {
  /** アーカイブ内のファイル名。区切りや制御文字は呼び側で除く */
  name: string;
  data: Uint8Array;
}

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_OF_CENTRAL_SIZE = 22;

/** ZIP の日時は DOS 形式じゃ。1980-01-01 0:00 が最小値で、これを固定で書く */
const DOS_DATE = (1 << 5) | 1;
const DOS_TIME = 0;

/** ファイル名を UTF-8 で書いたことを読み手へ伝えるフラグ */
const FLAG_UTF8 = 0x0800;

/** 署名。読み手はまずこれで各ブロックを見分ける */
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 見出しを書き出す小さな筆じゃ。位置を進めながら little endian で置く */
class Writer {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u16(value: number): void {
    this.view.setUint16(this.offset, value, true);
    this.offset += 2;
  }

  u32(value: number): void {
    this.view.setUint32(this.offset, value >>> 0, true);
    this.offset += 4;
  }

  raw(data: Uint8Array): void {
    this.bytes.set(data, this.offset);
    this.offset += data.length;
  }

  get position(): number {
    return this.offset;
  }
}

/**
 * 与えた順のまま 1 つの ZIP に包む。
 * 空の一覧でも「読める空のアーカイブ」を返す(呼び側が 404 を選ぶかは別じゃ)。
 */
export function createZip(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const names = entries.map((entry) => encoder.encode(entry.name));

  const localSize = entries.reduce(
    (sum, entry, i) =>
      sum + LOCAL_HEADER_SIZE + names[i].length + entry.data.length,
    0,
  );
  const declaredCentralSize = names.reduce(
    (sum, name) => sum + CENTRAL_HEADER_SIZE + name.length,
    0,
  );

  const bytes = new Uint8Array(
    localSize + declaredCentralSize + END_OF_CENTRAL_SIZE,
  );
  const writer = new Writer(bytes);

  // 各ファイルの見出しと中身を先に置き、後ろの中央ディレクトリから参照する
  const localOffsets = entries.map((entry, i) => {
    const name = names[i];
    const checksum = crc32(entry.data);
    const offset = writer.position;

    writer.u32(LOCAL_SIGNATURE);
    writer.u16(20); // 解凍に要る版(2.0)
    writer.u16(FLAG_UTF8);
    writer.u16(0); // STORE
    writer.u16(DOS_TIME);
    writer.u16(DOS_DATE);
    writer.u32(checksum);
    writer.u32(entry.data.length);
    writer.u32(entry.data.length);
    writer.u16(name.length);
    writer.u16(0); // extra field は使わぬ
    writer.raw(name);
    writer.raw(entry.data);

    return offset;
  });

  const centralOffset = writer.position;
  entries.forEach((entry, i) => {
    const name = names[i];

    writer.u32(CENTRAL_SIGNATURE);
    writer.u16(20); // 書いた側の版
    writer.u16(20); // 読む側に要る版
    writer.u16(FLAG_UTF8);
    writer.u16(0); // STORE
    writer.u16(DOS_TIME);
    writer.u16(DOS_DATE);
    writer.u32(crc32(entry.data));
    writer.u32(entry.data.length);
    writer.u32(entry.data.length);
    writer.u16(name.length);
    writer.u16(0); // extra
    writer.u16(0); // comment
    writer.u16(0); // 開始ディスク番号
    writer.u16(0); // 内部属性
    writer.u32(0); // 外部属性(UNIX のパーミッションは付けぬ)
    writer.u32(localOffsets[i]);
    writer.raw(name);
  });

  const centralSize = writer.position - centralOffset;

  writer.u32(END_SIGNATURE);
  writer.u16(0); // このディスク番号
  writer.u16(0); // 中央ディレクトリの開始ディスク
  writer.u16(entries.length); // このディスクの件数
  writer.u16(entries.length); // 総件数
  writer.u32(centralSize);
  writer.u32(centralOffset);
  writer.u16(0); // アーカイブコメント無し

  return bytes;
}
