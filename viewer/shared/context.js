/**
 * Render a session's context (its transcript in its agent's own store) as
 * read-only Markdown, for the viewers' "context" link. Shared by the
 * Electron app and the VS Code extension.
 *
 * Formats: Claude Code (<session>.jsonl: user / assistant messages with
 * text, tool_use and tool_result blocks), Copilot (events.jsonl:
 * user.message, assistant.message with toolRequests), Gemini CLI (a chat
 * .json with messages); anything else (e.g. a Codex rollout) is shown line by
 * line as JSON. Long transcripts show their latest entries only.
 */

const fs = require("fs");
const path = require("path");

/** Most bytes read from the end of a transcript. */
const MAX_BYTES = 16 * 1024 * 1024;
/** Most entries shown (the latest ones). */
const MAX_ENTRIES = 300;
/** Longest text kept per message, in characters. */
const MAX_TEXT = 6000;

/**
 * Read up to the last ``max`` bytes of a file, dropping a partial first line.
 * @param {string} file Path.
 * @param {number} [max] Byte limit.
 * @returns {{text: string, cut: boolean}} The text, and whether the start was dropped.
 */
function readTail(file, max = MAX_BYTES) {
  const size = fs.statSync(file).size;
  if (size <= max) return { text: fs.readFileSync(file, "utf8"), cut: false };
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(max);
    fs.readSync(fd, buf, 0, max, size - max);
    const text = buf.toString("utf8");
    return { text: text.slice(text.indexOf("\n") + 1), cut: true };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Shorten a text to MAX_TEXT characters.
 * @param {string} t Text.
 * @returns {string} The text, cut with a note when too long.
 */
function clip(t) {
  const s = String(t == null ? "" : t);
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (${s.length - MAX_TEXT} more characters)` : s;
}

/**
 * One-line summary of a tool call's input.
 * @param {*} input Tool input.
 * @returns {string} Summary.
 */
function toolSummary(input) {
  if (!input || typeof input !== "object") return "";
  const v = input.file_path || input.path || input.command || input.pattern || input.url || input.description || input.query || "";
  return String(v).replace(/\s+/g, " ").slice(0, 160);
}

/**
 * A time stamp for a heading.
 * @param {string} ts ISO time.
 * @returns {string} " · YYYY-MM-DD HH:MM" or "".
 */
function when(ts) {
  return ts ? ` · ${String(ts).slice(0, 16).replace("T", " ")}` : "";
}

/**
 * Entries of a Claude Code transcript.
 * @param {object[]} lines Parsed JSON lines.
 * @returns {string[]} Markdown blocks.
 */
function claudeEntries(lines) {
  const out = [];
  for (const d of lines) {
    const m = d.message || {};
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
    if (d.type === "user") {
      const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      const results = content.filter((c) => c.type === "tool_result");
      if (text) out.push(`### User${when(d.timestamp)}\n\n${clip(text)}`);
      for (const r of results) {
        const t = Array.isArray(r.content) ? r.content.map((x) => x.text || "").join("\n") : String(r.content || "");
        out.push(`> tool result${r.is_error ? " (error)" : ""}: ${t.replace(/\s+/g, " ").slice(0, 200)}`);
      }
    } else if (d.type === "assistant") {
      const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      if (text) out.push(`### Assistant${when(d.timestamp)}\n\n${clip(text)}`);
      for (const c of content.filter((x) => x.type === "tool_use")) out.push(`- tool \`${c.name}\` ${toolSummary(c.input)}`);
    }
  }
  return out;
}

/**
 * Entries of a Copilot events.jsonl.
 * @param {object[]} lines Parsed JSON lines.
 * @returns {string[]} Markdown blocks.
 */
function copilotEntries(lines) {
  const out = [];
  for (const d of lines) {
    const data = d.data || {};
    if (d.type === "user.message") out.push(`### User${when(d.timestamp)}\n\n${clip(data.content)}`);
    else if (d.type === "assistant.message") {
      if (String(data.content || "").trim()) out.push(`### Assistant${when(d.timestamp)}\n\n${clip(data.content)}`);
      for (const t of data.toolRequests || []) out.push(`- tool \`${t.name}\` ${toolSummary(t.arguments)}`);
    }
  }
  return out;
}

/**
 * Entries of a Gemini CLI chat.
 * @param {object} doc Parsed chat.
 * @returns {string[]} Markdown blocks.
 */
function geminiEntries(doc) {
  return (doc.messages || []).map((m) => {
    const who = m.type === "user" ? "User" : "Assistant";
    const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    return `### ${who}${when(m.timestamp)}\n\n${clip(text)}`;
  });
}

/**
 * Render a transcript file as read-only Markdown.
 * @param {string} file Transcript path.
 * @param {{session?: string, agent?: string, project?: string}} [info] Shown in the header.
 * @returns {{title: string, text: string}} A title for the tab or window, and the Markdown.
 */
function renderContext(file, info = {}) {
  const { text, cut } = readTail(file);
  let entries;
  if (file.endsWith(".json")) {
    let doc = {};
    try {
      doc = JSON.parse(text);
    } catch {
      doc = {};
    }
    entries = geminiEntries(doc);
  } else {
    const lines = [];
    for (const l of text.split("\n")) {
      if (!l.trim()) continue;
      try {
        lines.push(JSON.parse(l));
      } catch {
        /* skip a partial or broken line */
      }
    }
    const isClaude = lines.some((d) => (d.type === "user" || d.type === "assistant") && d.message);
    const isCopilot = lines.some((d) => typeof d.type === "string" && /^(user|assistant)\.message$/.test(d.type));
    entries = isClaude ? claudeEntries(lines) : isCopilot ? copilotEntries(lines)
      : lines.map((d) => "```json\n" + clip(JSON.stringify(d)) + "\n```");
  }
  const total = entries.length;
  const shown = entries.slice(-MAX_ENTRIES);
  const sid = info.session || path.basename(file);
  const header = [
    `# Context · ${info.project || sid}`,
    "",
    `Read-only view of the session's transcript${info.agent ? ` (${info.agent})` : ""}.`,
    `Session \`${sid}\`, from \`${file}\`.`,
    total > shown.length || cut ? `Showing the latest ${shown.length} entries${cut ? " of the transcript's end" : ` of ${total}`}.` : `${total} entries.`,
    "",
    "---",
    "",
  ];
  return { title: `Context · ${info.project || sid.slice(0, 8)}`, text: header.join("\n") + shown.join("\n\n") + "\n" };
}

module.exports = { renderContext, readTail, MAX_ENTRIES, MAX_BYTES };
