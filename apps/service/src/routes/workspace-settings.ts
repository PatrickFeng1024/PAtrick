import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { requireSession } from '../auth.js';
import { ApiError } from '../errors.js';
import type { LocalWorkspaceSettings } from '../local-workspace.js';
import { assertWriteOrigin, handle, readJson, requirePermission } from './http.js';

async function chooseDirectory(signal: AbortSignal) {
  const command = process.platform === 'darwin' ? '/usr/bin/osascript'
    : process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/usr/bin/zenity';
  const args = process.platform === 'darwin'
    ? ['-e', 'try\nreturn POSIX path of (choose folder with prompt "PAtrick")\non error number -128\nreturn ""\nend try']
    : process.platform === 'win32'
      ? ['-NoProfile', '-STA', '-Command', '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.FolderBrowserDialog; if ($picker.ShowDialog() -eq "OK") { $picker.SelectedPath }']
      : ['--file-selection', '--directory', '--title=PAtrick'];
  try {
    const { stdout } = await promisify(execFile)(command, args, { signal, timeout: 120_000, maxBuffer: 16384 });
    const directory = stdout.replace(/\r?\n$/u, '');
    if (!directory) return null;
    if (!isAbsolute(directory) || /\p{Cc}/u.test(directory)) throw new Error('INVALID_DIRECTORY');
    return process.platform === 'darwin' && directory !== '/' ? directory.replace(/\/$/u, '') : directory;
  } catch (cause) {
    if (command === '/usr/bin/zenity' && (cause as { code?: number }).code === 1) return null;
    throw new ApiError(503, 'UNAVAILABLE', { reason: 'directory_picker' });
  }
}

export function mountWorkspaceSettingsRoutes(app: Hono, settings: LocalWorkspaceSettings, onChanged: () => void): void {
  let choosing = false;
  app.post('/api/v1/setup/workspace/choose', (context) => handle(context, async () => {
    const request = context.req.raw;
    assertWriteOrigin(request);
    await requirePermission(request, 'owner');
    if (choosing) throw new ApiError(409, 'CONFLICT', { reason: 'directory_picker' });
    choosing = true;
    try {
      const directory = await chooseDirectory(request.signal);
      await requirePermission(request, 'owner');
      context.header('Cache-Control', 'no-store');
      return context.json({ directory });
    } finally {
      choosing = false;
    }
  }));

  app.get('/api/v1/setup/workspace', (c) => handle(c, async () => {
    const principal = await requireSession(c.req.raw);
    return c.json(settings.snapshot(principal.operations.includes('owner')));
  }));

  app.put('/api/v1/setup/workspace', (c) => handle(c, async () => {
    await requirePermission(c.req.raw, 'owner');
    assertWriteOrigin(c.req.raw);
    const body = await readJson(c.req.raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(422, 'UNPROCESSABLE', { reason: 'body' });
    }
    const { directory } = body as Record<string, unknown>;
    if (directory !== null && (typeof directory !== 'string' || directory.includes('\0'))) {
      throw new ApiError(422, 'UNPROCESSABLE', { reason: 'directory' });
    }
    const updated = settings.setDirectory(directory);
    onChanged();
    return c.json(updated);
  }));
}
