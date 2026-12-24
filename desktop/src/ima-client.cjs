const ORIGIN = "https://ima.qq.com";
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const FORMATS = new Map([
  [1, "pdf"], [3, "docx"], [4, "pptx"], [5, "xlsx"], [7, "md"], [13, "txt"],
]);
const SUPPORTED_EXTENSIONS = new Set(["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "md", "markdown", "txt"]);

function boundedString(value, max = 512) {
  return typeof value === "string" && value.length <= max ? value.trim() : "";
}

async function readBounded(response, maxBytes) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("ima 资料超过允许的大小");
  }
  const buffers = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error("ima 资料超过允许的大小");
    buffers.push(chunk);
  }
  return Buffer.concat(buffers, size);
}

async function request(client, credentials, namespace, action, body) {
  const response = await client(`${ORIGIN}/openapi/${namespace}/v1/${action}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "ima-openapi-clientid": credentials.clientId,
      "ima-openapi-apikey": credentials.apiKey,
    },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify(body),
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("ima 授权无效，或当前凭证无权读取所选资料");
  }
  if (response.status === 429) throw new Error("ima 请求过于频繁，请稍后重试");
  if (!response.ok) throw new Error(`ima 服务暂时不可用（HTTP ${response.status}）`);
  const result = JSON.parse((await readBounded(response, MAX_JSON_BYTES)).toString("utf8"));
  if (!result || typeof result !== "object") throw new Error("ima 返回了无法识别的响应");
  const code = Number(result.code || result.retcode || 0);
  if (code) throw new Error(`ima 拒绝读取（${code}）。请检查授权范围和资料权限`);
  return result.data ?? {};
}

function listPage(data, rows, normalize) {
  const items = (Array.isArray(rows) ? rows : []).map(normalize).filter((row) => row.id && row.title);
  return { items, cursor: data.is_end ? "" : boundedString(data.next_cursor) };
}

function fileName(title, extension, preserveExtension = true) {
  const cleaned = boundedString(title, 500).replace(/[\x00-\x1f\\/:*?"<>|]/g, "_").trim().slice(0, 140) || "ima 资料";
  const suffix = cleaned.split(".").at(-1)?.toLowerCase();
  return preserveExtension && suffix && SUPPORTED_EXTENSIONS.has(suffix) ? cleaned : `${cleaned}.${extension}`;
}

function cosUrl(value) {
  const url = new URL(value);
  const allowed = /^(?:[a-z0-9-]+\.)+myqcloud\.com$/i.test(url.hostname)
    && /\.(?:cos[.-]|file\.myqcloud\.com$)/i.test(url.hostname);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !allowed) {
    throw new Error("ima 原文件地址无法安全访问，请从 ima 导出后上传");
  }
  return url;
}

async function readFile(client, credentials, input) {
  const mediaId = boundedString(input.mediaId);
  if (!mediaId) throw new Error("请选择一份 ima 资料");
  const data = await request(client, credentials, "wiki", "get_media_info", { media_id: mediaId });
  const type = Number(data.media_type || input.mediaType || 0);
  if (type === 11) {
    const noteId = boundedString(data.notebook_ext_info?.notebook_id);
    if (!noteId) throw new Error("ima 未提供笔记正文，请检查访问权限");
    const note = await request(client, credentials, "note", "get_doc_content", { note_id: noteId, target_content_format: 0 });
    if (typeof note.content !== "string" || !note.content.trim()) throw new Error("这条 ima 笔记没有可导入的正文");
    return { name: fileName(input.title, "txt", false), bytes: new Uint8Array(Buffer.from(note.content, "utf8")) };
  }
  const extension = FORMATS.get(type);
  if (!extension) throw new Error("此类型暂不支持自动导入，可从 ima 导出文件后上传");
  if (!data.url_info?.url) throw new Error("ima 未开放此资料的原文件下载");
  const location = cosUrl(data.url_info.url);
  const downloadHeaders = new Headers();
  for (const [name, value] of Object.entries(data.url_info.headers ?? {})) {
    const lower = name.toLowerCase();
    if ((lower === "authorization" || lower.startsWith("x-cos-")) && typeof value === "string") {
      downloadHeaders.set(name, value);
    }
  }
  const response = await client(location.href, {
    headers: downloadHeaders, redirect: "error", signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error("ima 原文件下载失败，请检查文件权限或重试");
  return { name: fileName(input.title, extension), bytes: new Uint8Array(await readBounded(response, MAX_FILE_BYTES)) };
}

async function runImaAction(input, client = fetch) {
  if (!input || typeof input !== "object") throw new Error("无效的 ima 操作");
  const credentials = {
    clientId: boundedString(input.clientId),
    apiKey: boundedString(input.apiKey),
  };
  if (Object.values(credentials).some((value) => !value || !/^[!-~]+$/.test(value))) {
    throw new Error("请填写 ima 提供的 Client ID 和 API Key");
  }
  const cursor = boundedString(input.cursor);
  if (input.action === "libraries") {
    const query = boundedString(input.query, 150);
    const result = query
      ? await request(client, credentials, "wiki", "search_knowledge_base", { query, cursor, limit: 20 })
      : await request(client, credentials, "wiki", "get_addable_knowledge_base_list", { cursor, limit: 50 });
    return listPage(result, query ? result.info_list : result.addable_knowledge_base_list, (row) => ({
      id: boundedString(row?.id), title: boundedString(row?.name, 500), type: 99,
    }));
  }
  if (input.action === "entries") {
    const libraryId = boundedString(input.libraryId);
    if (!libraryId) throw new Error("请先选择 ima 知识库");
    const folderId = boundedString(input.folderId);
    const result = await request(client, credentials, "wiki", "get_knowledge_list", {
      knowledge_base_id: libraryId, ...(folderId ? { folder_id: folderId } : {}), cursor, limit: 50,
    });
    return listPage(result, result.knowledge_list, (row) => ({
      id: boundedString(row?.media_id || row?.folder_id),
      title: boundedString(row?.title || row?.name, 500),
      type: Number(row?.media_type ?? (row?.folder_id ? 99 : 0)),
    }));
  }
  if (input.action === "read") return readFile(client, credentials, input);
  throw new Error("无效的 ima 操作");
}

module.exports = { runImaAction };
