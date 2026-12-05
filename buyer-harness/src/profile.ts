import { existsSync, readdirSync, readFileSync } from "node:fs";

export type Skill = { name: string; description: string; body: string };
export type Profile = { soul: string; skills: Skill[] };

const limit = 20_000;

// Reads SOUL.md and skills/*.md. Plain Markdown, edited by people, so keep this tolerant:
// a missing folder gives an empty profile and the agent uses its fixed fallback rules.
export function loadProfile(dir: URL | string): Profile {
  const root = typeof dir === "string" ? new URL("file://" + dir.replace(/\/?$/, "/")) : dir;
  const soulPath = new URL("SOUL.md", root);
  const soul = existsSync(soulPath) ? readFileSync(soulPath, "utf8").slice(0, limit).trim() : "";
  const skillsDir = new URL("skills/", root);
  const skills: Skill[] = [];
  if (existsSync(skillsDir)) {
    for (const file of readdirSync(skillsDir).filter(name => name.endsWith(".md")).sort()) {
      const text = readFileSync(new URL(file, skillsDir), "utf8").slice(0, limit);
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
      const meta = Object.fromEntries((match?.[1] ?? "").split(/\r?\n/).flatMap(line => {
        const at = line.indexOf(":");
        return at > 0 ? [[line.slice(0, at).trim(), line.slice(at + 1).trim()]] : [];
      }));
      skills.push({
        name: meta.name || file.replace(/\.md$/, ""),
        description: meta.description || "",
        body: (match?.[2] ?? text).trim(),
      });
    }
  }
  return { soul, skills };
}

export function profilePrompt(profile: Profile) {
  return [
    profile.soul,
    profile.skills.length ? "# Skills you can draw on\n\n" + profile.skills.map(skill =>
      `## ${skill.name}${skill.description ? " — " + skill.description : ""}\n${skill.body}`).join("\n\n") : "",
  ].filter(Boolean).join("\n\n");
}
