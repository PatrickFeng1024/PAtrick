import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDataDir, resolveServiceLaunch, runPatrickCli } from './patrick-cli.mjs';

if (process.argv.includes('--start')) {
  const flags = process.argv.slice(2).filter(flag => flag === '--open' || flag === '--no-open');
  if (process.env.CI) flags.push('--no-open');
  process.exitCode = await runPatrickCli(['start', ...flags]);
} else {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const port = process.env.PATRICK_PORT ?? '7777';
  const host = process.env.PATRICK_HOST ?? '127.0.0.1';
  const webPort = process.env.PATRICK_WEB_PORT ?? '5173';
  const service = spawn(process.execPath, resolveServiceLaunch(root).args, {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      PATRICK_PROFILE: process.env.PATRICK_PROFILE ?? 'local',
      PATRICK_HOST: host,
      PATRICK_PORT: port,
      PATRICK_DATA_DIR: defaultDataDir(),
      PATRICK_AUTO_PORT: process.env.PATRICK_AUTO_PORT ?? '1',
      PATRICK_ORIGIN: process.env.PATRICK_ORIGIN ?? `http://localhost:${webPort}`,
    },
  });
  const web = spawn('npm', ['run', 'dev', '-w', '@patrick/web'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      PATRICK_LOCAL_SERVICE: `http://${host}:${port}`,
      PATRICK_WEB_PORT: webPort,
    },
  });

  let shuttingDown = false;
  const shutdown = (signal, exitCode) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of [service, web]) {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(signal); } catch { /* already gone */ }
      }
    }
    if (exitCode !== undefined) process.exitCode = exitCode;
  };

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  service.once('exit', (code) => shutdown('SIGTERM', code ?? 0));
  web.once('exit', (code) => shutdown('SIGTERM', code ?? 0));
}
