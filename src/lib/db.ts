import type {
  CleanseStatus,
  ContextTemplate,
  GeneratedImage,
  GeneratedVideo,
  VideoAspect,
  VideoMegapixels,
  VideoStatus,
  VideoSteps,
} from "./types";
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";

/**
 * SQLite(data/app.db)による生成結果の永続化層。
 */

/** グローバルにキャッシュされたDatabaseインスタンス */
let cachedDb: Database.Database | null = null;

/**
 * Database インスタンスを取得（キャッシュから）
 */
function getDatabase(): Database.Database {
  if (cachedDb) {
    return cachedDb;
  }

  const dataDir = path.join(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, "app.db");
  const db = new Database(dbPath);

  // テーブルを作成（既に存在する場合はスキップ）
  db.exec(`
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY,
      title TEXT,
      prompt TEXT NOT NULL,
      model TEXT NOT NULL,
      size TEXT NOT NULL,
      quality TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS context_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      title TEXT,
      prompt TEXT NOT NULL,
      first_frame_image_id TEXT,
      aspect TEXT NOT NULL,
      megapixels REAL NOT NULL DEFAULT 0.4,
      seconds REAL NOT NULL,
      frames INTEGER NOT NULL,
      steps INTEGER NOT NULL DEFAULT 8,
      seed INTEGER,
      status TEXT NOT NULL,
      comfy_prompt_id TEXT,
      error TEXT,
      cleanse_status TEXT,
      cleanse_context_id TEXT,
      cleanse_error TEXT,
      cleanse_started_at TEXT,
      created_at TEXT NOT NULL
    )
  `);

  addMissingColumns(db, "images", IMAGE_COLUMNS);
  addMissingColumns(db, "videos", VIDEO_COLUMNS);

  cachedDb = db;
  return db;
}

/** 後から images に足した列。新しい DB は CREATE TABLE が作り、既存の DB はここで補う */
const IMAGE_COLUMNS: ReadonlyArray<{ name: string; ddl: string }> = [
  { name: "title", ddl: "TEXT" },
];

/** 後から videos に足した列。既定の 8 は、その頃の skeleton が 8 step じゃったため */
const VIDEO_COLUMNS: ReadonlyArray<{ name: string; ddl: string }> = [
  { name: "steps", ddl: "INTEGER NOT NULL DEFAULT 8" },
  { name: "megapixels", ddl: "REAL NOT NULL DEFAULT 0.4" },
  { name: "cleanse_status", ddl: "TEXT" },
  { name: "cleanse_context_id", ddl: "TEXT" },
  { name: "cleanse_error", ddl: "TEXT" },
  { name: "cleanse_started_at", ddl: "TEXT" },
];

/**
 * テーブルに無い列だけを ALTER TABLE で足す(冪等)。
 * deliberate: 列の追加だけを補う。型変更や外部キーが必要になったら
 * PRAGMA user_version による番号付きマイグレーションへ昇格する
 */
function addMissingColumns(
  db: Database.Database,
  table: string,
  columns: ReadonlyArray<{ name: string; ddl: string }>,
): void {
  const existing = new Set(
    (
      db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    ).map((row) => row.name),
  );

  for (const column of columns) {
    if (!existing.has(column.name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column.name} ${column.ddl}`);
    }
  }
}

/** DB の行(スネークケース)をドメインの型へ写す */
function mapImageRow(row: {
  id: string;
  title: string | null;
  prompt: string;
  model: string;
  size: string;
  quality: string;
  created_at: string;
}): GeneratedImage {
  return {
    id: row.id,
    title: row.title ?? null,
    prompt: row.prompt,
    model: row.model,
    size: row.size as never,
    quality: row.quality as never,
    createdAt: row.created_at,
  };
}

export function insertImage(image: GeneratedImage): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "INSERT INTO images (id, title, prompt, model, size, quality, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  stmt.run(
    image.id,
    image.title,
    image.prompt,
    image.model,
    image.size,
    image.quality,
    image.createdAt,
  );
}

const IMAGE_SELECT =
  "SELECT id, title, prompt, model, size, quality, created_at FROM images";

export function listImages(): GeneratedImage[] {
  const db = getDatabase();
  const stmt = db.prepare(`${IMAGE_SELECT} ORDER BY created_at DESC`);
  return (stmt.all() as Parameters<typeof mapImageRow>[0][]).map(mapImageRow);
}

export function getImage(id: string): GeneratedImage | undefined {
  const db = getDatabase();
  const stmt = db.prepare(`${IMAGE_SELECT} WHERE id = ?`);
  const row = stmt.get(id) as Parameters<typeof mapImageRow>[0] | undefined;
  return row ? mapImageRow(row) : undefined;
}

/** タイトルを差し替える。空(null)は解除。対象が無ければ false */
export function updateImageTitle(id: string, title: string | null): boolean {
  const db = getDatabase();
  const stmt = db.prepare("UPDATE images SET title = ? WHERE id = ?");
  return stmt.run(title, id).changes > 0;
}

export function deleteImage(id: string): void {
  const db = getDatabase();
  const stmt = db.prepare("DELETE FROM images WHERE id = ?");
  stmt.run(id);
}

/**
 * 複数 id を 1 トランザクションで削除する。
 * 存在せぬ id は 0 行ヒットで無視される(呼び出し側は気にせず渡してよい)。
 */
export function deleteImages(ids: string[]): void {
  if (ids.length === 0) return;

  const db = getDatabase();
  const placeholders = ids.map(() => "?").join(", ");
  const stmt = db.prepare(`DELETE FROM images WHERE id IN (${placeholders})`);
  db.transaction(() => stmt.run(...ids))();
}

function mapContextRow(row: {
  id: string;
  name: string;
  content: string;
  created_at: string;
}): ContextTemplate {
  return {
    id: row.id,
    name: row.name,
    content: row.content,
    createdAt: row.created_at,
  };
}

export function listContextTemplates(): ContextTemplate[] {
  const db = getDatabase();
  const stmt = db.prepare(
    "SELECT id, name, content, created_at FROM context_templates ORDER BY created_at DESC",
  );
  const rows = stmt.all() as Array<{
    id: string;
    name: string;
    content: string;
    created_at: string;
  }>;
  return rows.map(mapContextRow);
}

export function getContextTemplate(id: string): ContextTemplate | undefined {
  const db = getDatabase();
  const stmt = db.prepare(
    "SELECT id, name, content, created_at FROM context_templates WHERE id = ?",
  );
  const row = stmt.get(id) as
    | {
        id: string;
        name: string;
        content: string;
        created_at: string;
      }
    | undefined;
  return row ? mapContextRow(row) : undefined;
}

export function insertContextTemplate(
  name: string,
  content: string,
): ContextTemplate {
  const db = getDatabase();
  const template: ContextTemplate = {
    id: crypto.randomUUID(),
    name,
    content,
    createdAt: new Date().toISOString(),
  };
  const stmt = db.prepare(
    "INSERT INTO context_templates (id, name, content, created_at) VALUES (?, ?, ?, ?)",
  );
  stmt.run(template.id, template.name, template.content, template.createdAt);
  return template;
}

export function updateContextTemplate(
  id: string,
  name: string,
  content: string,
): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE context_templates SET name = ?, content = ? WHERE id = ?",
  );
  stmt.run(name, content, id);
}

export function deleteContextTemplate(id: string): void {
  const db = getDatabase();
  const stmt = db.prepare("DELETE FROM context_templates WHERE id = ?");
  stmt.run(id);
}

/** 動画の行(スネークケース)をドメインの型へ写す */
function mapVideoRow(row: {
  id: string;
  title: string | null;
  prompt: string;
  first_frame_image_id: string | null;
  aspect: string;
  megapixels: number;
  seconds: number;
  frames: number;
  steps: number;
  seed: number | null;
  status: string;
  comfy_prompt_id: string | null;
  error: string | null;
  cleanse_status: string | null;
  cleanse_context_id: string | null;
  cleanse_error: string | null;
  cleanse_started_at: string | null;
  created_at: string;
}): GeneratedVideo {
  return {
    id: row.id,
    title: row.title ?? null,
    prompt: row.prompt,
    firstFrameImageId: row.first_frame_image_id ?? null,
    aspect: row.aspect as VideoAspect,
    megapixels: row.megapixels as VideoMegapixels,
    seconds: row.seconds,
    frames: row.frames,
    steps: row.steps as VideoSteps,
    seed: row.seed ?? null,
    status: row.status as VideoStatus,
    comfyPromptId: row.comfy_prompt_id ?? null,
    error: row.error ?? null,
    cleanseStatus: (row.cleanse_status as CleanseStatus | null) ?? null,
    cleanseContextId: row.cleanse_context_id ?? null,
    cleanseError: row.cleanse_error ?? null,
    cleanseStartedAt: row.cleanse_started_at ?? null,
    createdAt: row.created_at,
  };
}

const VIDEO_SELECT =
  "SELECT id, title, prompt, first_frame_image_id, aspect, megapixels, seconds, frames, steps, seed, status, comfy_prompt_id, error, cleanse_status, cleanse_context_id, cleanse_error, cleanse_started_at, created_at FROM videos";

export function insertVideo(video: GeneratedVideo): void {
  const db = getDatabase();
  const stmt = db.prepare(
    `INSERT INTO videos (id, title, prompt, first_frame_image_id, aspect, megapixels, seconds, frames, steps, seed, status, comfy_prompt_id, error, cleanse_status, cleanse_context_id, cleanse_error, cleanse_started_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  stmt.run(
    video.id,
    video.title,
    video.prompt,
    video.firstFrameImageId,
    video.aspect,
    video.megapixels,
    video.seconds,
    video.frames,
    video.steps,
    video.seed,
    video.status,
    video.comfyPromptId,
    video.error,
    video.cleanseStatus,
    video.cleanseContextId,
    video.cleanseError,
    video.cleanseStartedAt,
    video.createdAt,
  );
}

export function listVideos(): GeneratedVideo[] {
  const db = getDatabase();
  const stmt = db.prepare(`${VIDEO_SELECT} ORDER BY created_at DESC`);
  return (stmt.all() as Parameters<typeof mapVideoRow>[0][]).map(mapVideoRow);
}

export function getVideo(id: string): GeneratedVideo | undefined {
  const db = getDatabase();
  const stmt = db.prepare(`${VIDEO_SELECT} WHERE id = ?`);
  const row = stmt.get(id) as Parameters<typeof mapVideoRow>[0] | undefined;
  return row ? mapVideoRow(row) : undefined;
}

/** タイトルを差し替える。空(null)は解除。対象が無ければ false */
export function updateVideoTitle(id: string, title: string | null): boolean {
  const db = getDatabase();
  const stmt = db.prepare("UPDATE videos SET title = ? WHERE id = ?");
  return stmt.run(title, id).changes > 0;
}

/**
 * 状態を書き戻す。`comfyPromptId` を省けば今の値を保つゆえ、
 * 状態だけを進めたいときに渡し直さずに済む。
 */
/**
 * 仕込み(staged)の中身を差し替える。id と作成日時は据え置きゆえ、
 * 積んだ順が入れ替わらぬ。投入済みの行は書き換えぬ(status で弾く)。
 */
export function updateVideoDraft(
  id: string,
  draft: {
    prompt: string;
    firstFrameImageId: string;
    aspect: VideoAspect;
    megapixels: VideoMegapixels;
    seconds: number;
    frames: number;
    steps: VideoSteps;
    seed: number | null;
  },
): boolean {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET prompt = ?, first_frame_image_id = ?, aspect = ?, megapixels = ?, seconds = ?, frames = ?, steps = ?, seed = ?, error = NULL WHERE id = ? AND status = 'staged' AND (cleanse_status IS NULL OR cleanse_status IN ('done', 'failed'))",
  );
  return (
    stmt.run(
      draft.prompt,
      draft.firstFrameImageId,
      draft.aspect,
      draft.megapixels,
      draft.seconds,
      draft.frames,
      draft.steps,
      draft.seed,
      id,
    ).changes > 0
  );
}

/** 整えを頼む(積む・積み直すとき)。コンテキストは後から回すゆえ行に控える */
export function requestVideoCleanse(
  id: string,
  contextId: string | null,
): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET cleanse_status = 'pending', cleanse_context_id = ?, cleanse_error = NULL, cleanse_started_at = NULL WHERE id = ?",
  );
  stmt.run(contextId, id);
}

/** 整えを頼まぬ状態へ戻す(整えずに積み直したとき) */
export function clearVideoCleanse(id: string): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET cleanse_status = NULL, cleanse_context_id = NULL, cleanse_error = NULL, cleanse_started_at = NULL WHERE id = ?",
  );
  stmt.run(id);
}

/**
 * 整えを掴む。`pending` のときだけ `running` へ進めるゆえ、
 * 同じ行を 2 つの見回りが同時に掴むことはない(false が「取られておる」)。
 */
export function startVideoCleanse(id: string, startedAt: string): boolean {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET cleanse_status = 'running', cleanse_started_at = ?, cleanse_error = NULL WHERE id = ? AND cleanse_status = 'pending'",
  );
  return stmt.run(startedAt, id).changes > 0;
}

/** 整えが済んだ。素の本文は整え後へ差し替える */
export function finishVideoCleanse(id: string, prompt: string): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET cleanse_status = 'done', prompt = ?, cleanse_error = NULL WHERE id = ?",
  );
  stmt.run(prompt, id);
}

/** 整えが転んだ。理由を残し、本文は素のままにして置く */
export function failVideoCleanse(id: string, error: string): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET cleanse_status = 'failed', cleanse_error = ? WHERE id = ?",
  );
  stmt.run(error, id);
}

export function updateVideoState(
  id: string,
  state: {
    status: VideoStatus;
    comfyPromptId?: string;
    error?: string | null;
  },
): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET status = ?, comfy_prompt_id = COALESCE(?, comfy_prompt_id), error = ? WHERE id = ?",
  );
  stmt.run(state.status, state.comfyPromptId ?? null, state.error ?? null, id);
}

/**
 * 仕込みを ComfyUI に積んだ結果を書き戻す。振った seed を確定させ、
 * 作成日時を投入の時刻へ引き直す——見回りの猶予は作成日時を物差しにしておるゆえ、
 * 古いままにすれば、queue に現れる前の一瞬で「迷子」と見なされてしまうのじゃ。
 */
export function updateVideoSubmitted(
  id: string,
  comfyPromptId: string,
  seed: number,
): void {
  const db = getDatabase();
  const stmt = db.prepare(
    "UPDATE videos SET status = 'queued', comfy_prompt_id = ?, seed = ?, error = NULL, created_at = ? WHERE id = ?",
  );
  stmt.run(comfyPromptId, seed, new Date().toISOString(), id);
}

export function deleteVideo(id: string): void {
  const db = getDatabase();
  db.prepare("DELETE FROM videos WHERE id = ?").run(id);
}

/** 複数 id を 1 トランザクションで削除する。存在せぬ id は無視される */
export function deleteVideos(ids: string[]): void {
  if (ids.length === 0) return;

  const db = getDatabase();
  const placeholders = ids.map(() => "?").join(", ");
  const stmt = db.prepare(`DELETE FROM videos WHERE id IN (${placeholders})`);
  db.transaction(() => stmt.run(...ids))();
}
