/* Shared protocol utilities, also exercised by Node's built-in test runner. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ChatCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function normalizeBase(input) {
    const raw = String(input || "").trim();
    if (!raw) throw new Error("请填写 API 地址");
    let url;
    try { url = new URL(raw); } catch (_) { throw new Error("地址格式不正确，请包含 https:// 或 http://"); }
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("仅支持 HTTP 或 HTTPS 地址");
    if (url.username || url.password) throw new Error("请勿在地址中包含用户名或密码");
    if (url.search || url.hash) throw new Error("API 地址不能包含查询参数或 # 片段");
    let path = url.pathname.replace(/\/+$/, "");
    path = path.replace(/\/(chat\/completions|responses|models)$/, "");
    if (!path) path = "/v1";
    return url.origin + path;
  }
  function endpoint(base, resource) { return normalizeBase(base) + "/" + resource; }
  function parseModels(body) {
    let data;
    try { data = JSON.parse(body); } catch (_) { throw new Error("模型接口未返回 JSON，请检查 API 地址"); }
    const items = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : Array.isArray(data) ? data : null;
    if (!items) throw new Error("未找到模型列表，可手动填写模型 ID");
    return [...new Set(items.map(x => typeof x === "string" ? x : x && (x.id || x.name)).filter(x => typeof x === "string" && x.trim()))].sort((a, b) => a.localeCompare(b));
  }
  // Surface the provider's original necessary error text (JSON error.message or sanitized raw
  // body) while never echoing credentials, even when a proxy reflects the Authorization header.
  function safeErrorDetail(body, secret) {
    let detail = String(body ?? "");
    try {
      const value = JSON.parse(detail);
      detail = value?.error?.message || value?.message || detail;
    } catch (_) { /* Non-JSON proxy responses are shown as sanitized text, never HTML. */ }
    let text = String(detail ?? "");
    const key = typeof secret === "string" ? secret.trim() : "";
    if (key.length >= 4) text = text.split(key).join("[已隐藏凭据]");
    return text
      .replace(/data:[\w.+/-]+;base64,[A-Za-z0-9+/=]+/gi, "[已隐藏附件数据]")
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [已隐藏凭据]")
      .replace(/\b(?:sk|pk|api|token|key)[-_][A-Za-z0-9._~+/=-]{4,}/gi, "[已隐藏凭据]")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500);
  }
  function errorMessage(status, body, secret) {
    const labels = { 400: "请求参数不被支持，请检查模型或关闭自定义参数", 401: "API Key 无效或已过期", 403: "没有访问权限，请检查密钥和服务商权限", 404: "接口或模型不存在，请检查地址和模型 ID", 408: "服务商请求超时", 429: "请求过于频繁或额度不足", 500: "服务商内部错误", 502: "上游服务暂时不可用", 503: "服务暂时不可用" };
    if (status >= 300 && status < 400) return "接口返回重定向，请在设置中填写最终 API 地址（为保护密钥，未自动跳转）";
    const detail = safeErrorDetail(body, secret);
    return (labels[status] || "请求失败（HTTP " + status + "）") + (detail ? "｜服务商原文：" + detail : "");
  }
  function contentText(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(x => typeof x === "string" ? x : x.text || "").join("");
    return "";
  }

  // Only a real server-reported usage object is accepted; missing or invalid fields stay null
  // so the UI reports "unavailable" rather than a fabricated number.
  function usageNumber(value) {
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1e12) return value;
    if (typeof value === "string" && /^[0-9]{1,12}$/.test(value.trim())) {
      const n = Number(value.trim());
      if (Number.isInteger(n) && n >= 0 && n <= 1e12) return n;
    }
    return null;
  }
  function parseUsage(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const input = usageNumber(raw.prompt_tokens ?? raw.input_tokens);
    const output = usageNumber(raw.completion_tokens ?? raw.output_tokens);
    const total = usageNumber(raw.total_tokens);
    if (input === null && output === null && total === null) return null;
    return { input, output, total };
  }

  // A selected protocol is tried only against the current source; it never reroutes credentials.
  function searchMode(value) { return value === true || value === "qwen" ? "qwen" : value === "gpt" ? "gpt" : ""; }
  function requestResource(settings, mode, attachments) {
    if (mode === "gpt" || (!mode && attachments?.length && /^gpt[-.]/i.test(settings.model || ""))) return "responses";
    return "chat/completions";
  }
  const MAX_ATTACHMENTS = 4;
  const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
  const MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
  const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
  function attachmentKind(name, mime = "") {
    if (/^(video|audio)\//i.test(mime)) return "";
    if (/\.pdf$/i.test(name)) return "pdf";
    if (/\.(png|jpe?g|webp)$/i.test(name)) return "image";
    if (/\.(txt|md|json|csv|log|xml|ya?ml|js|ts|py|java|c|cpp|h|html|css)$/i.test(name)) return "text";
    return "";
  }
  function imageMime(name) { return /\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg"; }
  function cleanAttachment(a) {
    if (!a || typeof a.name !== "string") return null;
    const name = a.name.replace(/[\u0000-\u001f\u007f]/g, "");
    const kind = attachmentKind(name, a.mime);
    const size = a.size;
    if (name.length > 255 || !kind || !Number.isInteger(size) || size < 1 || size > MAX_ATTACHMENT_BYTES) return null;
    if (kind === "text") return size <= MAX_TEXT_ATTACHMENT_BYTES && typeof a.text === "string" && !a.text.includes("\u0000") && a.text.length <= size ? { name, kind, size, text: a.text } : null;
    const mime = kind === "pdf" ? "application/pdf" : imageMime(name);
    if (kind === "image" && !IMAGE_TYPES.has(mime)) return null;
    if (typeof a.data !== "string" || !a.data.startsWith("data:" + mime + ";base64,")) return null;
    const b64 = a.data.slice(a.data.indexOf(",") + 1);
    if (b64.length !== Math.ceil(size / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length * 3 / 4 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0) !== size) return null;
    const header = atob(b64.slice(0, 16));
    const matches = mime === "application/pdf" ? header.startsWith("%PDF-") : mime === "image/png" ? header.startsWith("\x89PNG\r\n\x1a\n") : mime === "image/jpeg" ? header.startsWith("\xff\xd8\xff") : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP";
    return matches ? { name, kind, size, data: a.data } : null;
  }

  // ---- Image editing: pure geometry + copy-only rendering (originals are never modified) ----
  const MAX_IMAGE_EDGE = 2400;
  const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function imageFullCrop(width, height) { return { x: 0, y: 0, w: width, h: height }; }
  function imageCropFromRect(rect, width, height, minSize = 8) {
    if (!rect || !(width > 0 && height > 0)) return null;
    const min = Math.min(minSize, width, height);
    const w = clampNum(Number(rect.w) || 0, min, width);
    const h = clampNum(Number(rect.h) || 0, min, height);
    const x = clampNum(Number(rect.x) || 0, 0, width - w);
    const y = clampNum(Number(rect.y) || 0, 0, height - h);
    return { x, y, w, h };
  }
  function imageAspectCrop(width, height, aspect) {
    if (!(width > 0 && height > 0)) return null;
    const a = Number(aspect);
    if (!Number.isFinite(a) || a <= 0) return imageFullCrop(width, height);
    let w = width, h = width / a;
    if (h > height) { h = height; w = height * a; }
    return { x: (width - w) / 2, y: (height - h) / 2, w, h };
  }
  function imageMoveCrop(crop, dx, dy, width, height) {
    if (!crop) return null;
    return {
      ...crop,
      x: clampNum(crop.x + dx, 0, Math.max(0, width - crop.w)),
      y: clampNum(crop.y + dy, 0, Math.max(0, height - crop.h))
    };
  }
  function imageResizeCrop(start, corner, dx, dy, width, height, aspect = 0, minSize = 8) {
    if (!start || !/^[ns][ew]$/.test(corner || "")) return null;
    const min = Math.min(minSize, width, height);
    let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
    if (corner.includes("w")) left = clampNum(left + dx, 0, right - min);
    if (corner.includes("e")) right = clampNum(right + dx, left + min, width);
    if (corner.includes("n")) top = clampNum(top + dy, 0, bottom - min);
    if (corner.includes("s")) bottom = clampNum(bottom + dy, top + min, height);
    let w = right - left, h = bottom - top;
    const a = Number(aspect);
    if (Number.isFinite(a) && a > 0) {
      const horizontal = corner.includes("w") || corner.includes("e");
      if (horizontal) {
        h = w / a;
        if (corner.includes("n")) top = bottom - h; else bottom = top + h;
        if (top < 0 || bottom > height) { h = Math.min(height, width / a); w = h * a; top = corner.includes("n") ? height - h : 0; bottom = top + h; }
      } else {
        w = h * a;
        if (corner.includes("w")) left = right - w; else right = left + w;
        if (left < 0 || right > width) { w = Math.min(width, height * a); h = w / a; left = corner.includes("w") ? width - w : 0; right = left + w; }
      }
    }
    return imageCropFromRect({ x: left, y: top, w, h }, width, height, min);
  }
  function imageRectFromPoints(x1, y1, x2, y2, width, height, minSize = 8) {
    return imageCropFromRect({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }, width, height, minSize);
  }
  function imageOutputSize(crop, maxEdge = MAX_IMAGE_EDGE) {
    const w = Math.max(1, Math.round(crop.w)), h = Math.max(1, Math.round(crop.h));
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale };
  }
  // Draws the requested crop of the (optionally mirrored) source image onto a canvas.
  // Crop coordinates are in the flipped image's coordinate space, so the preview and output match.
  function drawImageTransform(ctx, img, width, height, transform) {
    const t = transform || {};
    const crop = t.crop || imageFullCrop(width, height);
    ctx.save();
    ctx.translate(crop.x ? -crop.x : 0, crop.y ? -crop.y : 0);
    ctx.translate(t.flipH ? width : 0, t.flipV ? height : 0);
    ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
    ctx.drawImage(img, 0, 0, width, height);
    ctx.restore();
  }
  function dataUrlInfo(dataUrl) {
    if (typeof dataUrl !== "string") return null;
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match) return null;
    const b64 = match[2];
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    const size = b64.length * 3 / 4 - pad;
    return { mime: match[1], size, b64 };
  }
  // Builds a fresh attachment from an encoded image; validated by cleanAttachment so the same
  // size/header/mime rules apply to edited copies as to picked originals.
  function buildImageAttachment(name, mime, dataUrl) {
    const info = dataUrlInfo(dataUrl);
    if (!info || info.mime !== mime || !Number.isInteger(info.size)) return null;
    const ext = mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
    const base = String(name || "编辑图片").replace(/\.(png|jpe?g|webp)$/i, "").replace(/-编辑$/, "");
    const out = { name: (base.slice(0, 250) + "-编辑" + ext), kind: "image", size: info.size, data: dataUrl, mime };
    return cleanAttachment(out);
  }
  async function renderEditedImage(attachment, transform, env = {}) {
    const clean = cleanAttachment(attachment);
    if (!clean || clean.kind !== "image") throw new Error("仅支持编辑图片附件");
    const loadImage = env.loadImage || (src => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("无法读取图片"));
      img.src = src;
    }));
    const makeCanvas = env.createCanvas || (() => document.createElement("canvas"));
    const img = await loadImage(clean.data);
    const width = Number(img.naturalWidth || img.width), height = Number(img.naturalHeight || img.height);
    if (!(width > 0 && height > 0 && width <= 8000 && height <= 8000)) throw new Error("图片尺寸不受支持");
    const crop = imageCropFromRect(transform?.crop || imageFullCrop(width, height), width, height, 1);
    const out = imageOutputSize(crop);
    const canvas = makeCanvas();
    canvas.width = out.width; canvas.height = out.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境不支持图片编辑");
    ctx.scale(out.scale, out.scale);
    drawImageTransform(ctx, img, width, height, { flipH: !!transform?.flipH, flipV: !!transform?.flipV, crop });
    const preferred = imageMime(clean.name);
    const qualities = preferred === "image/png" ? [undefined] : [0.9, 0.8, 0.65];
    let lastError = null;
    for (const quality of qualities) {
      const dataUrl = quality === undefined ? canvas.toDataURL(preferred) : canvas.toDataURL(preferred, quality);
      if (dataUrl.startsWith("data:" + preferred + ";base64,")) {
        const result = buildImageAttachment(clean.name, preferred, dataUrl);
        if (result) return result;
        lastError = new Error("编辑后图片超过 6 MB，请裁剪后再试");
      } else lastError = new Error("当前浏览器不支持导出该图片格式");
      // WebP/large PNG encoders may be unavailable: fall back to JPEG with a matching extension.
      if (preferred !== "image/jpeg") {
        const fallback = canvas.toDataURL("image/jpeg", 0.9);
        if (fallback.startsWith("data:image/jpeg;base64,")) {
          const result = buildImageAttachment(clean.name, "image/jpeg", fallback);
          if (result) return result;
          lastError = new Error("编辑后图片超过 6 MB，请裁剪后再试");
        }
      }
    }
    throw lastError || new Error("图片编辑失败");
  }

  const SEARCH_READ_TIMEOUT_MS = 180_000;    // Margin for slow search-capable responses.
  const SEARCH_STALL_THRESHOLD_MS = 200_000; // UI warning only after native read timeout + margin.
  function supportsWebSearch(settings) {
    if (!settings || typeof settings !== "object") return false;
    try { normalizeBase(settings.baseUrl); } catch (_) { return false; }
    return typeof settings.model === "string" && !!settings.model.trim();
  }

  function cleanSnippet(value, maxLen) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLen);
  }
  // Only a known structured source list is accepted; never assign citation numbers/indices.
  function parseSearchSources(searchInfo) {
    if (!searchInfo || typeof searchInfo !== "object" || Array.isArray(searchInfo)) return [];
    const results = searchInfo.search_results;
    if (!Array.isArray(results)) return [];
    const out = [];
    for (const item of results) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rawUrl = typeof item.url === "string" ? item.url.trim() : "";
      if (!rawUrl || rawUrl.length > 2048) continue;
      let url;
      try { url = new URL(rawUrl); } catch (_) { continue; }
      if (!["https:", "http:"].includes(url.protocol)) continue;
      const title = cleanSnippet(item.title, 200) || cleanSnippet(item.site_name ?? item.source, 80) || url.hostname;
      out.push({ title, url: url.href });
      if (out.length >= 10) break;
    }
    return out;
  }
  // Accepts an SSE event (with usage / search_info) or a bare usage object.
  // Chat Completions reports search count at usage.x_tools.search.count.
  function parseSearchEvidence(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const usage = raw.usage && typeof raw.usage === "object" && !Array.isArray(raw.usage) ? raw.usage : raw;
    const xTools = usage.x_tools;
    const count = xTools && typeof xTools === "object" && !Array.isArray(xTools) && xTools.search &&
      typeof xTools.search === "object" && !Array.isArray(xTools.search)
      ? usageNumber(xTools.search.count) : null;
    const sources = parseSearchSources(raw.search_info);
    if (count === null && !sources.length) return null;
    return { count, sources };
  }
  // Sanitizes a persisted assistant.search record on load; returns null when unverified.
  function sanitizeSearch(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const count = usageNumber(raw.count);
    const sources = parseSearchSources({ search_results: raw.sources });
    if ((count === null || count === 0) && !sources.length) return null;
    return { count: count && count > 0 ? count : null, sources };
  }

  const MAX_SSE_SEGMENT = 1024 * 1024; // 1MB guard for a residual line or a single event
  class SSEParser {
    constructor(onData, onDone = () => {}) {
      this.onData = onData;
      this.onDone = onDone;
      this.buffer = "";
      this.data = [];
      this.dataSize = 0;
      this.ended = false;
      this.skipLF = false; // remembers a CR at a chunk boundary so its CRLF partner is not a blank line
    }
    push(chunk) {
      if (this.ended) return;
      // Chunks arrive as already UTF-8 decoded strings; never re-decode bytes here.
      this.buffer += String(chunk ?? "");
      this.scan(false);
      if (this.buffer.length > MAX_SSE_SEGMENT) throw new Error("SSE 单行超过 1MB 上限，已停止解析");
    }
    scan(eof) {
      const buf = this.buffer;
      const len = buf.length;
      let i = 0;
      let start = 0;
      let skipLF = this.skipLF;
      while (i < len) {
        const code = buf.charCodeAt(i);
        if (skipLF) {
          skipLF = false;
          if (code === 10) { i += 1; start = i; continue; }
        }
        if (code === 13 || code === 10) {
          const line = buf.slice(start, i);
          i += 1;
          start = i;
          skipLF = code === 13;
          this.line(line);
          if (this.ended) { this.buffer = ""; this.skipLF = false; return; }
        } else i += 1;
      }
      this.skipLF = skipLF;
      this.buffer = buf.slice(start);
      if (eof && this.buffer) {
        const tail = this.buffer;
        this.buffer = "";
        this.line(tail);
      }
    }
    line(line) {
      if (!line) { this.dispatch(); return; }
      if (line.startsWith("data:")) {
        const part = line.slice(5).replace(/^ /, "");
        this.dataSize += part.length + (this.data.length ? 1 : 0);
        if (this.dataSize > MAX_SSE_SEGMENT) throw new Error("SSE 单个事件超过 1MB 上限，已停止解析");
        this.data.push(part);
      }
    }
    dispatch() {
      if (this.ended || !this.data.length) return;
      const value = this.data.join("\n");
      this.data = [];
      this.dataSize = 0;
      if (value.trim() === "[DONE]") {
        this.ended = true;
        this.buffer = "";
        this.skipLF = false;
        if (typeof this.onDone === "function") this.onDone();
        return;
      }
      if (typeof this.onData === "function") this.onData(value);
    }
    finish() {
      if (this.ended) return;
      this.scan(true);
      this.dispatch();
    }
  }

  function buildPayload(settings, messages, options) {
    if (!settings.model?.trim()) throw new Error("请先选择或填写一个模型");
    const history = [];
    const mode = searchMode(options?.webSearch);
    const attachments = options?.attachments || [];
    const responses = requestResource(settings, mode, attachments) === "responses";
    const recentUser = (messages || []).filter(m => m.role === "user").at(-1);
    (messages || []).forEach(m => {
      if (!["user", "assistant"].includes(m.role) || m.error) return;
      let text = typeof m.content === "string" ? m.content : contentText(m.content);
      if (m.attachmentNames?.length && m !== recentUser) text += "\n[上一轮附件：" + m.attachmentNames.join("、") + "；未附原文件]";
      if (m === recentUser && attachments.length) {
        const blocks = [];
        const textType = responses ? "input_text" : "text";
        if (text) blocks.push({ type: textType, text });
        for (const a of attachments) {
          if (a.kind === "image") blocks.push(responses ? { type: "input_image", image_url: a.data, detail: "auto" } : { type: "image_url", image_url: { url: a.data } });
          if (a.kind === "pdf") blocks.push(responses ? { type: "input_file", filename: a.name, file_data: a.data } : { type: "file", file: { filename: a.name, file_data: a.data } });
          if (a.kind === "text") blocks.push({ type: textType, text: "附件：" + a.name + "\n" + a.text });
        }
        history.push({ role: m.role, content: blocks });
      } else if (text) history.push({ role: m.role, content: text });
    });
    if (!responses && settings.systemPrompt?.trim()) history.unshift({ role: "system", content: settings.systemPrompt.trim() });
    const body = { model: settings.model.trim(), ...(responses ? { input: history, store: false } : { messages: history }), stream: settings.stream !== false };
    if (responses && settings.systemPrompt?.trim()) body.instructions = settings.systemPrompt.trim();
    // Best-effort usage reporting: only for streaming requests that have not opted out.
    if (body.stream && !responses && options?.includeUsage !== false) body.stream_options = { include_usage: true };
    if (mode === "gpt" && supportsWebSearch(settings)) body.tools = [{ type: "web_search" }];
    if (mode === "qwen" && supportsWebSearch(settings)) {
      body.enable_search = true;
      body.include_tool_usage = true;
      body.search_options = { forced_search: true, enable_source: true };
    }
    if (settings.customParams) {
      const temp = Number(settings.temperature);
      if (!Number.isFinite(temp) || temp < 0 || temp > 2) throw new Error("温度应在 0 到 2 之间");
      if (!responses) body.temperature = temp; // Reasoning models may reject sampling parameters.
      if (settings.maxTokens !== "" && settings.maxTokens != null) {
        const max = Number(settings.maxTokens);
        if (!Number.isInteger(max) || max < 1 || max > 1048576) throw new Error("最大输出应为 1 到 1048576 的整数");
        body[responses ? "max_output_tokens" : "max_tokens"] = max;
      }
    }
    return body;
  }

  // Pure-logic progressive text reveal. Stores the received total string; advance(now)
  // returns the currently visible prefix without splitting UTF-16 surrogate pairs.
  class RevealBuffer {
    constructor(options) {
      const opts = typeof options === "number" ? { charsPerSecond: options } : (options || {});
      const cps = Number(opts.charsPerSecond);
      this.charsPerSecond = Number.isFinite(cps) && cps > 0 ? cps : 120;
      const catchUp = Number(opts.maxCatchUpMs);
      this.maxCatchUpMs = Number.isFinite(catchUp) && catchUp > 0 ? catchUp : 2000;
      this.total = "";
      this.shown = 0;
      this.credit = 0;
      this.lastNow = null;
      this.netDone = false;
      this.flushed = false;
      this.catchUpDeadline = null;
      this.catchUpRate = 0;
    }
    get backlog() { return Math.max(0, this.total.length - this.shown); }
    get done() { return this.flushed || (this.netDone && this.backlog === 0); }
    visible() { return this.total.slice(0, this.shown); }
    append(text) {
      if (text == null || text === "") return this.visible();
      this.total += String(text);
      if (this.flushed) this.shown = this.total.length;
      return this.visible();
    }
    // Network finished: keep pacing the remaining backlog instead of dumping it at once.
    finish() { this.netDone = true; return this.visible(); }
    // Immediately reveal everything and stop animating (used on stop / chat switch).
    flush() {
      this.flushed = true;
      this.shown = this.total.length;
      this.credit = 0;
      this.catchUpDeadline = null;
      return this.visible();
    }
    stop() { return this.flush(); }
    align(pos) {
      if (pos > 0 && pos < this.total.length) {
        const c = this.total.charCodeAt(pos - 1);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = this.total.charCodeAt(pos);
          if (next >= 0xdc00 && next <= 0xdfff) return pos - 1;
        }
      }
      return pos;
    }
    advance(now) {
      if (this.flushed) return this.visible();
      const t = Number.isFinite(now) ? now : Date.now();
      if (this.lastNow === null) { this.lastNow = t; return this.visible(); }
      const dt = Math.max(0, t - this.lastNow);
      this.lastNow = t;
      const backlog = this.backlog;
      if (backlog > 0) {
        const baseRate = this.charsPerSecond / 1000;
        let rate = baseRate;
        if (backlog > baseRate * this.maxCatchUpMs) {
          if (this.catchUpDeadline === null || t >= this.catchUpDeadline) {
            this.catchUpDeadline = t + this.maxCatchUpMs;
            this.catchUpRate = Math.max(baseRate, backlog / this.maxCatchUpMs);
          }
          rate = this.catchUpRate;
        } else {
          this.catchUpDeadline = null;
        }
        this.credit += rate * dt;
        const step = Math.floor(this.credit);
        if (step > 0) {
          const aligned = this.align(Math.min(this.total.length, this.shown + step));
          this.credit = Math.max(0, this.credit - (aligned - this.shown));
          this.shown = aligned;
        }
      } else {
        this.credit = 0;
        this.catchUpDeadline = null;
      }
      return this.visible();
    }
  }

  return {
    normalizeBase, endpoint, parseModels, errorMessage, safeErrorDetail, contentText,
    SSEParser, buildPayload, RevealBuffer, parseUsage,
    supportsWebSearch, SEARCH_READ_TIMEOUT_MS, SEARCH_STALL_THRESHOLD_MS,
    parseSearchEvidence, sanitizeSearch, searchMode, requestResource, attachmentKind, imageMime,
    cleanAttachment, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_TEXT_ATTACHMENT_BYTES,
    MAX_IMAGE_EDGE, imageFullCrop, imageCropFromRect, imageAspectCrop, imageMoveCrop,
    imageResizeCrop, imageRectFromPoints, imageOutputSize, drawImageTransform,
    dataUrlInfo, buildImageAttachment, renderEditedImage
  };
});
