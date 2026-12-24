const test = require("node:test");
const assert = require("node:assert/strict");
const { isLocalWorkNotesUrl } = require("../src/work-transcription.cjs");

test("recording only accepts Notes on the active loopback workspace", () => {
  const workspace = "http://127.0.0.1:3000/login";
  assert.equal(isLocalWorkNotesUrl("http://127.0.0.1:3000/studio/work/notes?goalId=work", workspace), true);
  for (const url of [
    "http://127.0.0.1:3000/studio/coach",
    "http://127.0.0.1:8000/studio/work/notes",
    "https://example.test/studio/work/notes",
    "file:///studio/work/notes",
  ]) assert.equal(isLocalWorkNotesUrl(url, workspace), false, url);
  assert.equal(isLocalWorkNotesUrl("https://example.test/studio/work/notes", "https://example.test/login"), false);
});
