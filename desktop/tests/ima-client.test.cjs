const assert = require("node:assert/strict");
const test = require("node:test");
const { runImaAction } = require("../src/ima-client.cjs");

const credentials = { clientId: "test-client", apiKey: "test-api-key" };
const success = (data) => Response.json({ retcode: 0, data });

test("ima lists knowledge bases using bounded, non-redirecting official requests", async () => {
  const page = await runImaAction({ ...credentials, action: "libraries" }, async (url, init) => {
    assert.equal(url, "https://ima.qq.com/openapi/wiki/v1/get_addable_knowledge_base_list");
    assert.equal(init.headers["ima-openapi-apikey"], credentials.apiKey);
    assert.equal(init.redirect, "error");
    return success({ addable_knowledge_base_list: [{ id: "base", name: "产品手册" }], next_cursor: "2" });
  });
  assert.deepEqual(page, { items: [{ id: "base", title: "产品手册", type: 99 }], cursor: "2" });
});

test("ima reads note text through note OpenAPI using the linked notebook ID", async () => {
  const file = await runImaAction({
    ...credentials, action: "read", mediaId: "media-id", title: "试讲笔记", mediaType: 11,
  }, async (url, init) => {
    if (url.endsWith("/get_media_info")) return success({ media_type: 11, notebook_ext_info: { notebook_id: "note-id" } });
    assert.equal(url, "https://ima.qq.com/openapi/note/v1/get_doc_content");
    assert.deepEqual(JSON.parse(init.body), { note_id: "note-id", target_content_format: 0 });
    return success({ content: "客户问到部署版本。" });
  });
  assert.equal(file.name, "试讲笔记.txt");
  assert.equal(Buffer.from(file.bytes).toString(), "客户问到部署版本。");
});

test("ima permits signed COS downloads without forwarding API credentials", async () => {
  const file = await runImaAction({
    ...credentials, action: "read", mediaId: "media-id", title: "产品手册.pdf", mediaType: 1,
  }, async (url, init) => {
    if (url.endsWith("/get_media_info")) return success({ media_type: 1, url_info: {
      url: "https://bucket-123.cos.ap-guangzhou.myqcloud.com/file",
      headers: { "X-Cos-Test": "signed", Host: "example.com" },
    } });
    assert.equal(url, "https://bucket-123.cos.ap-guangzhou.myqcloud.com/file");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.get("x-cos-test"), "signed");
    assert.equal(init.headers.get("host"), null);
    assert.equal(init.headers.get("ima-openapi-apikey"), null);
    return new Response("%PDF-synthetic");
  });
  assert.equal(file.name, "产品手册.pdf");
  assert.equal(Buffer.from(file.bytes).toString(), "%PDF-synthetic");
});

test("ima refuses arbitrary media addresses and reports provider permission errors", async () => {
  const input = { ...credentials, action: "read", mediaId: "media-id", title: "手册", mediaType: 1 };
  await assert.rejects(runImaAction(input, async (url) => {
    assert.equal(url, "https://ima.qq.com/openapi/wiki/v1/get_media_info");
    return success({ media_type: 1, url_info: { url: "https://example.com/private" } });
  }), /无法安全访问/);
  await assert.rejects(runImaAction(input, async () => Response.json({ retcode: 220030 })), /220030/);
});
