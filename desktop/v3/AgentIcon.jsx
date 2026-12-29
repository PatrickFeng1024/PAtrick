import { useState } from "react";
import { Bot, Sparkles } from "lucide-react";
import codex from "./codex.png" with { type: "bytes" };
import antigravity from "./antigravity.png" with { type: "bytes" };

// Resolve only known local assets. No account, model or event field becomes a URL.
const icons = new Map([
  ["Codex", "data:image/png;base64," + codex.toBase64()],
  ["Antigravity", "data:image/png;base64," + antigravity.toBase64()],
]);

export function agentName(agent) {
  const id =
    typeof agent === "string" ? agent.trim() : (agent?.agentId ?? agent?.agent);
  if (typeof id !== "string" || !id) return "Agent";
  if (id.toLowerCase() === "codex") return "Codex";
  if (["antigravity", "agy"].includes(id.toLowerCase())) return "Antigravity";
  return id;
}

export function AgentIcon({
  agent,
  agentId,
  size = 18,
  decorative = false,
  className = "",
}) {
  const name = agentName(agent ?? agentId);
  const [failed, setFailed] = useState("");
  const href = icons.get(name);
  const Fallback = name === "auto" ? Sparkles : Bot;
  const props = {
    className: "agent-icon " + className,
    width: size,
    height: size,
    ...(decorative
      ? { "aria-hidden": true }
      : { role: "img", "aria-label": name }),
  };
  return href && failed !== name ? (
    <svg {...props} viewBox="0 0 32 32">
      <image
        href={href}
        width="32"
        height="32"
        preserveAspectRatio="xMidYMid meet"
        onError={() => setFailed(name)}
      />
    </svg>
  ) : (
    <Fallback {...props} />
  );
}

export default AgentIcon;
