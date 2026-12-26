import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function isolatedProfile() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "live-learning-"));
  const clean = () => rm(root, { recursive: true, force: true });
  try {
    const home = join(root, "home"),
      data = join(root, "data"),
      project = join(root, "project"),
      cli = join(root, "live-learning-cli.mjs");
    for (const path of [home, data, project, join(root, "codex-home")])
      await mkdir(path);
    for (const file of ["live-learning.mjs", "live-learning-cli.mjs"])
      await copyFile(join(import.meta.dirname, file), join(root, file));
    await chmod(cli, 0o700);
    await symlink(process.execPath, join(root, "node"));
    return {
      data,
      project,
      clean,
      env: {
        HOME: home,
        USERPROFILE: home,
        CFFIXED_USER_HOME: home,
        XDG_CONFIG_HOME: home,
        XDG_CACHE_HOME: home,
        PATH: root + ":/usr/bin:/bin",
        LANG: "en_US.UTF-8",
        TMPDIR: root,
        TMP: root,
        TEMP: root,
        PATRICK_V3_HOME: data,
        CODEX_HOME: join(root, "codex-home"),
        PATRICK_CODEX_PATH: cli,
      },
    };
  } catch (error) {
    await clean();
    throw error;
  }
}
