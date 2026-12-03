/**
 * Unit tests of shared/context.js: rendering a session's transcript as
 * read-only Markdown for each agent's format, and keeping long ones short.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { tmp } = require("./helpers");
const { renderContext, readTail, MAX_ENTRIES } = require("../shared/context");

/**
 * Write JSON lines to a file.
 * @param {string} file Path.
 * @param {object[]} lines Objects, one per line.
 * @returns {string} The path.
 */
function jsonl(file, lines) {
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("Claude Code: user and assistant text, tool calls, tool results; header", (t) => {
  const f = jsonl(path.join(tmp(t), "s.jsonl"), [
    { type: "user", timestamp: "2026-12-03T10:00:00Z", message: { content: "add tests" } },
    { type: "assistant", timestamp: "2026-12-03T10:00:05Z", message: { content: [
      { type: "thinking", thinking: "secret" }, { type: "text", text: "On it." },
      { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "1 failing" }] }] } },
    { type: "system", subtype: "noise" },
  ]);
  const r = renderContext(f, { session: "abc", agent: "claude-code", project: "proj" });
  assert.equal(r.title, "Context · proj");
  assert.match(r.text, /^# Context · proj\n\nRead-only view of the session's transcript \(claude-code\)\./);
  assert.match(r.text, /4 entries\./);
  assert.match(r.text, /### User · 2026-12-03 10:00\n\nadd tests/);
  assert.match(r.text, /### Assistant · 2026-12-03 10:00\n\nOn it\./);
  assert.match(r.text, /- tool `Bash` npm test/);
  assert.match(r.text, /> tool result \(error\): 1 failing/);
  assert.doesNotMatch(r.text, /secret/, "thinking is not shown");
});

test("Copilot: user.message, assistant.message and tool requests", (t) => {
  const f = jsonl(path.join(tmp(t), "events.jsonl"), [
    { type: "session.start", data: {} },
    { type: "user.message", timestamp: "2026-12-03T11:00:00Z", data: { content: "find the roadmap" } },
    { type: "assistant.message", data: { content: "Looking.", toolRequests: [{ name: "glob", arguments: { pattern: "**/ROADMAP*" } }] } },
    { type: "hook.start", data: {} },
  ]);
  const r = renderContext(f, { agent: "copilot" });
  assert.match(r.text, /### User · 2026-12-03 11:00\n\nfind the roadmap/);
  assert.match(r.text, /### Assistant\n\nLooking\./);
  assert.match(r.text, /- tool `glob` \*\*\/ROADMAP\*/);
  assert.equal(r.title, "Context · events.j", "falls back to the file name");
});

test("Gemini CLI chat .json; other formats shown as JSON", (t) => {
  const dir = tmp(t);
  const g = path.join(dir, "session-1.json");
  fs.writeFileSync(g, JSON.stringify({ messages: [{ type: "user", content: "hi" }, { type: "gemini", content: "hello" }] }));
  const r = renderContext(g, { session: "g1" });
  assert.match(r.text, /### User\n\nhi\n\n### Assistant\n\nhello/);
  const other = jsonl(path.join(dir, "rollout.jsonl"), [{ kind: "x", value: 1 }]);
  assert.match(renderContext(other).text, /```json\n\{"kind":"x","value":1\}\n```/);
  fs.writeFileSync(path.join(dir, "bad.json"), "{");
  assert.match(renderContext(path.join(dir, "bad.json")).text, /0 entries\./);
});

test("long transcripts: the latest entries, long messages clipped", (t) => {
  const lines = [];
  for (let i = 0; i < MAX_ENTRIES + 50; i++) lines.push({ type: "user", message: { content: `message ${i}` } });
  lines.push({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(7000) }] } });
  const r = renderContext(jsonl(path.join(tmp(t), "long.jsonl"), lines), { session: "l" });
  assert.match(r.text, new RegExp(`Showing the latest ${MAX_ENTRIES} entries of ${MAX_ENTRIES + 51}\\.`));
  assert.doesNotMatch(r.text, /message 0\n/);
  assert.match(r.text, /message 349/);
  assert.match(r.text, /… \(1000 more characters\)/);
});

test("readTail: whole small files; the end of big ones, from a line start", (t) => {
  const f = path.join(tmp(t), "f.txt");
  fs.writeFileSync(f, "aaaa\nbbbb\ncccc\n");
  assert.deepEqual(readTail(f), { text: "aaaa\nbbbb\ncccc\n", cut: false });
  assert.deepEqual(readTail(f, 8), { text: "cccc\n", cut: true });
});
