import { hash, randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
  type Stats,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { withImmediateTransaction, type SqliteDatabase } from './database.js';

export type WorkspaceDocKind = 'knowledge' | 'standard' | 'candidate' | 'case' | 'other';

export type WorkspaceFrontmatterValue = string | number | boolean | string[];
export type WorkspaceDocFrontmatter = Record<string, WorkspaceFrontmatterValue>;

export type WorkspaceDocMeta = {
  path: string;
  kind: WorkspaceDocKind;
  title: string;
  summary: string;
  tags: string[];
  frontmatter: WorkspaceDocFrontmatter;
  sha256: string;
  mtimeMs: number;
  sizeBytes: number;
  updatedAt: string;
};

export type WorkspaceDoc = WorkspaceDocMeta & {
  content: string;
  body: string;
};

export type WorkspaceSearchHit = {
  path: string;
  kind: WorkspaceDocKind;
  title: string;
  summary: string;
  tags: string[];
  snippet: string;
  score: number;
};

export type ThreeWayDiffHunkKind = 'unchanged' | 'incoming_only' | 'local_only' | 'conflict';

export type ThreeWayDiffHunk = {
  kind: ThreeWayDiffHunkKind;
  base: string[];
  current: string[];
  incoming: string[];
};

export type ThreeWayDiffResult = {
  hasConflicts: boolean;
  merged: string | null;
  hunks: ThreeWayDiffHunk[];
  stats: {
    unchanged: number;
    incomingOnly: number;
    localOnly: number;
    conflicts: number;
  };
};

export class WorkspaceDocConflictError extends Error {
  readonly code = 'WORKSPACE_DOC_CONFLICT' as const;
  readonly path: string;
  readonly expectedSha256: string | null;
  readonly currentSha256: string | null;

  constructor(path: string, expectedSha256: string | null, currentSha256: string | null) {
    super(`Workspace document conflict for '${path}': expected sha256=${expectedSha256 ?? 'missing'}, actual=${currentSha256 ?? 'missing'}`);
    this.name = 'WorkspaceDocConflictError';
    this.path = path;
    this.expectedSha256 = expectedSha256;
    this.currentSha256 = currentSha256;
  }
}

export class WorkspaceDocPathError extends Error {
  readonly code = 'WORKSPACE_DOC_INVALID_PATH' as const;
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceDocPathError';
  }
}

export class WorkspaceDocNotFoundError extends Error {
  readonly code = 'WORKSPACE_DOC_NOT_FOUND' as const;
  readonly path: string;
  constructor(path: string) {
    super(`Workspace document not found: ${path}`);
    this.name = 'WorkspaceDocNotFoundError';
    this.path = path;
  }
}

export class WorkspaceDirectoryUnavailableError extends Error {
  readonly code = 'WORKSPACE_DIRECTORY_UNAVAILABLE' as const;

  constructor() {
    super('Markdown workspace directory is unavailable');
    this.name = 'WorkspaceDirectoryUnavailableError';
  }
}

class WorkspaceDirectoryChangedError extends Error {
  readonly code = 'WORKSPACE_DIRECTORY_CHANGED' as const;

  constructor() {
    super('Markdown workspace directory changed');
    this.name = 'WorkspaceDirectoryChangedError';
  }
}

export const WORKSPACE_STANDARD_DIRS = [
  'knowledge',
  'standards',
  'standards/candidates',
  'cases',
] as const;

export type MarkdownWorkspaceStoreOptions = {
  db: SqliteDatabase;
  workspaceDir: string;
  /** Pin an externally managed root, including when it is absent. */
  workspaceRealDir?: string;
  now?: () => Date;
};

export type WorkspaceSyncSummary = {
  synced: number;
  removed: number;
  total: number;
};

type WorkspaceWatchOptions = {
  debounceMs?: number;
  onSync?: (summary: WorkspaceSyncSummary) => void;
  onError?: (error: unknown) => void;
};

export type MarkdownWorkspaceStore = {
  readonly workspaceDir: string;
  /** Opaque identity of the active directory. Throws while the directory is unavailable. */
  readonly workspaceIdentity: string;
  readonly workspaceRevision: number;
  readonly available: boolean;
  switchDirectory(directory: string, options?: { realDirectory?: string; persist?: () => void }): void;
  ensureStructure(): void;
  syncAll(): WorkspaceSyncSummary;
  syncPath(relPath: string): WorkspaceDoc | null;
  countDocs(): number;
  listDocs(options?: { kind?: WorkspaceDocKind; prefix?: string }): WorkspaceDocMeta[];
  readDoc(relPath: string, expectedIdentity?: string): WorkspaceDoc;
  writeDoc(input: { path: string; content: string; expectedSha256?: string | null; expectedIdentity?: string }): WorkspaceDoc;
  deleteDoc(input: { path: string; expectedSha256?: string | null; expectedIdentity?: string }): { deleted: boolean; path: string };
  searchDocs(options: { query: string; kind?: WorkspaceDocKind; limit?: number }): WorkspaceSearchHit[];
  startWatcher(options?: WorkspaceWatchOptions): { close(): void };
};

export function normalizeWorkspaceRelPath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new WorkspaceDocPathError('Workspace document path must be a string');
  }
  const input = rawPath.trim();
  if (!input || input.includes('\0') || input.includes('\\')) {
    throw new WorkspaceDocPathError('Workspace document path contains invalid characters');
  }
  if (input.startsWith('/') || /^[A-Za-z]:/.test(input)) {
    throw new WorkspaceDocPathError('Workspace document path must be relative');
  }
  const parts = input.split('/').filter((segment) => segment.length > 0);
  if (parts.length === 0) {
    throw new WorkspaceDocPathError('Workspace document path must not be empty');
  }
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new WorkspaceDocPathError('Workspace document path cannot contain traversal segments');
    }
  }
  const normalized = parts.join('/');
  if (!normalized.endsWith('.md')) {
    throw new WorkspaceDocPathError('Workspace documents must end with .md');
  }
  return normalized;
}

function isInsideWorkspaceRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function assertInsideWorkspaceRoot(root: string, path: string): void {
  if (!isInsideWorkspaceRoot(root, path)) {
    throw new WorkspaceDocPathError('Workspace path escapes root directory');
  }
}

function requireWorkspaceDirectory(root: string, directory: string): string {
  try {
    const stat = lstatSync(root, { bigint: true });
    if (stat.isDirectory() && realpathSync.native(root) === root
      && (directory === root || realpathSync.native(directory) === root)) {
      accessSync(root, constants.R_OK | constants.W_OK | constants.X_OK);
      return sha256Text(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`);
    }
  } catch { /* missing or inaccessible */ }
  throw new WorkspaceDirectoryUnavailableError();
}

function resolveWorkspaceLink(path: string): string | undefined {
  try { return realpathSync.native(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return undefined;
    throw error;
  }
}

function ensureWorkspaceSubdirectory(root: string, path: string): void {
  const parent = realpathSync.native(dirname(path));
  assertInsideWorkspaceRoot(root, parent);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    // A filesystem outage must never cause mkdir to recreate the workspace root.
    mkdirSync(path, { mode: 0o700 });
    return;
  }
  if (stat.isDirectory()) return;
  const target = stat.isSymbolicLink() ? resolveWorkspaceLink(path) : undefined;
  if (target) {
    assertInsideWorkspaceRoot(root, target);
    if (lstatSync(target).isDirectory()) return;
  }
  throw new WorkspaceDocPathError('Workspace subdirectory is invalid');
}

function resolveSafeWorkspaceFilePath(root: string, relPath: string) {
  const normalized = normalizeWorkspaceRelPath(relPath);
  const segments = normalized.split('/');
  let current = root;
  for (let i = 0; i < segments.length; i += 1) {
    current = join(current, segments[i]!);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (i < segments.length - 1 && stat.isDirectory()) continue;
    const realPath = resolveWorkspaceLink(current);
    if (!realPath) throw new WorkspaceDocPathError('Workspace path no longer resolves');
    assertInsideWorkspaceRoot(root, realPath);
    if (i < segments.length - 1) {
      throw new WorkspaceDocPathError(`Parent segment is not a directory: ${segments[i]!}`);
    }
    return { normalized, absolutePath: current, realPath, stat };
  }
  return { normalized, absolutePath: join(root, normalized), realPath: undefined, stat: undefined };
}

function readRegularWorkspaceFile(path: string): string {
  if (!lstatSync(path).isFile()) throw new WorkspaceDocPathError('Workspace document is not a regular file');
  return readFileSync(path, 'utf8');
}

const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

function readScannedFile(root: string, relPath: string): { content: string; stat: Stats } {
  const checked = process.platform === 'darwin' ? undefined : resolveSafeWorkspaceFilePath(root, relPath);
  if (checked && !checked.stat?.isFile()) throw new WorkspaceDocPathError('Workspace file changed during scan');
  const path = checked?.absolutePath ?? join(root, normalizeWorkspaceRelPath(relPath));
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (checked ? constants.O_NOFOLLOW : DARWIN_O_NOFOLLOW_ANY);
  let fd: number;
  try { fd = openSync(path, flags); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'ENOENT' || code === 'ENOTDIR' || code === 'EMLINK') {
      throw new WorkspaceDocPathError('Workspace file changed during scan');
    }
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    const before = checked?.stat;
    if (!stat.isFile() || (before && (stat.dev !== before.dev || stat.ino !== before.ino))) {
      throw new WorkspaceDocPathError('Workspace file changed during scan');
    }
    return { content: readFileSync(fd, 'utf8'), stat };
  } finally {
    closeSync(fd);
  }
}

function stripOptionalBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

function parseYamlScalar(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return inner.replace(/''/g, "'");
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

function parseInlineYamlArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let token = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') {
        quote = null;
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      const cleaned = token.trim();
      if (cleaned) items.push(cleaned);
      token = '';
      continue;
    }
    token += ch;
  }
  const last = token.trim();
  if (last) items.push(last);
  return items;
}

export function parseMarkdownDocument(
  rawContent: string,
  fallbackPath?: string,
): {
  frontmatter: WorkspaceDocFrontmatter;
  body: string;
  kind: WorkspaceDocKind;
  title: string;
  summary: string;
  tags: string[];
} {
  const content = stripOptionalBom(rawContent).replace(/\r\n/g, '\n');
  const frontmatter: WorkspaceDocFrontmatter = {};
  let body = content;

  if (content.startsWith('---\n')) {
    const closeIdx = content.indexOf('\n---', 3);
    if (closeIdx >= 0) {
      const afterClose = closeIdx + 4;
      const tail = content.slice(afterClose);
      if (tail === '' || tail.startsWith('\n')) {
        const yamlBlock = content.slice(4, closeIdx);
        body = tail.startsWith('\n') ? tail.slice(1) : tail;
        const lines = yamlBlock.split('\n');
        let idx = 0;
        while (idx < lines.length) {
          const line = lines[idx]!;
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) {
            idx += 1;
            continue;
          }
          const colonIdx = line.indexOf(':');
          if (colonIdx <= 0) {
            idx += 1;
            continue;
          }
          const key = line.slice(0, colonIdx).trim();
          const rest = line.slice(colonIdx + 1).trim();
          if (!key) {
            idx += 1;
            continue;
          }
          if (rest === '|' || rest === '>') {
            const blockLines: string[] = [];
            idx += 1;
            while (idx < lines.length && (/^\s+/.test(lines[idx]!) || lines[idx]!.trim() === '')) {
              blockLines.push(lines[idx]!.replace(/^\s{1,2}/, ''));
              idx += 1;
            }
            frontmatter[key] = (rest === '>' ? blockLines.join(' ') : blockLines.join('\n')).trim();
            continue;
          }
          if (rest === '') {
            const listItems: string[] = [];
            let scan = idx + 1;
            while (scan < lines.length) {
              const nextLine = lines[scan]!;
              const itemMatch = /^\s*-\s+(.*)$/.exec(nextLine);
              if (!itemMatch) break;
              listItems.push(String(parseYamlScalar(itemMatch[1]!)));
              scan += 1;
            }
            if (listItems.length > 0) {
              frontmatter[key] = listItems;
              idx = scan;
              continue;
            }
            frontmatter[key] = '';
            idx += 1;
            continue;
          }
          if (rest.startsWith('[') && rest.endsWith(']')) {
            frontmatter[key] = parseInlineYamlArray(rest);
          } else {
            frontmatter[key] = parseYamlScalar(rest);
          }
          idx += 1;
        }
      }
    }
  }

  const kind = inferDocKind(fallbackPath ?? '', typeof frontmatter.kind === 'string' ? frontmatter.kind : undefined);
  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const fmTitle = typeof frontmatter.title === 'string' && frontmatter.title.trim()
    ? frontmatter.title.trim()
    : typeof frontmatter.name === 'string' && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : '';
  const fallbackTitle = fallbackPath ? basename(fallbackPath, '.md') : 'Untitled';
  const title = fmTitle || (headingMatch?.[1]?.trim() ?? '') || fallbackTitle;

  const fmSummary = typeof frontmatter.summary === 'string' && frontmatter.summary.trim()
    ? frontmatter.summary.trim()
    : typeof frontmatter.description === 'string' && frontmatter.description.trim()
      ? frontmatter.description.trim()
      : '';
  const summary = fmSummary || extractFirstParagraphSummary(body);

  const tags: string[] = Array.isArray(frontmatter.tags)
    ? frontmatter.tags.map((t) => String(t).trim()).filter(Boolean)
    : typeof frontmatter.tags === 'string'
      ? frontmatter.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];

  return { frontmatter, body, kind, title, summary, tags };
}

function formatYamlScalar(value: string | number | boolean): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === '' || /[:#[\]{}&*!|>'",@`]/.test(value) || /^\s|\s$|\n/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

export function serializeMarkdownDocument(
  frontmatter: WorkspaceDocFrontmatter,
  body: string,
): string {
  const entries = Object.entries(frontmatter).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return body;
  const yamlLines = ['---'];
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        yamlLines.push(`${key}: []`);
      } else {
        yamlLines.push(`${key}: [${value.map((item) => formatYamlScalar(item)).join(', ')}]`);
      }
    } else {
      yamlLines.push(`${key}: ${formatYamlScalar(value)}`);
    }
  }
  yamlLines.push('---');
  const trimmedBody = body.replace(/^\n+/, '');
  return trimmedBody ? `${yamlLines.join('\n')}\n\n${trimmedBody}` : `${yamlLines.join('\n')}\n`;
}

function extractFirstParagraphSummary(body: string): string {
  const lines = body.split('\n');
  const collected: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (collected.length > 0) break;
      continue;
    }
    if (line.startsWith('#') || line.startsWith('```') || line.startsWith('---')) {
      continue;
    }
    collected.push(line);
    if (collected.join(' ').length >= 160) break;
  }
  const merged = collected.join(' ').trim();
  return merged.length > 180 ? `${merged.slice(0, 177)}...` : merged;
}

export function inferDocKind(relPath: string, fmKind?: string): WorkspaceDocKind {
  if (fmKind) {
    const normalized = fmKind.trim().toLowerCase();
    if (normalized === 'knowledge') return 'knowledge';
    if (normalized === 'standard' || normalized === 'standards') return 'standard';
    if (normalized === 'candidate' || normalized === 'candidates') return 'candidate';
    if (normalized === 'case' || normalized === 'cases') return 'case';
    if (normalized === 'other') return 'other';
  }
  if (relPath.startsWith('standards/candidates/')) return 'candidate';
  if (relPath.startsWith('standards/')) return 'standard';
  if (relPath.startsWith('knowledge/')) return 'knowledge';
  if (relPath.startsWith('cases/')) return 'case';
  return 'other';
}

function sha256Text(text: string): string {
  return hash('sha256', text);
}

function collectMarkdownFiles(root: string): Set<string> {
  const visited = new Set<string>();
  const results = new Set<string>();

  function walk(currentDir: string): void {
    const realDir = realpathSync.native(currentDir);
    if (visited.has(realDir) || !isInsideWorkspaceRoot(root, realDir)) return;
    visited.add(realDir);
    const relDir = relative(root, realDir).split(sep).join('/');
    const prefix = relDir ? `${relDir}/` : '';
    const entries = readdirSync(realDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) {
        const resolved = resolveWorkspaceLink(join(realDir, entry.name));
        if (!resolved || !isInsideWorkspaceRoot(root, resolved)) continue;
        const stat = lstatSync(resolved, { throwIfNoEntry: false });
        if (stat?.isDirectory()) walk(resolved);
        else if (stat?.isFile() && entry.name.endsWith('.md') && resolved.endsWith('.md')) {
          results.add(relative(root, resolved).split(sep).join('/'));
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(join(realDir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.add(`${prefix}${entry.name}`);
      }
    }
  }

  walk(root);
  return results;
}

function collectDirectories(root: string): string[] {
  const dirs = [root];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        const sub = join(dir, entry.name);
        dirs.push(sub);
        walk(sub);
      }
    }
  }
  walk(root);
  return dirs;
}

type WorkspaceDocRow = {
  path: string;
  kind: string;
  title: string;
  summary: string;
  tags_json: string;
  frontmatter_json: string;
  sha256: string;
  mtime_ms: number;
  size_bytes: number;
  updated_at: string;
};

function rowToDocMeta(row: WorkspaceDocRow): WorkspaceDocMeta {
  let tags: string[] = [];
  let frontmatter: WorkspaceDocFrontmatter = {};
  try {
    const parsedTags = JSON.parse(row.tags_json) as unknown;
    if (Array.isArray(parsedTags)) tags = parsedTags.map(String);
  } catch { /* fallback empty */ }
  try {
    const parsedFm = JSON.parse(row.frontmatter_json) as unknown;
    if (parsedFm && typeof parsedFm === 'object' && !Array.isArray(parsedFm)) {
      frontmatter = parsedFm as WorkspaceDocFrontmatter;
    }
  } catch { /* fallback empty */ }
  return {
    path: row.path,
    kind: inferDocKind(row.path, row.kind),
    title: row.title,
    summary: row.summary,
    tags,
    frontmatter,
    sha256: row.sha256,
    mtimeMs: row.mtime_ms,
    sizeBytes: row.size_bytes,
    updatedAt: row.updated_at,
  };
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}

function buildSnippetAround(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = clean.toLowerCase().indexOf(query.trim().toLowerCase());
  if (idx < 0) return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
  const start = Math.max(0, idx - 40);
  const end = Math.min(clean.length, idx + query.length + 60);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < clean.length ? '...' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

function toFtsTrigramQuery(rawQuery: string): string | null {
  const terms = rawQuery
    .trim()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 3);
  if (terms.length === 0) return null;
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ');
}

export function createMarkdownWorkspaceStore(options: MarkdownWorkspaceStoreOptions): MarkdownWorkspaceStore {
  const { db } = options;
  let workspaceDir = resolve(options.workspaceDir);
  if (options.workspaceRealDir === undefined) mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  let root = options.workspaceRealDir ?? realpathSync.native(workspaceDir);
  let workspaceRevision = 0;
  let observedIdentity: string | undefined;
  let indexedIdentity: string | undefined;
  const restartWatchers = new Set<() => void>();
  const now = options.now ?? (() => new Date());

  function observeIdentity(identity: string, selectionChanged = false): void {
    if (selectionChanged || (observedIdentity !== undefined && observedIdentity !== identity)) workspaceRevision += 1;
    observedIdentity = identity;
  }

  function currentIdentity(expectedIdentity?: string): string {
    let identity: string;
    try { identity = requireWorkspaceDirectory(root, workspaceDir); }
    catch (error) {
      indexedIdentity = undefined;
      throw error;
    }
    observeIdentity(identity);
    if (expectedIdentity !== undefined && expectedIdentity !== identity) throw new WorkspaceDirectoryChangedError();
    return identity;
  }

  function ensureStructureAt(directory: string): void {
    for (const sub of WORKSPACE_STANDARD_DIRS) ensureWorkspaceSubdirectory(directory, join(directory, sub));
  }

  function ensureStructure(): void {
    currentIdentity();
    ensureStructureAt(root);
  }

  function buildDoc(relPath: string, content: string, stat: Stats, sha256 = sha256Text(content)): WorkspaceDoc {
    const parsed = parseMarkdownDocument(content, relPath);
    const mtimeMs = Math.trunc(stat.mtimeMs);
    const updatedAt = typeof parsed.frontmatter.updated_at === 'string' && parsed.frontmatter.updated_at.trim()
      ? parsed.frontmatter.updated_at.trim()
      : new Date(stat.mtimeMs).toISOString();
    return {
      path: relPath,
      kind: parsed.kind,
      title: parsed.title,
      summary: parsed.summary,
      tags: parsed.tags,
      frontmatter: parsed.frontmatter,
      sha256,
      mtimeMs,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      updatedAt,
      content,
      body: parsed.body,
    };
  }

  function buildDocFromDisk(relPath: string, absolutePath: string, content = readFileSync(absolutePath, 'utf8')): WorkspaceDoc {
    return buildDoc(relPath, content, lstatSync(absolutePath));
  }

  const saveMeta = db.prepare(`INSERT INTO workspace_docs
      (path, kind, title, summary, tags_json, frontmatter_json, sha256, mtime_ms, size_bytes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        kind = excluded.kind,
        title = excluded.title,
        summary = excluded.summary,
        tags_json = excluded.tags_json,
        frontmatter_json = excluded.frontmatter_json,
        sha256 = excluded.sha256,
        mtime_ms = excluded.mtime_ms,
        size_bytes = excluded.size_bytes,
        updated_at = excluded.updated_at`);
  const deleteMeta = db.prepare('DELETE FROM workspace_docs WHERE path = ?');
  const deleteText = db.prepare('DELETE FROM docs_fts WHERE path IN (SELECT value FROM json_each(?))');
  const insertText = db.prepare('INSERT INTO docs_fts (path, kind, title, summary, body, tags) VALUES (?, ?, ?, ?, ?, ?)');
  const countMeta = db.prepare('SELECT COUNT(*) FROM workspace_docs').pluck();

  function applyIndexChanges(docs: WorkspaceDoc[], removed: Iterable<string> | 'rebuild' = []): void {
    if (removed === 'rebuild') {
      db.exec('DELETE FROM workspace_docs; DELETE FROM docs_fts');
    } else {
      const paths = docs.map(doc => doc.path);
      for (const path of removed) {
        deleteMeta.run(path);
        paths.push(path);
      }
      if (paths.length) deleteText.run(JSON.stringify(paths));
    }
    for (const doc of docs) {
      saveMeta.run(
        doc.path, doc.kind, doc.title, doc.summary, JSON.stringify(doc.tags),
        JSON.stringify(doc.frontmatter), doc.sha256, doc.mtimeMs, doc.sizeBytes, doc.updatedAt,
      );
      insertText.run(doc.path, doc.kind, doc.title, doc.summary, doc.body, doc.tags.join(' '));
    }
  }

  function matchesIndex(docs: WorkspaceDoc[]): boolean {
    if (countMeta.get() !== docs.length) return false;
    const remaining = new Map(docs.map(doc => [doc.path, doc]));
    const rows = db.prepare(`SELECT text.path, text.kind, text.title, text.summary, text.body, text.tags,
        meta.sha256, meta.mtime_ms, meta.size_bytes, meta.updated_at, meta.tags_json, meta.frontmatter_json
      FROM docs_fts text LEFT JOIN workspace_docs meta ON text.path = meta.path
        AND text.kind = meta.kind AND text.title = meta.title AND text.summary = meta.summary`).raw();
    for (const row of rows.iterate() as Iterable<[string, ...unknown[]]>) {
      const [path, kind, title, summary, body, tags, digest, mtime, size, updated, tagsJson, frontmatter] = row;
      const doc = remaining.get(path);
      if (!doc || kind !== doc.kind || title !== doc.title || summary !== doc.summary
        || body !== doc.body || tags !== doc.tags.join(' ') || digest !== doc.sha256 || mtime !== doc.mtimeMs
        || size !== doc.sizeBytes || updated !== doc.updatedAt || tagsJson !== JSON.stringify(doc.tags)
        || frontmatter !== JSON.stringify(doc.frontmatter)) return false;
      remaining.delete(path);
    }
    return remaining.size === 0;
  }

  function syncDirectory(directory: string, realDirectory: string, identity: string, rebuild: boolean, persist?: () => void): WorkspaceSyncSummary {
    ensureStructureAt(realDirectory);
    const files = collectMarkdownFiles(realDirectory);
    const indexedByPath = new Map(rebuild ? [] :
      db.prepare('SELECT path, sha256 FROM workspace_docs').raw().all() as [string, string][]);

    const toUpsert: WorkspaceDoc[] = [];
    for (const relPath of files) {
      const { content, stat } = readScannedFile(realDirectory, relPath);
      const digest = sha256Text(content);
      if (indexedByPath.get(relPath) !== digest) {
        toUpsert.push(buildDoc(relPath, content, stat, digest));
      }
      indexedByPath.delete(relPath);
    }
    if (requireWorkspaceDirectory(realDirectory, directory) !== identity) throw new WorkspaceDirectoryUnavailableError();
    let removed = indexedByPath.size;
    if (rebuild || toUpsert.length || removed || persist) {
      withImmediateTransaction(db, () => {
        if (rebuild) {
          if (!persist && matchesIndex(toUpsert)) return;
          for (const path of db.prepare('SELECT path FROM workspace_docs').pluck().iterate() as Iterable<string>) {
            if (!files.has(path)) removed++;
          }
        }
        applyIndexChanges(toUpsert, rebuild ? 'rebuild' : indexedByPath.keys());
        persist?.();
      });
    }

    return {
      synced: toUpsert.length,
      removed,
      total: files.size,
    };
  }

  function syncCurrent(identity: string): WorkspaceSyncSummary {
    try {
      const summary = syncDirectory(workspaceDir, root, identity, indexedIdentity !== identity);
      indexedIdentity = identity;
      return summary;
    } catch (error) {
      if (currentIdentity() !== identity) {
        indexedIdentity = undefined;
        throw new WorkspaceDirectoryUnavailableError();
      }
      throw error;
    }
  }

  function syncAll(): WorkspaceSyncSummary {
    return syncCurrent(currentIdentity());
  }

  function ensureIndexed({ syncEmpty = false, expectedIdentity }: { syncEmpty?: boolean; expectedIdentity?: string } = {}): void {
    const identity = currentIdentity(expectedIdentity);
    if (indexedIdentity !== identity || (syncEmpty && !db.prepare('SELECT 1 FROM workspace_docs LIMIT 1').get())) {
      syncCurrent(identity);
    }
  }

  function switchDirectory(directory: string, { realDirectory, persist }: { realDirectory?: string; persist?: () => void } = {}): void {
    // The new root can only become visible after the settings and index transaction commits.
    if (db.inTransaction) throw new Error('WORKSPACE_DIRECTORY_SWITCH_REQUIRES_TOP_LEVEL_TRANSACTION');
    const nextDirectory = resolve(directory);
    const nextRoot = realDirectory ?? realpathSync.native(nextDirectory);
    const identity = requireWorkspaceDirectory(nextRoot, nextDirectory);
    const changed = nextDirectory !== workspaceDir || nextRoot !== root;
    syncDirectory(nextDirectory, nextRoot, identity, changed || indexedIdentity !== identity, persist);
    indexedIdentity = identity;
    observeIdentity(identity, changed);
    if (changed) {
      workspaceDir = nextDirectory;
      root = nextRoot;
      for (const restart of restartWatchers) restart();
    }
  }

  function syncPath(relPath: string): WorkspaceDoc | null {
    ensureIndexed();
    const { normalized, absolutePath, realPath } = resolveSafeWorkspaceFilePath(root, relPath);
    if (realPath === undefined) {
      withImmediateTransaction(db, () => applyIndexChanges([], [normalized]));
      return null;
    }
    const doc = buildDocFromDisk(normalized, absolutePath, readRegularWorkspaceFile(realPath));
    withImmediateTransaction(db, () => applyIndexChanges([doc]));
    return doc;
  }

  function countDocs(): number {
    ensureIndexed({ syncEmpty: true });
    return countMeta.get() as number;
  }

  function listDocs(filter: { kind?: WorkspaceDocKind; prefix?: string } = {}): WorkspaceDocMeta[] {
    ensureIndexed({ syncEmpty: true });
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.kind) {
      clauses.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter.prefix) {
      clauses.push("path LIKE ? ESCAPE '\\'");
      params.push(`${escapeLikePattern(filter.prefix)}%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT path, kind, title, summary, tags_json, frontmatter_json, sha256, mtime_ms, size_bytes, updated_at
      FROM workspace_docs ${where} ORDER BY path ASC`).all(...params) as WorkspaceDocRow[];
    return rows.map(rowToDocMeta);
  }

  function readDoc(relPath: string, expectedIdentity?: string): WorkspaceDoc {
    ensureIndexed({ expectedIdentity });
    const { normalized, absolutePath, stat } = resolveSafeWorkspaceFilePath(root, relPath);
    if (!stat?.isFile()) {
      throw new WorkspaceDocNotFoundError(normalized);
    }
    const doc = buildDocFromDisk(normalized, absolutePath);
    if (expectedIdentity !== undefined) currentIdentity(expectedIdentity);
    return doc;
  }

  function writeDoc(input: { path: string; content: string; expectedSha256?: string | null; expectedIdentity?: string }): WorkspaceDoc {
    ensureIndexed({ expectedIdentity: input.expectedIdentity });
    const { normalized, absolutePath, realPath } = resolveSafeWorkspaceFilePath(root, input.path);
    const currentSha256 = realPath === undefined ? null : sha256Text(readRegularWorkspaceFile(realPath));
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== currentSha256) {
      throw new WorkspaceDocConflictError(normalized, input.expectedSha256, currentSha256);
    }

    if (input.expectedIdentity !== undefined) currentIdentity(input.expectedIdentity);
    let parentDir = root;
    for (const segment of normalized.split('/').slice(0, -1)) {
      parentDir = join(parentDir, segment);
      ensureWorkspaceSubdirectory(root, parentDir);
    }
    currentIdentity(input.expectedIdentity);
    assertInsideWorkspaceRoot(root, realpathSync.native(parentDir));

    const tmpPath = join(parentDir, `.tmp-${process.pid}-${randomUUID()}.md`);
    writeFileSync(tmpPath, input.content, { encoding: 'utf8', mode: 0o600 });
    try {
      if (input.expectedIdentity !== undefined) currentIdentity(input.expectedIdentity);
      renameSync(tmpPath, absolutePath);
    } catch (error) {
      rmSync(tmpPath, { force: true });
      throw error;
    }

    const doc = buildDocFromDisk(normalized, absolutePath);
    if (!doc.frontmatter.updated_at) {
      doc.updatedAt = now().toISOString();
    }
    withImmediateTransaction(db, () => applyIndexChanges([doc]));
    return doc;
  }

  function deleteDoc(input: { path: string; expectedSha256?: string | null; expectedIdentity?: string }): { deleted: boolean; path: string } {
    ensureIndexed({ expectedIdentity: input.expectedIdentity });
    const { normalized, absolutePath, stat } = resolveSafeWorkspaceFilePath(root, input.path);
    if (!stat?.isFile()) {
      throw new WorkspaceDocNotFoundError(normalized);
    }
    const currentSha256 = sha256Text(readFileSync(absolutePath, 'utf8'));
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== null && input.expectedSha256 !== currentSha256) {
      throw new WorkspaceDocConflictError(normalized, input.expectedSha256, currentSha256);
    }
    currentIdentity(input.expectedIdentity);
    assertInsideWorkspaceRoot(root, realpathSync.native(absolutePath));
    unlinkSync(absolutePath);
    withImmediateTransaction(db, () => applyIndexChanges([], [normalized]));
    return { deleted: true, path: normalized };
  }

  function searchDocs(input: { query: string; kind?: WorkspaceDocKind; limit?: number }): WorkspaceSearchHit[] {
    ensureIndexed({ syncEmpty: true });
    const query = input.query.trim();
    const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
    if (!query) return [];

    const ftsQuery = toFtsTrigramQuery(query);
    if (ftsQuery) {
      const params: Array<string | number> = [ftsQuery];
      const kindSql = input.kind ? 'AND docs_fts.kind = ?' : '';
      if (input.kind) params.push(input.kind);
      params.push(limit);

      try {
        const rows = db.prepare(`SELECT docs_fts.path, docs_fts.kind, docs_fts.title, docs_fts.summary,
            docs_fts.tags, docs_fts.body,
            snippet(docs_fts, 4, '[', ']', '...', 24) AS snip,
            bm25(docs_fts) AS rank
          FROM docs_fts
          WHERE docs_fts MATCH ? ${kindSql}
          ORDER BY rank ASC
          LIMIT ?`).all(...params) as Array<{
          path: string;
          kind: string;
          title: string;
          summary: string;
          tags: string;
          body: string;
          snip: string | null;
          rank: number;
        }>;
        if (rows.length > 0) {
          return rows.map((row) => ({
            path: row.path,
            kind: inferDocKind(row.path, row.kind),
            title: row.title,
            summary: row.summary,
            tags: row.tags ? row.tags.split(' ').filter(Boolean) : [],
            snippet: row.snip && row.snip.trim() ? row.snip.trim() : buildSnippetAround(`${row.title} ${row.summary} ${row.body}`, query),
            score: Math.abs(row.rank),
          }));
        }
      } catch {
        // Fallback cleanly to LIKE if an unusual FTS phrase hits syntax rules.
      }
    }

    const terms = query.split(/\s+/).filter(Boolean);
    const clauses: string[] = [];
    const likeParams: Array<string | number> = [];
    if (input.kind) {
      clauses.push('kind = ?');
      likeParams.push(input.kind);
    }
    for (const term of terms) {
      const pattern = `%${escapeLikePattern(term)}%`;
      clauses.push("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')");
      likeParams.push(pattern, pattern, pattern, pattern);
    }
    likeParams.push(limit);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT path, kind, title, summary, body, tags
      FROM docs_fts ${where} ORDER BY path ASC LIMIT ?`).all(...likeParams) as Array<{
      path: string;
      kind: string;
      title: string;
      summary: string;
      body: string;
      tags: string;
    }>;

    return rows.map((row, idx) => ({
      path: row.path,
      kind: inferDocKind(row.path, row.kind),
      title: row.title,
      summary: row.summary,
      tags: row.tags ? row.tags.split(' ').filter(Boolean) : [],
      snippet: buildSnippetAround(`${row.title} — ${row.summary} ${row.body}`, terms[0] ?? query),
      score: Math.max(0.1, 1 - idx * 0.05),
    }));
  }

  function watchDirectory(watchOptions: WorkspaceWatchOptions, scanOnStart: boolean): () => void {
    const watchedRoot = root;
    const watchedDirectory = workspaceDir;
    const debounceMs = watchOptions.debounceMs ?? 150;
    const watchers = new Map<string, FSWatcher>();
    let timer: NodeJS.Timeout | undefined;
    let watchedIdentity: string | undefined;
    let closed = false;
    const useRecursiveWatch = process.platform === 'darwin' || process.platform === 'win32';
    const isCurrent = () => !closed && root === watchedRoot && workspaceDir === watchedDirectory;

    function closeWatches(): void {
      clearTimeout(timer);
      for (const handle of watchers.values()) handle.close();
      watchers.clear();
      watchedIdentity = undefined;
    }

    function refreshWatches(identity: string): void {
      if (watchedIdentity !== identity) closeWatches();
      watchedIdentity = identity;
      const targets = new Set(useRecursiveWatch ? [watchedRoot] : collectDirectories(watchedRoot));
      for (const [path, handle] of watchers) {
        if (!targets.has(path)) {
          watchers.delete(path);
          handle.close();
        }
      }
      for (const dir of targets) {
        if (!isCurrent() || watchers.has(dir)) continue;
        try {
          const handle = watch(dir, { persistent: false, recursive: useRecursiveWatch }, () => {
            if (!isCurrent() || watchers.get(dir) !== handle) return;
            clearTimeout(timer);
            timer = setTimeout(() => syncAndWatch(true), debounceMs);
            timer.unref();
          });
          handle.on('error', (error) => {
            if (!isCurrent() || watchers.get(dir) !== handle) return;
            watchers.delete(dir);
            handle.close();
            watchedIdentity = undefined;
            watchOptions.onError?.(error);
          });
          watchers.set(dir, handle);
        } catch (error) {
          watchOptions.onError?.(error);
        }
      }
    }

    function syncAndWatch(fromWatch: boolean): void {
      if (!isCurrent()) return;
      try {
        const identity = currentIdentity();
        const reattached = watchedIdentity !== identity;
        const summary = syncCurrent(identity);
        if (reattached || (fromWatch && !useRecursiveWatch)) refreshWatches(identity);
        if (isCurrent() && (reattached || summary.synced > 0 || summary.removed > 0)) {
          watchOptions.onSync?.(summary);
        }
      } catch (error) {
        if (error instanceof WorkspaceDirectoryUnavailableError) closeWatches();
        else if (isCurrent()) watchOptions.onError?.(error);
      }
    }

    try {
      const identity = currentIdentity();
      if (scanOnStart) syncCurrent(identity);
      refreshWatches(identity);
    } catch (error) {
      if (!(error instanceof WorkspaceDirectoryUnavailableError)) watchOptions.onError?.(error);
    }
    const pollMs = Math.max(200, Math.min(1000, debounceMs * 4));
    const pollTimer = setInterval(() => syncAndWatch(false), pollMs);
    pollTimer.unref();

    return () => {
      closed = true;
      clearInterval(pollTimer);
      closeWatches();
    };
  }

  function startWatcher(watchOptions: WorkspaceWatchOptions = {}): { close(): void } {
    let close = watchDirectory(watchOptions, true);
    const restart = () => {
      close();
      close = watchDirectory(watchOptions, false);
    };
    restartWatchers.add(restart);
    return {
      close() {
        restartWatchers.delete(restart);
        close();
      },
    };
  }

  return {
    get workspaceDir() { return workspaceDir; },
    get workspaceIdentity() { return currentIdentity(); },
    get workspaceRevision() {
      try { currentIdentity(); }
      catch { /* An offline directory can return with the same identity. */ }
      return workspaceRevision;
    },
    get available() {
      try { currentIdentity(); return true; }
      catch { return false; }
    },
    switchDirectory,
    ensureStructure,
    syncAll,
    syncPath,
    countDocs,
    listDocs,
    readDoc,
    writeDoc,
    deleteDoc,
    searchDocs,
    startWatcher,
  };
}

const MAX_LCS_CELLS = 4 * 1024 * 1024;

function computeLcsAnchors(base: readonly string[], side: readonly string[]): Int32Array {
  const anchors = new Int32Array(base.length).fill(-1);
  let start = 0;
  while (start < base.length && base[start] === side[start]) {
    anchors[start] = start;
    start++;
  }
  if (start === base.length || start === side.length) return anchors;
  let end = base.length;
  let otherEnd = side.length;
  while (end > start && otherEnd > start && base[end - 1] === side[otherEnd - 1]) {
    end--;
    otherEnd--;
  }
  if (end < base.length) {
    const boundary = base[end]!;
    if (base.indexOf(boundary, start) !== end || side.indexOf(boundary, start) !== otherEnd) {
      end = base.length;
      otherEnd = side.length;
    }
    for (let index = end; index < base.length; index++) anchors[index] = otherEnd + index - end;
  }
  if (end === start || otherEnd === start) return anchors;
  const height = end - start;
  const length = otherEnd - start;
  const available = Math.floor(MAX_LCS_CELLS / height);
  const full = Math.max(height, length);
  const narrow = Math.min(full, 32, Math.floor((available - 1) / 2));
  const radii = narrow > 4 ? [4, narrow] : [narrow];
  if (length <= available && full > narrow) radii.push(full);
  for (const radius of radii) {
    if (Math.abs(height - length) > radius) continue;
    const width = Math.min(length, 2 * radius + 1);
    const scores = new Uint32Array(height * width);
    const offset = (row: number) => row * width - Math.max(0, row - radius);
    function distance(row: number, column: number) {
      if (Math.abs(row - column) > radius) return full * 2 + 1;
      if (row === height || column === length) return height - row + length - column;
      return scores[offset(row) + column]!;
    }
    for (let row = height - 1; row >= 0; row--) {
      const first = Math.max(0, row - radius);
      const last = Math.min(length - 1, row + radius);
      for (let column = last; column >= first; column--) {
        scores[offset(row) + column] = base[start + row] === side[start + column]
          ? distance(row + 1, column + 1) : 1 + Math.min(distance(row + 1, column), distance(row, column + 1));
      }
    }
    if (radius !== full && distance(0, 0) > radius) continue;
    let left = 0;
    let right = 0;
    while (left < height && right < length) {
      if (base[start + left] === side[start + right]) anchors[start + left++] = start + right++;
      else if (distance(left + 1, right) <= distance(left, right + 1)) left++;
      else right++;
    }
    break;
  }
  return anchors;
}

function linesEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

function splitDiffLines(text: string): { lines: string[]; hadTrailingNewline: boolean } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized === '') return { lines: [], hadTrailingNewline: false };
  const hadTrailingNewline = normalized.endsWith('\n');
  const trimmed = hadTrailingNewline ? normalized.slice(0, -1) : normalized;
  return {
    lines: trimmed === '' ? [] : trimmed.split('\n'),
    hadTrailingNewline,
  };
}

/**
 * Computes a deterministic line-level three-way merge/diff between `base`, `current` (local edits),
 * and `incoming` (candidate / external proposal). When `hasConflicts` is false, `merged` contains
 * the ready-to-save document content.
 */
export function computeThreeWayDiff(input: {
  base: string;
  current: string;
  incoming: string;
}): ThreeWayDiffResult {
  const baseSplit = splitDiffLines(input.base);
  const currentSplit = splitDiffLines(input.current);
  const incomingSplit = splitDiffLines(input.incoming);
  const base = baseSplit.lines;
  const current = currentSplit.lines;
  const incoming = incomingSplit.lines;

  const local = computeLcsAnchors(base, current);
  const remote = computeLcsAnchors(base, incoming);
  const hunks: ThreeWayDiffHunk[] = [];
  let bCursor = 0;
  let cCursor = 0;
  let iCursor = 0;

  const emitGap = (bEnd: number, cEnd: number, iEnd: number) => {
    if (bCursor === bEnd && cCursor === cEnd && iCursor === iEnd) return;
    const bSlice = base.slice(bCursor, bEnd);
    const cSlice = current.slice(cCursor, cEnd);
    const iSlice = incoming.slice(iCursor, iEnd);
    const kind = linesEqual(bSlice, iSlice)
      ? 'local_only'
      : linesEqual(bSlice, cSlice) || linesEqual(cSlice, iSlice) ? 'incoming_only' : 'conflict';
    hunks.push({ kind, base: bSlice, current: cSlice, incoming: iSlice });
  };

  for (let index = 0; index < base.length; index++) {
    if (local[index]! < 0 || remote[index]! < 0) continue;
    emitGap(index, local[index]!, remote[index]!);
    const start = index;
    while (local[index + 1] === local[index]! + 1 && remote[index + 1] === remote[index]! + 1) index++;
    bCursor = index + 1;
    cCursor = local[index]! + 1;
    iCursor = remote[index]! + 1;
    hunks.push({ kind: 'unchanged', base: base.slice(start, bCursor),
      current: current.slice(local[start], cCursor), incoming: incoming.slice(remote[start], iCursor) });
  }
  emitGap(base.length, current.length, incoming.length);

  const stats = {
    unchanged: 0,
    incomingOnly: 0,
    localOnly: 0,
    conflicts: 0,
  };
  for (const hunk of hunks) {
    if (hunk.kind === 'unchanged') stats.unchanged += 1;
    else if (hunk.kind === 'incoming_only') stats.incomingOnly += 1;
    else if (hunk.kind === 'local_only') stats.localOnly += 1;
    else stats.conflicts += 1;
  }

  const hasConflicts = stats.conflicts > 0;
  const mergedLines = hasConflicts ? [] : hunks.flatMap(hunk => hunk.kind === 'incoming_only' ? hunk.incoming : hunk.current);
  const trailingNewline = incomingSplit.hadTrailingNewline || currentSplit.hadTrailingNewline || baseSplit.hadTrailingNewline;
  const merged = hasConflicts
    ? null
    : mergedLines.length === 0
      ? ''
      : `${mergedLines.join('\n')}${trailingNewline ? '\n' : ''}`;

  return { hasConflicts, merged, hunks, stats };
}
