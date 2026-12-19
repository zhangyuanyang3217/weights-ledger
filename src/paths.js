// Default model-directory discovery per platform.
//
// Pure function of (platform, env, homedir) so the Windows layout can be
// unit-tested on any OS. Paths are joined with the target platform's
// separator rules (path.win32 / path.posix), never the host's.
//
// Known defaults:
//   Ollama    %USERPROFILE%\.ollama\models        (Windows)
//             ~/.ollama/models                    (macOS/Linux user install)
//             $OLLAMA_MODELS overrides everywhere
//   HF hub    %USERPROFILE%\.cache\huggingface\hub (Windows)
//             $XDG_CACHE_HOME/huggingface/hub     (Linux, when set)
//             ~/.cache/huggingface/hub            (otherwise)
//             $HF_HUB_CACHE, then $HF_HOME/hub, override everywhere
//             ($HUGGINGFACE_HUB_CACHE kept as a legacy alias)
//   LM Studio %USERPROFILE%\.lmstudio\models      (Windows)
//             ~/.lmstudio/models                  (macOS/Linux)
//             plus the legacy ~/.cache/lm-studio/models location used by
//             older versions — scanned too when it exists, so models left
//             behind by an upgrade are not invisible to the ledger
//   ComfyUI   ~/ComfyUI/models (all platforms; highly install-dependent,
//             use --comfyui-dir when yours lives elsewhere)

import path from "node:path";

export function defaultRoots({
  platform = process.platform,
  env = process.env,
  homedir = "",
} = {}) {
  const isWindows = platform === "win32";
  const p = isWindows ? path.win32 : path.posix;
  const home = (isWindows && env.USERPROFILE) || homedir || env.HOME || "";

  const hfHome =
    env.HF_HOME ||
    (env.XDG_CACHE_HOME && !isWindows
      ? p.join(env.XDG_CACHE_HOME, "huggingface")
      : p.join(home, ".cache", "huggingface"));

  return [
    {
      tool: "ollama",
      dir: env.OLLAMA_MODELS || p.join(home, ".ollama", "models"),
    },
    {
      tool: "huggingface",
      dir:
        env.HF_HUB_CACHE ||
        env.HUGGINGFACE_HUB_CACHE ||
        p.join(hfHome, "hub"),
    },
    { tool: "lmstudio", dir: p.join(home, ".lmstudio", "models") },
    {
      tool: "lmstudio",
      dir: p.join(home, ".cache", "lm-studio", "models"),
      legacy: true,
    },
    { tool: "comfyui", dir: p.join(home, "ComfyUI", "models") },
  ];
}
