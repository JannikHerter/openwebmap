/**
 * robots.txt (RFC 9309) and the machine-readable reservations against text and data mining
 * (§ 44b (3) UrhG, Art. 4 (3) of Directive (EU) 2019/790). Pure.
 */

export interface Robots {
  allows(path: string): boolean;
  /** Seconds between requests the site asks for (not in the RFC, but common). */
  delayS?: number;
}

/**
 * Bots a site names when it doesn't want its texts mined. A site that turns these away said no to
 * what we do as well, even though our own name isn't on its list: we count it as a reservation.
 */
const MINING_BOTS = ["gptbot", "ccbot", "claudebot", "anthropic-ai", "google-extended"];

interface Group {
  agents: string[];
  rules: Array<{ allow: boolean; pattern: string }>;
  delayS?: number;
}

function groups(text: string): Group[] {
  const out: Group[] = [];
  let current: Group | undefined;
  let inAgents = false;
  for (const line of text.split(/\r\n?|\n/)) {
    // (no RegExp: a line may be half a million spaces)
    const [said = ""] = line.split("#", 1);
    const colon = said.indexOf(":");
    if (colon < 0) continue;
    const key = said.slice(0, colon).trim().toLowerCase();
    const value = said.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!inAgents || !current) {
        current = { agents: [], rules: [] };
        out.push(current);
      }
      // ("OpenWebMapBot/1.0" is us)
      // (and some write a list: "GPTBot, CCBot")
      for (const name of value.split(",", 100))
        current.agents.push((name.trim().split(/[/\s]/, 1)[0] ?? "").toLowerCase());
      inAgents = true;
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      inAgents = false;
      // an empty Disallow allows everything
      if (value) current.rules.push({ allow: key === "allow", pattern: normal(value) });
    } else if (key === "crawl-delay") {
      inAgents = false;
      const s = Number(value);
      if (Number.isFinite(s) && s >= 0) current.delayS = s;
    }
  }
  return out;
}

/** One way to write an address: "/getränke", "/getr%c3%a4nke" and "/getr%C3%A4nke" are the same. */
function normal(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+/gu, (s) => encodeURIComponent(s.replace(/\p{Surrogate}/gu, "\uFFFD")))
    .replace(/%[0-9a-f]{2}/gi, (code) => {
      const char = String.fromCharCode(Number.parseInt(code.slice(1), 16));
      return /[\w.~-]/.test(char) ? char : code.toUpperCase();
    });
}

/** `*` any characters, `$` the end; otherwise a prefix. No RegExp: the pattern is untrusted. */
export function matches(pattern: string, path: string): boolean {
  const end = pattern.endsWith("$");
  const parts = (end ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts[0] ?? "";
  if (!path.startsWith(first)) return false;
  let at = first.length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (end && i === parts.length - 1)
      return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !end || at === path.length;
}

/** The rules for one bot (its product name, lower case). */
export function parseRobots(text: string, bot: string): Robots {
  const all = groups(text);
  const of = (name: string) => all.filter((g) => g.agents.includes(name));
  const picked = of(bot).length ? of(bot) : of("*");
  const rules = picked.flatMap((g) => g.rules);
  const delay = picked.find((g) => g.delayS !== undefined)?.delayS;
  // the longest pattern wins, Allow on a tie
  const allows = (asked: string) => {
    const path = normal(asked);
    let best = { length: -1, allow: true };
    for (const r of rules)
      if (matches(r.pattern, path)) {
        const length = r.pattern.length;
        if (length > best.length || (length === best.length && r.allow))
          best = { length, allow: r.allow };
      }
    return best.allow;
  };
  return { allows, ...(delay !== undefined ? { delayS: delay } : {}) };
}

/**
 * Whether robots.txt turns away the known text-mining bots from the whole site, or says no to
 * what we do in Cloudflare's `Content-Signal` words. `ai-train=no` alone isn't that: we don't
 * train a model.
 */
export function reservesMining(text: string): boolean {
  for (const line of text.split(/\r\n?|\n/))
    if (
      /^\s*content-signal\s*:/i.test(line) &&
      /\bai-input\s*=\s*no\b|\buse\s*=\s*immediate\b/i.test(line)
    )
      return true;
  const all = groups(text);
  return MINING_BOTS.some((bot) => {
    const own = all.filter((g) => g.agents.includes(bot));
    return own.some((g) => g.rules.some((r) => !r.allow && /^[/*]+$/.test(r.pattern)));
  });
}
