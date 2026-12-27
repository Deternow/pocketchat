(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const C = ChatCore;
  const native = window.Android;
  const STATE_VERSION = 2;
  const MAX_NAME = 80;
  const defaults = { baseUrl: "https://api.openai.com/v1", apiKey: "", model: "", models: [], modelsBase: "", modelFilterMode: "all", selectedModels: [], systemPrompt: "", stream: true, customParams: false, temperature: "0.7", maxTokens: "", theme: "system", selectedProviderId: null };
  let storageBlocked = false;
  let state = freshState();
  try {
    const raw = native ? native.loadState() : localStorage.getItem("pocketchat-preview");
    if (raw) {
      const loaded = JSON.parse(raw);
      if (loaded.storageError) storageBlocked = true;
      else {
        // Browser preview: strip every secret before it can enter state or be rewritten.
        if (!native) {
          if (loaded.settings && typeof loaded.settings === "object") loaded.settings.apiKey = "";
          if (Array.isArray(loaded.providers)) loaded.providers.forEach(p => { if (p && typeof p === "object") p.apiKey = ""; });
          localStorage.setItem("pocketchat-preview", JSON.stringify(loaded));
        }
        state = migrateState(loaded);
      }
    }
  } catch (_) { storageBlocked = true; }
  ensureProviders();

  function freshState() {
    return { version: STATE_VERSION, settings: { ...defaults }, providers: [], chats: [], activeId: null };
  }
  function sanitizeName(name) {
    return typeof name === "string" ? name.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_NAME) : "";
  }
  function cleanModelList(list) {
    return Array.isArray(list) ? [...new Set(list.filter(m => typeof m === "string" && m.trim()))] : [];
  }
  function defaultProvider(index = 1, baseUrl = defaults.baseUrl) {
    return { id: uid(), name: "来源 " + index, baseUrl, apiKey: "", model: "", models: [], modelsBase: "", modelFilterMode: "all", selectedModels: [], usageEnabled: true };
  }
  function normalizeProvider(p, index) {
    const out = {
      id: typeof p?.id === "string" && p.id ? p.id : uid(),
      name: sanitizeName(p?.name) || ("来源 " + (index + 1)),
      baseUrl: typeof p?.baseUrl === "string" ? p.baseUrl : defaults.baseUrl,
      apiKey: typeof p?.apiKey === "string" ? p.apiKey : "",
      model: typeof p?.model === "string" ? p.model.trim() : "",
      models: Array.isArray(p?.models) ? p.models.filter(m => typeof m === "string" && m.trim()) : [],
      modelsBase: typeof p?.modelsBase === "string" ? p.modelsBase : "",
      modelFilterMode: p?.modelFilterMode === "selected" ? "selected" : "all",
      selectedModels: cleanModelList(p?.selectedModels),
      usageEnabled: p?.usageEnabled !== false
    };
    try { out.baseUrl = C.normalizeBase(out.baseUrl); } catch (_) { out.baseUrl = defaults.baseUrl; }
    return out;
  }
  function migrateState(loaded) {
    let providers;
    if (Array.isArray(loaded.providers) && loaded.providers.length) {
      providers = loaded.providers.map(normalizeProvider);
    } else if (loaded.settings) {
      const s = loaded.settings;
      // Version 1 migration: preserve the old key and all history in a single named source.
      providers = [normalizeProvider({
        id: typeof s.providerId === "string" && s.providerId ? s.providerId : uid(),
        name: s.providerName || "来源 1",
        baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model,
        models: s.models, modelsBase: s.modelsBase
      }, 0)];
    } else {
      providers = [defaultProvider()];
    }
    const seen = new Set();
    providers = providers.map(p => {
      if (seen.has(p.id)) p.id = uid();
      seen.add(p.id);
      return p;
    });
    const s = loaded.settings || {};
    const settings = {
      ...defaults,
      baseUrl: typeof s.baseUrl === "string" ? s.baseUrl : defaults.baseUrl,
      apiKey: typeof s.apiKey === "string" ? s.apiKey : "",
      model: typeof s.model === "string" ? s.model : "",
      models: Array.isArray(s.models) ? s.models.filter(m => typeof m === "string") : [],
      modelsBase: typeof s.modelsBase === "string" ? s.modelsBase : "",
      modelFilterMode: s.modelFilterMode === "selected" ? "selected" : "all",
      selectedModels: cleanModelList(s.selectedModels),
      systemPrompt: typeof s.systemPrompt === "string" ? s.systemPrompt : "",
      stream: s.stream !== false,
      customParams: !!s.customParams,
      temperature: typeof s.temperature === "string" ? s.temperature : defaults.temperature,
      maxTokens: s.maxTokens == null ? "" : String(s.maxTokens),
      theme: ["system", "light", "dark"].includes(s.theme) ? s.theme : "system",
      selectedProviderId: typeof s.selectedProviderId === "string" ? s.selectedProviderId : null
    };
    if (!providers.some(p => p.id === settings.selectedProviderId)) settings.selectedProviderId = providers[0].id;
    const chats = (Array.isArray(loaded.chats) ? loaded.chats : [])
      .filter(c => c && typeof c.id === "string" && typeof c.title === "string" && Array.isArray(c.messages))
      .map(c => {
        // Legacy text, reasoning and errors are preserved; removed media/attachment/file fields are dropped.
        const messages = c.messages
          .filter(m => m && typeof m === "object" && typeof m.role === "string")
          .map(m => {
            const text = typeof m.content === "string" ? m.content : C.contentText(m.content);
            const clean = {
              id: typeof m.id === "string" ? m.id : uid(),
              role: m.role,
              content: text
            };
            if (typeof m.model === "string" && m.model) clean.model = m.model;
            if (typeof m.reasoning === "string" && m.reasoning) clean.reasoning = m.reasoning;
            if (typeof m.error === "string" && m.error) clean.error = m.error.slice(0, 1000);
            if (m.interrupted) clean.interrupted = true;
            if (m.pending) clean.interrupted = true;
            if (m.role === "user" && C.searchMode(m.webSearch)) clean.webSearch = m.webSearch;
            if (m.role === "user" && Array.isArray(m.attachmentNames)) {
              const names = m.attachmentNames.slice(0, C.MAX_ATTACHMENTS).filter(n => typeof n === "string" && C.attachmentKind(n)).map(n => n.slice(0, 255));
              if (names.length) clean.attachmentNames = names;
            }
            const search = m.role === "assistant" ? C.sanitizeSearch(m.search) : null;
            if (search) clean.search = search;
            const usage = C.parseUsage(m.usage);
            if (usage) clean.usage = usage;
            return clean;
          });
        const out = {
          id: c.id, title: c.title,
          createdAt: Number.isFinite(c.createdAt) ? c.createdAt : Date.now(),
          updatedAt: Number.isFinite(c.updatedAt) ? c.updatedAt : Date.now(),
          messages,
          providerId: loaded.version === 1 ? providers[0].id : (typeof c.providerId === "string" ? c.providerId : null),
          model: loaded.version === 1 ? settings.model : (typeof c.model === "string" ? c.model : "")
        };
        return out;
      });
    const activeId = chats.some(c => c.id === loaded.activeId) ? loaded.activeId : null;
    return { version: STATE_VERSION, settings, providers, chats, activeId };
  }
  function ensureProviders() {
    if (!Array.isArray(state.providers)) state.providers = [];
    state.providers = state.providers.map(normalizeProvider);
    const seen = new Set();
    state.providers = state.providers.filter(p => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
    if (!state.providers.length) state.providers.push(defaultProvider());
    if (!state.providers.some(p => p.id === state.settings.selectedProviderId)) state.settings.selectedProviderId = state.providers[0].id;
    mirrorSettings();
  }
  function selectedProvider() {
    return state.providers.find(p => p.id === state.settings.selectedProviderId) || state.providers[0] || null;
  }
  function providerForChat(chat) {
    if (!chat) return selectedProvider();
    return state.providers.find(p => p.id === chat.providerId) || null;
  }
  function mirrorSettings() {
    const p = selectedProvider();
    if (!p) return;
    Object.assign(state.settings, {
      baseUrl: p.baseUrl, apiKey: native ? p.apiKey : "", model: p.model,
      models: [...p.models], modelsBase: p.modelsBase,
      modelFilterMode: p.modelFilterMode === "selected" ? "selected" : "all",
      selectedModels: [...p.selectedModels], selectedProviderId: p.id
    });
  }
  function effectiveConfig(chat) {
    const p = providerForChat(chat);
    if (!p) return null;
    return {
      ...state.settings,
      providerId: p.id,
      baseUrl: p.baseUrl, apiKey: p.apiKey,
      model: chat?.model || p.model,
      models: [...p.models], modelsBase: p.modelsBase,
      modelFilterMode: p.modelFilterMode === "selected" ? "selected" : "all",
      selectedModels: [...p.selectedModels],
      usageEnabled: p.usageEnabled !== false
    };
  }

  const requests = new Map();  // native request id -> event callback (request-scoped)
  const runs = new Map();      // chatId -> run (network + progressive reveal, one per chat)
  const drafts = new Map();    // chatId (or NEW_DRAFT_KEY) -> { text }
  const NEW_DRAFT_KEY = "__new__";
  let draftProviders = [];     // transactional copy of state.providers while settings dialog is open
  let draftSelectedId = null;
  let fetchToken = null;       // { controller, providerId, base, auth }
  let settingsReturnFocus = null;
  let settingsReturnChatId = null;
  let settingsTouchedModels = null;
  let confirmCallback = null;
  let confirmReturnFocus = null;
  let toastTimer;
  let streamFollow = true;
  let restoreDraftKey = null;
  let webSearchArmed = ""; // One choice in the active conversation; not a global setting.
  const sentAttachments = new Map(); // Most recent attachment turn per chat, memory only.
  let pickingAttachments = null;
  let imageEditor = null;
  const icon = name => '<i data-lucide="' + name + '"></i>';
  const esc = text => String(text ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function uid() { return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2); }
  const icons = () => window.lucide?.createIcons();
  const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function") ? performance.now() : Date.now();
  const hostOf = base => { try { return new URL(base).host; } catch (_) { return base || ""; } };
  function toast(message) { $("toast").textContent = message; $("toast").classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("show"), 4200); }
  function askConfirm(message, onConfirm) {
    confirmReturnFocus = document.activeElement;
    confirmCallback = onConfirm;
    $("confirmMessage").textContent = message;
    $("confirmBackdrop").classList.add("show");
    $("confirmBackdrop").setAttribute("aria-hidden", "false");
    $("confirmCancel").focus();
  }
  function closeConfirm() {
    if (!confirmCallback) return;
    confirmCallback = null;
    $("confirmBackdrop").classList.remove("show");
    $("confirmBackdrop").setAttribute("aria-hidden", "true");
    confirmReturnFocus?.focus?.();
  }
  function snapshot() {
    if (storageBlocked) return;
    try {
      if (native) native.saveState(JSON.stringify(state));
      else {
        // The browser preview never persists any API key; Android uses encrypted native storage.
        const safe = {
          ...state,
          settings: { ...state.settings, apiKey: "" },
          providers: (state.providers || []).map(p => ({ ...p, apiKey: "" }))
        };
        localStorage.setItem("pocketchat-preview", JSON.stringify(safe));
      }
    } catch (_) { toast("保存失败：请检查设备存储空间"); }
  }
  window.onNativePersist = snapshot;
  function activeChat() { return state.chats.find(c => c.id === state.activeId); }
  function ensureChat() {
    let chat = activeChat();
    if (!chat) {
      const p = selectedProvider();
      chat = { id: uid(), title: "新对话", createdAt: Date.now(), updatedAt: Date.now(), messages: [], providerId: p?.id || null, model: p?.model || "" };
      state.chats.unshift(chat); state.activeId = chat.id;
    }
    return chat;
  }
  function activeRun() { return runs.get(state.activeId) || null; }
  function currentGeneration() { const run = activeRun(); return run && !run.netDone ? run : null; }
  function draftKey(id = state.activeId) { return id || NEW_DRAFT_KEY; }
  function getDraft(key = draftKey()) {
    let d = drafts.get(key);
    if (!d) { d = { text: "" }; drafts.set(key, d); }
    return d;
  }
  function currentDraft() { return getDraft(); }
  function saveComposerDraft() { currentDraft().text = $("messageInput").value; }
  function loadComposerDraft() { $("messageInput").value = currentDraft().text; resizeComposer(); renderAttachmentDraft(); }
  function renderAttachmentDraft() {
    const list = currentDraft().files || [];
    $("attachmentDraft").innerHTML = list.map((a, i) => {
      const edit = a.kind === "image" ? '<button type="button" class="attachment-edit" data-edit-attachment="' + i + '" title="编辑图片：翻转、裁剪" aria-label="编辑图片 ' + esc(a.name) + '">' + icon("sliders-horizontal") + "</button>" : "";
      return '<span class="attachment-chip">' + edit + '<button type="button" data-remove-attachment="' + i + '" title="移除附件">' + esc(a.name) + ' ×</button></span>';
    }).join("");
    icons();
  }
  function maybeAutoEditImage(draft, added, mode, autoEdit) {
    if (!autoEdit || added.length !== 1 || added[0].kind !== "image") return;
    if (mode === "screenshot" || (draft.files || []).length === 1) openImageEditor(draft, draft.files.indexOf(added[0]));
  }
  function addPickedFiles(draft, files, mode, autoEdit) {
    const list = draft.files ||= [];
    const added = [];
    let refused = false;
    for (const item of files || []) {
      const a = C.cleanAttachment(item);
      if (!a || list.length >= C.MAX_ATTACHMENTS || list.reduce((n, f) => n + f.size, a.size) > C.MAX_ATTACHMENT_BYTES) { refused = true; continue; }
      list.push(a); added.push(a);
    }
    if (refused) toast("部分附件未添加：仅支持图片、PDF 或 UTF-8 文本；最多 4 个、合计 6 MB，文本单个最多 128 KB");
    if (draft === currentDraft()) renderAttachmentDraft();
    if (added.length) {
      maybeAutoEditImage(draft, added, mode, autoEdit);
      if (!autoEdit && added.some(a => a.kind === "image")) toast("已添加图片；点击附件上的编辑图标可预览、翻转或裁剪（原图不变）");
    }
    return added;
  }
  function setAttachmentOptions(open) {
    $("attachmentOptions").hidden = !open;
    $("pickAttachments").setAttribute("aria-expanded", String(open));
  }
  function pickAttachments(mode) {
    if (pickingAttachments) return;
    setAttachmentOptions(false);
    // "截图" is a saved-screenshot picker shortcut, reusing the native photos mode;
    // it never requests live screen capture.
    if (!native?.pickAttachments) { $(({ camera: "cameraInput", screenshot: "screenshotInput", photos: "photoInput", files: "attachmentInput" })[mode]).click(); return; }
    const id = uid();
    pickingAttachments = { id, draft: currentDraft(), entries: [], mode };
    try { native.pickAttachments(id, mode === "screenshot" ? "photos" : mode); } catch (_) { pickingAttachments = null; toast("无法打开附件来源"); }
  }
  async function handleBrowserFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    const draft = currentDraft();
    const mode = ({ cameraInput: "camera", screenshotInput: "screenshot", photoInput: "photos", attachmentInput: "files" })[event.target.id] || "files";
    const autoEdit = files.length === 1;
    for (const file of files.slice(0, C.MAX_ATTACHMENTS)) {
      const kind = C.attachmentKind(file.name, file.type);
      const wantsPhoto = event.target.id !== "attachmentInput";
      if (!kind || wantsPhoto !== (kind === "image") || !file.size || file.size > (kind === "text" ? C.MAX_TEXT_ATTACHMENT_BYTES : C.MAX_ATTACHMENT_BYTES)) { addPickedFiles(draft, [null], mode, autoEdit); continue; }
      try {
        const raw = await new Promise((resolve, reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsArrayBuffer(file);
        });
        const entry = { name: file.name, size: file.size, mime: file.type };
        if (kind === "text") entry.text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
        else {
          const bytes = new Uint8Array(raw);
          let binary = "";
          for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          entry.data = "data:" + (kind === "pdf" ? "application/pdf" : C.imageMime(file.name)) + ";base64," + btoa(binary);
        }
        addPickedFiles(draft, [entry], mode, autoEdit);
      } catch (_) { toast("无法读取附件，请检查文件格式和编码"); }
    }
    if (files.length > C.MAX_ATTACHMENTS) toast("最多添加 4 个附件");
  }

  // ---- Copy-only image editor: preview, horizontal/vertical flip, drag crop ----
  function openImageEditor(draft, index) {
    const attachment = draft?.files?.[index];
    if (!attachment || attachment.kind !== "image" || typeof Image !== "function") return;
    const img = new Image();
    img.onload = () => {
      if (![...drafts.values()].includes(draft) || draft.files?.[index] !== attachment) return;
      const width = img.naturalWidth || img.width, height = img.naturalHeight || img.height;
      if (!(width > 0 && height > 0 && width <= 8000 && height <= 8000)) { toast("无法预览此图片：尺寸不受支持"); return; }
      imageEditor = {
        draft, index, original: attachment, img, width, height, scale: 1, aspectKey: "original", aspect: 0,
        transform: { flipH: false, flipV: false, crop: C.imageFullCrop(width, height) },
        drag: null, applying: false, returnFocus: document.activeElement
      };
      $("imageEditorBackdrop").classList.add("show");
      $("imageEditorBackdrop").setAttribute("aria-hidden", "false");
      renderImageEditor();
      $("imageEditorClose").focus();
    };
    img.onerror = () => toast("无法预览此图片，请重新选择");
    img.src = attachment.data;
  }
  function closeImageEditor() {
    if (!imageEditor) return;
    const focus = imageEditor.returnFocus;
    imageEditor = null;
    $("imageEditorBackdrop").classList.remove("show");
    $("imageEditorBackdrop").setAttribute("aria-hidden", "true");
    focus?.focus?.();
  }
  function renderImageEditor() {
    const ed = imageEditor;
    if (!ed) return;
    const maxW = Math.max(120, Math.min(window.innerWidth || 380, 380) - 48);
    const maxH = Math.max(120, Math.min(window.innerHeight || 640, 640) * 0.45);
    ed.scale = Math.min(1, maxW / ed.width, maxH / ed.height);
    const canvas = $("imageEditorCanvas");
    canvas.width = Math.max(1, Math.round(ed.width * ed.scale));
    canvas.height = Math.max(1, Math.round(ed.height * ed.scale));
    canvas.style.width = canvas.width + "px";
    canvas.style.height = canvas.height + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) { toast("当前环境不支持图片编辑"); closeImageEditor(); return; }
    ctx.setTransform(ed.scale, 0, 0, ed.scale, 0, 0);
    C.drawImageTransform(ctx, ed.img, ed.width, ed.height, { flipH: ed.transform.flipH, flipV: ed.transform.flipV, crop: C.imageFullCrop(ed.width, ed.height) });
    $("imageEditorFlipH").setAttribute("aria-pressed", String(ed.transform.flipH));
    $("imageEditorFlipV").setAttribute("aria-pressed", String(ed.transform.flipV));
    for (const btn of $("imageEditorBackdrop").querySelectorAll("[data-crop-aspect]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.cropAspect === ed.aspectKey));
    }
    renderImageEditorCrop();
  }
  function renderImageEditorCrop() {
    const ed = imageEditor;
    if (!ed) return;
    const box = $("imageEditorCrop");
    const c = ed.transform.crop;
    box.hidden = false;
    box.style.left = (c.x * ed.scale) + "px";
    box.style.top = (c.y * ed.scale) + "px";
    box.style.width = (c.w * ed.scale) + "px";
    box.style.height = (c.h * ed.scale) + "px";
  }
  function editorPoint(event) {
    const ed = imageEditor;
    const rect = $("imageEditorCanvas").getBoundingClientRect();
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    return {
      x: clamp((event.clientX - rect.left) / ed.scale, 0, ed.width),
      y: clamp((event.clientY - rect.top) / ed.scale, 0, ed.height)
    };
  }
  function setEditorAspect(key) {
    const ed = imageEditor;
    if (!ed) return;
    ed.aspectKey = key;
    const ratios = { "1:1": 1, "4:3": 4 / 3, "16:9": 16 / 9 };
    ed.aspect = ratios[key] || 0;
    ed.transform.crop = key === "free" ? ed.transform.crop : C.imageAspectCrop(ed.width, ed.height, ed.aspect);
    renderImageEditor();
  }
  function toggleImageFlip(axis) {
    const ed = imageEditor;
    if (!ed) return;
    const key = axis === "h" ? "flipH" : "flipV";
    ed.transform[key] = !ed.transform[key];
    renderImageEditor();
  }
  function resetImageEditor() {
    const ed = imageEditor;
    if (!ed) return;
    ed.transform = { flipH: false, flipV: false, crop: C.imageFullCrop(ed.width, ed.height) };
    ed.aspectKey = "original";
    ed.aspect = 0;
    renderImageEditor();
  }
  async function applyImageEditor() {
    const ed = imageEditor;
    if (!ed || ed.applying) return;
    ed.applying = true;
    $("imageEditorApply").disabled = true;
    try {
      const result = await C.renderEditedImage(ed.original, ed.transform);
      const draft = ed.draft;
      if (![...drafts.values()].includes(draft) || draft.files?.[ed.index] !== ed.original) { toast("附件已变化，未应用编辑"); closeImageEditor(); return; }
      const total = (draft.files || []).reduce((n, f, i) => n + (i === ed.index ? result.size : f.size), 0);
      if (total > C.MAX_ATTACHMENT_BYTES) { toast("编辑后附件合计超过 6 MB，请裁剪后再试"); return; }
      draft.files[ed.index] = result;
      closeImageEditor();
      renderAttachmentDraft();
      toast("图片已更新（原文件未改动）");
    } catch (error) { toast(error.message || "图片编辑失败"); }
    finally { if (imageEditor === ed) { ed.applying = false; $("imageEditorApply").disabled = false; } }
  }
  function editorPointerDown(event) {
    const ed = imageEditor;
    if (!ed || ed.applying || (event.button || 0) > 0) return;
    const p = editorPoint(event);
    const c = ed.transform.crop;
    const handle = event.target.closest("[data-handle]")?.dataset.handle;
    const inside = p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
    if (handle) ed.drag = { type: "resize", handle, start: { ...c }, startPoint: p };
    else if (inside) ed.drag = { type: "move", start: { ...c }, startPoint: p };
    else ed.drag = { type: "new", startPoint: p, crop: C.imageRectFromPoints(p.x, p.y, p.x, p.y, ed.width, ed.height) };
    event.preventDefault();
    try { $("imageEditorStage").setPointerCapture?.(event.pointerId); } catch (_) { /* Pointer capture is optional. */ }
  }
  function editorPointerMove(event) {
    const ed = imageEditor;
    if (!ed?.drag) return;
    const p = editorPoint(event);
    const d = ed.drag;
    const dx = p.x - d.startPoint.x, dy = p.y - d.startPoint.y;
    if (d.type === "move") ed.transform.crop = C.imageMoveCrop(d.start, dx, dy, ed.width, ed.height);
    else if (d.type === "resize") ed.transform.crop = C.imageResizeCrop(d.start, d.handle, dx, dy, ed.width, ed.height, ed.aspect);
    else ed.transform.crop = C.imageRectFromPoints(d.startPoint.x, d.startPoint.y, p.x, p.y, ed.width, ed.height);
    renderImageEditorCrop();
  }
  function editorPointerUp(event) {
    if (!imageEditor?.drag) return;
    imageEditor.drag = null;
    try { $("imageEditorStage").releasePointerCapture?.(event.pointerId); } catch (_) { /* Ignore. */ }
    renderImageEditorCrop();
  }
  function applyTheme() {
    if (storageBlocked) return;
    const setting = state.settings.theme;
    const effective = setting === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : setting;
    document.documentElement.dataset.theme = effective;
    document.querySelector('meta[name="theme-color"]').content = effective === "dark" ? "#131615" : "#f8f8f7";
    native?.setTheme?.(effective);
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);
  function renderSidebar() {
    const query = $("searchInput").value.trim().toLowerCase();
    const list = state.chats.filter(chat => !query || chat.title.toLowerCase().includes(query) || chat.messages.some(m => String(m.content).toLowerCase().includes(query))).sort((a, b) => b.updatedAt - a.updatedAt);
    let group = "";
    $("conversationList").innerHTML = list.map(chat => {
      const today = new Date(chat.updatedAt).toDateString() === new Date().toDateString();
      const label = today ? "今天" : "更早的对话";
      const heading = label !== group ? '<div class="section-label">' + label + "</div>" : "";
      group = label;
      const running = runs.has(chat.id) ? '<span class="generating" style="flex:none;font-size:10px;color:var(--green);font-weight:700;white-space:nowrap;">生成中</span>' : "";
      return heading + '<div class="conversation-row ' + (chat.id === state.activeId ? "active" : "") + '" data-chat="' + esc(chat.id) + '" role="button" tabindex="0">' + icon("message-square") + '<span class="title">' + esc(chat.title) + '</span>' + running + '<button class="delete" data-delete="' + esc(chat.id) + '" title="删除对话" aria-label="删除对话">' + icon("trash-2") + "</button></div>";
    }).join("") || '<div class="empty-search">' + (query ? "没有匹配的对话" : "还没有对话记录<br>从一个想法开始吧。") + "</div>";
    icons();
  }
  function updateStatus() {
    const g = currentGeneration(), d = activeRun();
    let label = "", tone = "";
    if (g) {
      const stallMs = g.webSearch ? C.SEARCH_STALL_THRESHOLD_MS : 30000;
      if (Date.now() - g.lastProgressAt >= stallMs) { label = g.webSearch ? "联网搜索等待较久，可点击停止" : "停滞 30秒，可点击停止"; tone = "warn"; }
      else if (g.webSearch) label = "联网搜索中";
      else if (g.phase === "connecting") label = "连接中";
      else label = "生成中";
    } else if (d) {
      label = "网络已结束 正在显示";
    }
    const bar = $("statusBar");
    bar.textContent = label;
    bar.className = "status-bar" + (label ? " show" : "") + (tone ? " " + tone : "");
    bar.hidden = !label;
    const chat = activeChat();
    const chatModel = effectiveConfig(chat)?.model;
    const idle = chatModel ? "已选择模型" : "等待配置";
    $("headerSubtitle").innerHTML = '<span class="status-dot"></span>' + esc(label || idle);
  }
  // Single source of truth: every change to webSearchArmed immediately refreshes the pill DOM,
  // so re-renders or early returns can never leave aria-pressed/disabled out of sync with state.
  function setWebSearchArmed(value) {
    webSearchArmed = C.searchMode(value);
    updateWebSearchPill();
  }
  function updateWebSearchPill() {
    const configured = C.supportsWebSearch(effectiveConfig(activeChat()));
    const usable = configured && !currentGeneration();
    for (const [id, mode] of [["webSearchPill", "qwen"], ["gptSearchPill", "gpt"]]) {
      const pill = $(id);
      const selected = webSearchArmed === mode;
      pill.disabled = !usable;
      pill.setAttribute("aria-disabled", String(!usable));
      pill.setAttribute("aria-pressed", String(selected));
      pill.querySelector(".web-search-state").textContent = selected ? "已开" : "已关";
      pill.title = !configured ? "请先配置 API 地址与模型" : !usable ? "生成中暂不可切换" : selected ? "发送后保持开启，再点一次关闭" : "使用当前来源与模型尝试此联网协议";
    }
  }
  function renderHeader() {
    const chat = activeChat();
    const g = currentGeneration();
    const headerModel = g ? g.model : (effectiveConfig(chat)?.model || "");
    $("headerTitle").textContent = chat?.messages.length ? chat.title : "新对话";
    $("modelPickerLabel").textContent = headerModel || "选择模型";
    $("sendButton").classList.toggle("stop", !!g);
    $("sendButton").setAttribute("aria-label", g ? "停止生成" : "发送");
    $("sendButton").innerHTML = icon(g ? "square" : "arrow-up");
    icons();
    updateStatus();
    updateWebSearchPill();
  }
  const prompts = [
    ["pen-line", "purple", "写作灵感", "把零散的想法，写成好文字", "帮我润色下面这段文字，让表达更自然清晰："],
    ["code-xml", "blue", "代码助手", "理清思路，解决编程难题", "请帮我分析这段代码，并解释它的工作原理："],
    ["lightbulb", "orange", "探索新知", "换个角度，理解复杂世界", "请用通俗的语言和具体例子，帮我理解一个新概念："],
    ["coffee", "green", "日常随聊", "聊聊生活，或者天马行空", "我们来聊聊吧。你最近有什么有意思的想法？"]
  ];
  function welcomeHTML() {
    return '<section class="welcome"><div class="welcome-icon">' + icon("sparkles") + '</div><div class="welcome-eyebrow">A LITTLE CHAT, ENDLESS POSSIBILITIES</div><h1>你好，今天想聊些什么？</h1><p>一个问题，一点灵感。<br>让想法在这里，自由发生。</p><div class="welcome-prompt">' + prompts.map((p, i) => '<button class="prompt-card" data-prompt="' + i + '"><span class="prompt-icon ' + p[1] + '">' + icon(p[0]) + '</span><span class="prompt-copy"><strong>' + p[2] + '</strong><small>' + p[3] + "</small></span></button>").join("") + "</div></section>";
  }
  const mathCache = new Map();
  function scanMath(src, block) {
    const open = /^(\$\$|\\\[|\\\(|\$)/.exec(src)?.[0];
    if (!open) return;
    const display = open === "$$" || open === "\\[";
    if (block && !display) return;
    const close = { "\\[": "\\]", "\\(": "\\)" }[open] || open;
    if (open === "$" && /\s/.test(src[1] || " ")) return;
    for (let i = open.length; i <= Math.min(src.length, 8192); i++) {
      if (!display && /[\r\n`]/.test(src[i] || "")) return;
      if (src.startsWith(close, i)) {
        const latex = src.slice(open.length, i).trim();
        const end = i + close.length;
        if (!latex || (open === "$" && (/\s/.test(src[i - 1]) || /[\d$]/.test(src[end] || "")))) return;
        const tail = block ? /^[\t ]*(?:\r?\n|$)/.exec(src.slice(end)) : null;
        if (block && !tail) return;
        return { raw: src.slice(0, end + (tail?.[0].length || 0)), latex, display };
      }
      if (src[i] === "\\") i++;
    }
  }
  function renderMath(token) {
    const fallback = esc(token.raw);
    if (!window.katex) return fallback;
    const key = (token.display ? "D:" : "I:") + token.latex;
    if (mathCache.has(key)) return mathCache.get(key);
    try {
      const html = window.katex.renderToString(token.latex, { displayMode: token.display, throwOnError: true, trust: false, strict: "ignore", maxExpand: 200, maxSize: 20 });
      const wrapped = '<span class="math-formula' + (token.display ? ' math-display' : '') + '">' + html + '</span>';
      if (wrapped.length <= 32000) {
        if (mathCache.size >= 128) mathCache.delete(mathCache.keys().next().value);
        mathCache.set(key, wrapped);
      }
      return wrapped;
    } catch (_) { return fallback; }
  }
  function markdown(text) {
    const formulas = [];
    const marker = "math-slot-" + uid();
    const extension = level => ({
      name: "math_" + level, level,
      start: src => level === "inline" ? src.search(/\$|\\[[(]/) : /(?:^|\n)(\$\$|\\\[)/.exec(src)?.index ?? -1,
      tokenizer(src) {
        if (formulas.length >= 200) return;
        const token = scanMath(src, level === "block");
        if (token) return { type: "math_" + level, ...token };
      },
      renderer(token) {
        const index = formulas.push(token) - 1;
        return '<span class="' + marker + '">' + index + '</span>';
      }
    });
    const parser = new marked.Marked({ breaks: true, gfm: true, extensions: [extension("block"), extension("inline")] });
    const html = parser.parse(String(text));
    const safe = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["img", "video", "audio", "iframe", "form", "input", "button", "style"], FORBID_ATTR: ["style", "id", "name", "src", "srcset"] });
    // Only locally generated KaTeX markup is inserted after sanitization; model HTML never bypasses it.
    return safe.replace(new RegExp('<span class="' + marker + '">(\\d+)</span>', "g"), (slot, i) => formulas[i] ? renderMath(formulas[i]) : slot);
  }
  function scrollToBottom() {
    if (!streamFollow) return;
    requestAnimationFrame(() => { $("conversationContent").scrollTop = $("conversationContent").scrollHeight; });
  }
  function usageHTML(usage) {
    const val = v => Number.isInteger(v) ? "<b>" + v + "</b>" : "不可用";
    if (!usage) return '<div class="usage-meta">用量不可用</div>';
    return '<div class="usage-meta">输入 ' + val(usage.input) + ' · 输出 ' + val(usage.output) + ' · 合计 ' + val(usage.total) + " tokens</div>";
  }
  // Only rendered when verified evidence exists (positive count or structured sources).
  // Never fabricates citation numbering: sources are plain links without [ref_n] indices.
  function searchHTML(search) {
    const meta = C.sanitizeSearch(search);
    if (!meta) return "";
    const parts = [];
    if (meta.count > 0) parts.push('<span class="search-badge">' + icon("globe") + " 已联网搜索 · " + meta.count + " 次</span>");
    if (meta.sources.length) {
      parts.push('<span class="search-sources">' + meta.sources.map(s =>
        '<a href="' + esc(s.url) + '" rel="noopener noreferrer">' + esc(s.title) + "</a>"
      ).join("") + "</span>");
    }
    return '<div class="search-meta">' + parts.join("") + "</div>";
  }
  function renderMessages(follow = false) {
    const chat = activeChat();
    const run = activeRun();
    if (!chat?.messages.length) {
      $("messages").innerHTML = welcomeHTML();
      $("messages").style.display = "grid";
    } else {
      $("messages").style.display = "block";
      $("messages").innerHTML = chat.messages.map((m, index) => {
        const user = m.role === "user";
        const shown = run && !run.finalized && run.assistant.id === m.id ? run.lastVisible : m.content;
        const content = user ? esc(m.content) + (m.attachmentNames?.length ? '<div class="message-attachments">' + m.attachmentNames.map(n => '<span>' + icon("paperclip") + esc(n) + '</span>').join("") + '</div>' : "") : shown ? markdown(shown) : m.pending ? '<span class="typing"><i></i><i></i><i></i></span>' : "";
        const usage = !user && !m.pending && !m.error && !m.interrupted ? usageHTML(m.usage) : "";
        const searchMeta = !user && !m.pending && !m.error && !m.interrupted ? searchHTML(m.search) : "";
        const actions = !m.pending ? '<div class="message-actions">' + '<button data-copy="' + esc(m.id) + '" aria-label="复制消息">' + icon("copy") + "复制</button>" + (!user && index === chat.messages.length - 1 ? '<button data-retry="true">' + icon("rotate-ccw") + "重新生成" + "</button>" : "") + '<button data-delete-msg="' + esc(m.id) + '" aria-label="删除消息">' + icon("trash-2") + "删除</button></div>" : "";
        return '<article class="message ' + (user ? "user" : "assistant") + '" data-id="' + esc(m.id || "") + '"><span class="message-icon ' + (user ? "user" : "") + '">' + icon(user ? "user-round" : "sparkles") + '</span><div class="message-main"><div class="message-meta"><strong>' + (user ? "你" : "轻聊 AI") + '</strong><small>' + esc(user ? "" : m.model || "") + '</small></div><div class="message-content">' + content + "</div>" + (m.reasoning ? '<details class="reasoning"><summary>思考过程</summary><div class="message-content">' + markdown(m.reasoning) + "</div></details>" : "") + usage + searchMeta + (m.error ? '<div class="message-error">' + esc(m.error) + "</div>" : "") + (m.interrupted ? '<div class="fetch-result">生成已中止，已保留当前内容。</div>' : "") + actions + "</div></article>";
      }).join("");
    }
    icons();
    if (follow) scrollToBottom();
  }
  function render() {
    renderSidebar(); renderHeader(); renderMessages(true);
    for (const run of runs.values()) run.contentEl = null;
    bindActiveRun();
  }
  function openSidebar() { $("sidebar").classList.add("open"); $("scrim").classList.add("show"); }
  function closeSidebar() { $("sidebar").classList.remove("open"); $("scrim").classList.remove("show"); }
  function newChat() {
    closeImageEditor();
    saveComposerDraft();
    drafts.delete(NEW_DRAFT_KEY);
    setWebSearchArmed(false);
    state.activeId = null;
    streamFollow = true;
    loadComposerDraft();
    closeSidebar(); render(); snapshot();
  }
  function activateChat(id) {
    if (state.activeId === id) { closeSidebar(); return; }
    closeImageEditor();
    saveComposerDraft();
    state.activeId = id;
    setWebSearchArmed(false);
    streamFollow = true;
    loadComposerDraft();
    closeSidebar(); render(); snapshot();
  }
  function deleteChat(id) {
    if (runs.has(id)) { toast("请先停止生成，再删除对话"); return; }
    askConfirm("删除这段对话？此操作无法撤销。", () => {
      if (runs.has(id)) { toast("请先停止生成，再删除对话"); return; }
      saveComposerDraft();
      drafts.delete(id);
      sentAttachments.delete(id);
      state.chats = state.chats.filter(c => c.id !== id);
      if (state.activeId === id) { state.activeId = state.chats[0]?.id || null; setWebSearchArmed(false); }
      loadComposerDraft();
      render(); snapshot();
    });
  }
  function showStorageResetBanner() {
    if ($("storageResetBanner")) return;
    const banner = document.createElement("div");
    banner.id = "storageResetBanner";
    banner.setAttribute("role", "alert");
    banner.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:39;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:#7f1d1d;color:#fff;font:14px/1.4 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.3)";
    banner.innerHTML = '<span>本地记录无法读取，已暂停保存</span><button type="button" id="resetLocalData" style="flex:none;border:0;border-radius:8px;padding:8px 12px;background:#fff;color:#7f1d1d;font-weight:600">重置本地数据</button>';
    document.body.appendChild(banner);
    $("resetLocalData").onclick = requestResetLocalData;
  }
  function removeStorageResetBanner() { $("storageResetBanner")?.remove(); }
  function requestResetLocalData() {
    askConfirm("重置将清除损坏的本地密文和设备密钥，原有历史记录将永久丢失且不可恢复。确定继续吗？", () => {
      if (native) {
        try { native.resetState(); }
        catch (_) { toast("重置失败，请重启应用重试"); }
        // Only a successful "storage-reset" event may clear the lock; failures keep it.
        return;
      }
      try {
        localStorage.removeItem("pocketchat-preview");
        clearAllRuns(); drafts.clear(); sentAttachments.clear(); pickingAttachments = null; closeImageEditor(); setWebSearchArmed(false);
        state = freshState(); ensureProviders();
        storageBlocked = false;
        removeStorageResetBanner();
        applyTheme(); render();
        toast("本地数据已重置，不可恢复的历史记录已永久清除，请重新配置接口与模型");
      } catch (_) { toast("重置失败，请清除浏览器站点数据后重试"); }
    });
  }
  window.NativeEvents = event => {
    if (event.type === "attachment-entry" || event.type === "attachment-part" || event.type === "attachment-selection") {
      if (pickingAttachments?.id !== event.id) return;
      const { draft, entries, mode } = pickingAttachments;
      if (event.type === "attachment-entry") { entries[event.index] = { entry: event.entry, field: event.field, parts: [] }; return; }
      if (event.type === "attachment-part") { entries[event.index]?.parts.push(event.part); return; }
      pickingAttachments = null;
      if ([...drafts.values()].includes(draft)) {
        const picked = entries.filter(Boolean).map(a => {
          const kind = C.attachmentKind(a.entry?.name || "", a.entry?.mime);
          return kind && (mode !== "files") === (kind === "image") ? { ...a.entry, [a.field]: a.parts.join("") } : null;
        });
        addPickedFiles(draft, picked, mode, picked.length === 1);
      }
      if (event.warning) toast(event.warning);
      return;
    }
    if (event.type === "storage-reset") {
      clearAllRuns(); drafts.clear(); sentAttachments.clear(); pickingAttachments = null; closeImageEditor(); setWebSearchArmed(false);
      state = freshState(); ensureProviders();
      storageBlocked = false;
      removeStorageResetBanner();
      applyTheme(); render();
      toast("本地数据已重置，不可恢复的历史记录已永久清除，请重新配置接口与模型");
      return;
    }
    if (event.type === "storage-error") {
      storageBlocked = true;
      showStorageResetBanner();
      toast("本地加密保存失败，原有记录未覆盖。可点击「重置本地数据」恢复使用（历史将永久清除）。");
      return;
    }
    const callback = requests.get(event.id);
    if (!callback) return;
    callback(event);
  };
  function transport(request, signal, onChunk, onReady, onStart) {
    if (!native) return Promise.reject(new Error("当前为浏览器界面预览。请安装安卓 APK 后连接 API；网页预览不会发送或保存密钥。"));
    return new Promise((resolve, reject) => {
      const id = uid(); let buffer = ""; let settled = false;
      function finish(error, response) {
        if (settled) return; settled = true;
        requests.delete(id); signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve(response);
      }
      function abort() { native.cancel(id); finish(new DOMException("已停止", "AbortError")); }
      if (signal?.aborted) { finish(new DOMException("已停止", "AbortError")); return; }
      requests.set(id, event => {
        if (event.type === "start") onStart?.();
        if (event.type === "error") finish(new Error(event.message === "cancelled" ? "已停止" : "网络连接失败：" + event.message));
        if (event.type === "response") finish(null, { status: event.status, body: event.body, streamed: false });
        if (event.type === "chunk") { buffer += event.text; if (onChunk) onChunk(event.text); }
        if (event.type === "end") finish(null, { status: 200, body: buffer, streamed: true });
      });
      signal?.addEventListener("abort", abort, { once: true });
      onReady?.(() => finish(null, { status: 200, body: buffer, streamed: true }));
      try { native.request(JSON.stringify({ ...request, id })); } catch (error) { finish(error); }
    });
  }
  function authHeaders(key) {
    if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error("密钥包含换行符或非法字符，请重新粘贴");
    return { "Content-Type": "application/json", ...(key.trim() ? { Authorization: "Bearer " + key.trim() } : {}) };
  }

  // Each chat has at most one run: network request + progressive reveal of its assistant node.
  // Background runs never touch the visible DOM or scroll; returning to a chat rebinds its node.
  function createRun(chat, config) {
    const assistant = { id: uid(), role: "assistant", model: config.model, content: "", reasoning: "", pending: true };
    chat.messages.push(assistant);
    const run = {
      chatId: chat.id, chat, assistant, config, kind: "chat",
      controller: new AbortController(), model: assistant.model,
      phase: "connecting", lastProgressAt: Date.now(),
      reveal: new C.RevealBuffer({ charsPerSecond: 120, maxCatchUpMs: 2000 }),
      contentEl: null, lastVisible: "", lastPump: 0,
      netDone: false, sseDone: false, finalized: false,
      doneGuard: null, earlyFinishRef: null,
      sawContent: false, usage: null, includeUsage: false, usageRetryTried: false,
      webSearch: false, searchCount: 0, searchSources: null,
      startedAt: Date.now(),
      timers: { pump: null, snapshot: null, stall: null, done: null }
    };
    runs.set(chat.id, run);
    return run;
  }
  function bindActiveRun() {
    const run = activeRun();
    if (!run || run.kind !== "chat") return;
    for (const el of $("messages").querySelectorAll(".message.assistant")) {
      if (el.dataset.id === run.assistant.id) { run.contentEl = el.querySelector(".message-content"); break; }
    }
    if (run.contentEl) {
      run.contentEl.innerHTML = run.lastVisible ? markdown(run.lastVisible) : '<span class="typing"><i></i><i></i><i></i></span>';
    }
  }
  function stopRunTimers(run) {
    if (!run) return;
    clearInterval(run.timers.pump); run.timers.pump = null;
    clearInterval(run.timers.snapshot); run.timers.snapshot = null;
    clearInterval(run.timers.stall); run.timers.stall = null;
    clearTimeout(run.timers.done); run.timers.done = null;
  }
  function startRunTimers(run) {
    stopRunTimers(run);
    if (run.kind !== "chat") return;
    run.timers.pump = setInterval(() => pumpReveal(run), 100);
    run.timers.snapshot = setInterval(snapshot, 2000);
    run.timers.stall = setInterval(() => { if (run === activeRun()) updateStatus(); }, 1000);
  }
  function clearAllRuns() {
    for (const run of runs.values()) {
      run.finalized = true;
      stopRunTimers(run);
      clearTimeout(run.doneGuard); run.doneGuard = null;
      run.controller.abort();
    }
    runs.clear();
  }
  function noteProgress(run) {
    if (!run || run.finalized || run.kind !== "chat") return;
    run.lastProgressAt = Date.now();
    run.phase = "streaming";
    if (run === activeRun()) updateStatus();
  }
  function pumpReveal(run, force = false) {
    if (!run || run.finalized || run.kind !== "chat") return;
    const t = nowMs();
    if (!force && run.lastPump && t - run.lastPump < 90) return;
    run.lastPump = t;
    const visible = run.reveal.advance(t);
    if (visible !== run.lastVisible) {
      run.lastVisible = visible;
      if (run === activeRun() && run.contentEl) {
        run.contentEl.innerHTML = visible ? markdown(visible) : '<span class="typing"><i></i><i></i><i></i></span>';
        scrollToBottom();
      }
    }
    if (run.netDone && run.reveal.done) finalizeRun(run);
    else if (run === activeRun()) updateStatus();
  }
  function markNetDone(run) {
    if (!run || run.finalized || run.netDone) return;
    run.netDone = true;
    clearInterval(run.timers.snapshot); run.timers.snapshot = null;
    clearInterval(run.timers.stall); run.timers.stall = null;
    clearTimeout(run.doneGuard); run.doneGuard = null;
    run.earlyFinishRef = null;
    if (run.kind === "chat") {
      run.reveal.finish();
      // The hidden WebView may throttle timers: persist immediately, not after the reveal animation.
      if (document.hidden) { finishDisplay(run); return; }
      if (run === activeRun()) renderHeader();
      pumpReveal(run, true);
      if (!run.finalized && run === activeRun()) {
        // Guarantee remaining backlog is flushed in well under 2s, without blocking the button.
        run.timers.done = setTimeout(() => { run.reveal.flush(); pumpReveal(run, true); }, 2050);
      }
    }
  }
  function finalizeRun(run) {
    if (!run || run.finalized) return;
    run.finalized = true;
    stopRunTimers(run);
    clearTimeout(run.doneGuard); run.doneGuard = null;
    run.earlyFinishRef = null;
    const isActive = run === activeRun();
    runs.delete(run.chatId);
    if (run.kind === "chat") {
      run.reveal.flush();
      run.assistant.content = run.reveal.total;
      if (run.usage) run.assistant.usage = run.usage;
      if (run.searchCount > 0 || run.searchSources?.length) {
        run.assistant.search = {
          ...(run.searchCount > 0 ? { count: run.searchCount } : {}),
          ...(run.searchSources?.length ? { sources: run.searchSources } : {})
        };
      }
    }
    run.assistant.pending = false;
    run.chat.updatedAt = Date.now();
    if (isActive) render();
    else renderSidebar();
    snapshot();
  }
  function finishDisplay(run) {
    if (!run || run.finalized || !run.netDone) return;
    if (run.kind !== "chat") { finalizeRun(run); return; }
    run.reveal.flush();
    pumpReveal(run, true);
    if (!run.finalized) finalizeRun(run);
  }
  function finishGeneration(run, result) {
    if (!run || run.finalized) return;
    if (run.kind !== "chat") { finalizeRun(run); return; }
    if (result?.interrupted) run.assistant.interrupted = true;
    if (result?.error) run.assistant.error = result.error;
    if (result?.interrupted || result?.error) run.reveal.flush();
    markNetDone(run);
    if (!run.finalized && (result?.interrupted || result?.error)) finalizeRun(run);
  }

  function captureUsage(run, raw) {
    // Accept usage from any SSE frame (especially the final usage-only chunk with choices: [])
    // and from non-stream JSON. Missing or invalid fields stay unavailable, never fabricated.
    const usage = C.parseUsage(raw);
    if (usage) { run.usage = usage; run.assistant.usage = usage; }
  }
  function captureSearchEvidence(run, event) {
    // Only verified evidence (positive usage.x_tools.search.count or structured search_info)
    // may later be shown; missing/zero stays silent and never claims a search happened.
    const evidence = C.parseSearchEvidence(event);
    if (!evidence) return;
    if (evidence.count !== null) run.searchCount = Math.max(run.searchCount || 0, evidence.count);
    if (evidence.sources.length && !run.searchSources) run.searchSources = evidence.sources;
  }
  function explicitStreamOptionsRejection(status, body) {
    if (status !== 400 && status !== 422) return false;
    return /stream_options|include_usage/i.test(String(body || ""));
  }
  async function performChatRequest(run, includeUsage) {
    const resource = C.requestResource(run.config, run.webSearch, run.attachments);
    const responses = resource === "responses";
    const payload = C.buildPayload(run.config, run.chat.messages, { includeUsage, webSearch: run.webSearch, attachments: run.attachments });
    const calls = new Set();
    const cited = new Map();
    function captureResponseEvidence(item) {
      if (item?.type === "web_search_call" && item.status === "completed" && item.id) calls.add(item.id);
      for (const part of item?.content || []) {
        for (const a of part.annotations || []) if (a?.type === "url_citation" && typeof a.url === "string" && cited.size < 20) cited.set(a.url, a);
      }
      run.searchCount = Math.max(run.searchCount, calls.size);
      if (cited.size) run.searchSources = C.sanitizeSearch({ sources: [...cited.values()] })?.sources || run.searchSources;
    }
    function addDelta(added, reasoning = "") {
      if (added || reasoning) run.sawContent = true;
      run.assistant.content += added;
      run.assistant.reasoning += reasoning;
      run.reveal.append(added);
      noteProgress(run);
      pumpReveal(run);
    }
    function acceptResponse(json, showText) {
      captureUsage(run, json.usage);
      if (json.status === "failed" || json.status === "incomplete") throw new Error(C.safeErrorDetail(JSON.stringify(json.error || { message: json.incomplete_details?.reason || "Responses 未完成" }), run.config.apiKey));
      for (const item of json.output || []) {
        captureResponseEvidence(item);
        if (showText && item.type === "message") for (const p of item.content || []) {
          if (p.type === "output_text" || p.type === "refusal") addDelta(C.contentText(p.text || p.refusal));
        }
      }
    }
    let sawEvent = false;
    let streamText = "";
    let streamFailure = null;
    function accept(data) {
      sawEvent = true;
      let event;
      try { event = JSON.parse(data); } catch (_) { streamFailure = new Error("服务商返回了无法解析的流式数据"); return; }
      if (event.error || event.type === "error") { streamFailure = new Error(C.safeErrorDetail(JSON.stringify(event.error || event), run.config.apiKey)); return; }
      if (responses && event.type) {
        try {
          if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") addDelta(C.contentText(event.delta));
          if (event.type === "response.reasoning_summary_text.delta") addDelta("", C.contentText(event.delta));
          if (event.type === "response.output_item.done") captureResponseEvidence(event.item);
          if (["response.completed", "response.failed", "response.incomplete"].includes(event.type)) {
            acceptResponse(event.response || {}, !run.assistant.content);
            if (event.type !== "response.completed") throw new Error("Responses 未完成");
            run.sseDone = true;
            clearTimeout(run.doneGuard);
            run.doneGuard = setTimeout(() => run.earlyFinishRef?.(), 120);
          }
        } catch (error) { streamFailure = error; }
        return;
      }
      captureUsage(run, event.usage);
      captureSearchEvidence(run, event);
      const delta = event.choices?.[0]?.delta || event.choices?.[0]?.message;
      if (delta) {
        addDelta(C.contentText(delta.content), C.contentText(delta.reasoning_content || delta.reasoning));
      }
    }
    // [DONE] is a normal completion, never an error; guard against a missing native "end".
    const parser = new C.SSEParser(accept, () => {
      run.sseDone = true;
      clearTimeout(run.doneGuard);
      run.doneGuard = setTimeout(() => run.earlyFinishRef?.(), 120);
    });
    const response = await transport(
      { url: C.endpoint(run.config.baseUrl, resource), method: "POST", headers: authHeaders(run.config.apiKey), body: JSON.stringify(payload), stream: payload.stream, ...(run.webSearch ? { webSearch: true } : {}), ...(run.attachments?.some(a => a.kind === "pdf") ? { readTimeoutMs: 300000 } : {}) },
      run.controller.signal,
      chunk => { streamText += chunk; try { parser.push(chunk); } catch (error) { streamFailure = error; } },
      finishEarly => { run.earlyFinishRef = finishEarly; },
      () => noteProgress(run)
    );
    if (response.status < 200 || response.status >= 300) {
      return { rejected: true, status: response.status, body: response.body };
    }
    if (response.streamed) parser.finish();
    if (streamFailure) throw streamFailure;
    if (!response.streamed || !sawEvent) {
      let json;
      try { json = JSON.parse(response.streamed ? streamText : response.body); } catch (_) { throw new Error("接口未返回有效聊天内容，请检查服务商是否支持 Chat Completions"); }
      if (json.error) throw new Error(C.safeErrorDetail(JSON.stringify(json.error), run.config.apiKey));
      if (responses) acceptResponse(json, true);
      else {
        captureUsage(run, json.usage);
        captureSearchEvidence(run, json);
        addDelta(C.contentText(json.choices?.[0]?.message?.content), C.contentText(json.choices?.[0]?.message?.reasoning_content));
      }
      run.reveal.flush();
    }
    if (!run.assistant.content && !run.assistant.reasoning) throw new Error("模型返回了空内容；可更换模型后重试");
    return { rejected: false };
  }
  async function generate(chat, opts = {}) {
    if (runs.has(chat.id)) return;
    // Capture effective configuration exactly once; later settings/edit changes never affect this request.
    const config = effectiveConfig(chat);
    if (!config) { toast("该对话绑定的来源已删除，请在设置中重新选择来源"); openSettings(); return; }
    const webSearch = C.supportsWebSearch(config) ? C.searchMode(opts.webSearch) : "";
    const attachments = opts.attachments || [];
    try {
      C.normalizeBase(config.baseUrl);
    } catch (error) { toast(error.message); return; }
    const run = createRun(chat, config);
    run.webSearch = webSearch;
    run.attachments = attachments;
    run.includeUsage = C.requestResource(config, webSearch, attachments) !== "responses" && config.usageEnabled !== false && config.stream !== false;
    streamFollow = true;
    renderHeader(); renderMessages(true); renderSidebar(); snapshot();
    bindActiveRun();
    startRunTimers(run);
    try {
      native?.beginBackgroundReply?.(run.assistant.id);
      let out = await performChatRequest(run, run.includeUsage);
      // Compatibility fallback: only an explicit stream_options rejection with no content yet,
      // or a per-source opt-out. Never retry ambiguous failures (network, timeout, 401/429/5xx,
      // unknown 400, or errors after content started).
      // run.webSearch is intentionally preserved on the retry so web-search opt-in is never
      // silently downgraded; only stream_options is dropped on an explicit parameter rejection.
      if (out.rejected && run.includeUsage && !run.sawContent && !run.usageRetryTried &&
          !run.controller.signal.aborted && explicitStreamOptionsRejection(out.status, out.body)) {
        run.usageRetryTried = true;
        run.includeUsage = false;
        out = await performChatRequest(run, false);
      }
      if (out.rejected) throw new Error(C.errorMessage(out.status, out.body, run.config.apiKey));
      finishGeneration(run, null);
    } catch (error) {
      if (run.controller.signal.aborted) finishGeneration(run, { interrupted: true });
      else finishGeneration(run, { error: error.message || "请求失败，请检查连接" });
    } finally {
      snapshot();
      native?.endBackgroundReply?.(run.assistant.id);
    }
  }

  function missingProvider(chat) {
    if (!chat) return false;
    if (providerForChat(chat)) return false;
    restoreDraftKey = draftKey();
    openSettings();
    toast("该对话绑定的来源已删除，请在设置中重新选择来源");
    return true;
  }
  async function send() {
    const run = activeRun();
    if (run && !run.netDone) { run.controller.abort(); return; }
    if (run) finishDisplay(run);
    saveComposerDraft();
    const text = $("messageInput").value.trim();
    const draft = currentDraft();
    if (pickingAttachments?.draft === draft) { toast("请等待附件读取完成"); return; }
    const attachments = [...(draft.files || [])];
    if (!text && !attachments.length) return;
    if (missingProvider(activeChat())) return;
    if (!effectiveConfig(activeChat())?.model) {
      restoreDraftKey = draftKey(); openSettings(); toast("先配置接口和模型，再开始聊天"); return;
    }
    if (storageBlocked) { toast("本地存储状态异常，请先重启应用，避免丢失记录"); return; }
    const config = effectiveConfig(activeChat());
    const webSearch = webSearchArmed;
    const userMsg = { id: uid(), role: "user", content: text };
    if (webSearch) userMsg.webSearch = webSearch === "qwen" ? true : webSearch;
    if (attachments.length) userMsg.attachmentNames = attachments.map(a => a.name);
    try {
      C.buildPayload(config, [userMsg], { webSearch, attachments });
      C.normalizeBase(config.baseUrl);
    } catch (error) { toast(error.message); return; }
    const oldKey = draftKey();
    const chat = ensureChat();
    drafts.delete(oldKey); drafts.delete(chat.id);
    sentAttachments.delete(chat.id);
    if (attachments.length) {
      sentAttachments.set(chat.id, { id: userMsg.id, attachments, providerId: config.providerId, baseUrl: config.baseUrl });
      if (sentAttachments.size > 4) sentAttachments.delete(sentAttachments.keys().next().value);
    }
    chat.messages.push(userMsg);
    if (chat.messages.length === 1) chat.title = (text || attachments[0].name).replace(/\s+/g, " ").slice(0, 28);
    chat.updatedAt = Date.now();
    loadComposerDraft();
    renderSidebar(); snapshot();
    await generate(chat, { webSearch, attachments });
  }
  function retry() {
    const run = activeRun();
    if (run && !run.netDone) return;
    if (run) finishDisplay(run);
    const chat = activeChat();
    if (!chat?.messages.length) return;
    if (missingProvider(chat)) return;
    const lastUser = [...chat.messages].reverse().find(m => m.role === "user");
    const cached = sentAttachments.get(chat.id);
    const cfg = effectiveConfig(chat);
    const attachments = cached?.id === lastUser?.id && cached?.providerId === cfg?.providerId && cached?.baseUrl === cfg?.baseUrl ? cached?.attachments : undefined;
    if (lastUser?.attachmentNames?.length && !attachments) { toast("原附件当前不可用，请重新添加附件后发送"); return; }
    if (chat.messages.at(-1).role === "assistant") chat.messages.pop();
    generate(chat, { webSearch: lastUser?.webSearch, attachments });
  }
  function resizeComposer() { const input = $("messageInput"); input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 180) + "px"; }

  // ---- Settings dialog: transactional draft over all providers ----
  function draftProvider(id = draftSelectedId) { return draftProviders.find(p => p.id === id) || null; }
  function modeOf(p) { return p?.modelFilterMode === "selected" ? "selected" : "all"; }
  function selectedModelSet(p) { return new Set(p?.selectedModels || []); }
  // Candidate pool for a provider: cached full list plus the current/hand-typed default model
  // and the model bound to the active chat (when it belongs to this provider).
  function providerCandidates(p, chat) {
    return [...new Set([...(p?.models || []), p?.model, ...(chat && chat.providerId === p?.id ? [chat.model] : [])].filter(m => typeof m === "string" && m.trim()))];
  }
  // In "selected" mode, only explicitly checked models that are still in the current candidate
  // pool appear; checked models vanished from a refreshed list stay hidden while their check
  // preference is preserved. The hand-typed default model appears only when explicitly checked.
  function visibleModels(p, chat) {
    const pool = providerCandidates(p, chat);
    return modeOf(p) === "selected" ? pool.filter(m => selectedModelSet(p).has(m)) : pool;
  }
  function syncDraftFields() {
    const p = draftProvider();
    if (!p) return;
    p.name = $("providerName").value;
    p.baseUrl = $("apiBase").value;
    p.apiKey = $("apiKey").value;
    p.model = $("modelInput").value;
    p.usageEnabled = $("usageToggle").checked;
    updateProviderOptionText(p);
  }
  function updateProviderOptionText(p) {
    const opt = [...$("providerSelect").options].find(o => o.value === p.id);
    if (opt) opt.textContent = (sanitizeName(p.name) || "未命名来源") + " · " + hostOf(p.baseUrl);
  }
  function renderProviderSelect() {
    const sel = $("providerSelect");
    sel.innerHTML = draftProviders.map(p => '<option value="' + esc(p.id) + '">' + esc(sanitizeName(p.name) || "未命名来源") + " · " + esc(hostOf(p.baseUrl)) + "</option>").join("");
    sel.value = draftSelectedId || "";
    $("deleteProvider").disabled = draftProviders.length <= 1;
  }
  function fetchResultIdle(p) {
    const models = p?.models || [];
    $("fetchResult").className = "fetch-result";
    $("fetchResult").textContent = models.length ? "已缓存 " + models.length + " 个模型，可刷新获取最新列表" : "填写 API 信息后，点击「获取模型」";
  }
  function fillModelChips() {
    const p = draftProvider();
    // In "selected" mode the settings chips mirror the slim list; the full list stays in p.models.
    const models = modeOf(p) === "selected" ? visibleModels(p, null) : (p?.models || []);
    const selected = $("modelInput").value;
    $("modelOptions").innerHTML = models.map(m => '<option value="' + esc(m) + '"></option>').join("");
    if (models.length) {
      $("modelChips").innerHTML = models.map(m => '<button class="' + (m === selected ? "selected" : "") + '" data-model="' + esc(m) + '">' + esc(m) + "</button>").join("");
    } else if (modeOf(p) === "selected") {
      $("modelChips").innerHTML = '<div class="model-chips-empty"><span>「仅显示已选」清单为空：当前没有勾选的模型。可在上方搜索并勾选，或</span><button type="button" id="modelChipsShowAll">查看全部模型</button></div>';
    } else {
      $("modelChips").innerHTML = "";
    }
  }
  function renderModelCheckList() {
    const p = draftProvider();
    // Checkbox candidates are the full cached list plus the hand-typed default model.
    const candidates = [...new Set([...(p?.models || []), p?.model].filter(m => typeof m === "string" && m.trim()))];
    const query = $("modelSearchInput").value.trim().toLowerCase();
    const visible = candidates.filter(m => !query || m.toLowerCase().includes(query));
    const checked = selectedModelSet(p);
    if (!candidates.length) {
      $("modelCheckList").innerHTML = '<div class="model-check-empty">获取模型后可在此搜索并勾选；也可手动填写模型 ID。</div>';
    } else if (!visible.length) {
      $("modelCheckList").innerHTML = '<div class="model-check-empty">没有匹配「' + esc(query) + '」的模型</div>';
    } else {
      $("modelCheckList").innerHTML = visible.map(m =>
        '<label class="model-check-row"><input type="checkbox" data-select-model="' + esc(m) + '"' + (checked.has(m) ? " checked" : "") + '><span>' + esc(m) + "</span></label>"
      ).join("");
    }
  }
  function setModelFilterMode(mode) {
    const p = draftProvider();
    if (!p) return;
    p.modelFilterMode = mode === "selected" ? "selected" : "all";
    renderModelFilterMode();
  }
  function renderModelModeButtons() {
    const mode = modeOf(draftProvider());
    for (const btn of $("modelFilterMode").querySelectorAll("[data-mode]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.mode === mode));
    }
  }
  function renderModelFilterMode() {
    renderModelModeButtons();
    renderModelCheckList();
    fillModelChips();
  }
  function resetFetchButton() {
    $("fetchModels").disabled = false;
    $("fetchModels").innerHTML = icon("refresh-cw") + "<span>获取模型</span>";
    icons();
  }
  function abortFetch() {
    if (fetchToken) { fetchToken.controller.abort(); fetchToken = null; resetFetchButton(); }
  }
  function switchDraftProvider(id, sync = true) {
    if (sync) syncDraftFields();
    abortFetch();
    if (!draftProviders.some(p => p.id === id)) id = draftProviders[0]?.id || null;
    draftSelectedId = id;
    const p = draftProvider();
    $("providerSelect").value = id || "";
    $("providerName").value = p?.name || "";
    $("apiBase").value = p?.baseUrl || "";
    $("apiKey").value = p?.apiKey || "";
    $("apiKey").type = "password";
    $("modelInput").value = p?.model || "";
    $("usageToggle").checked = p?.usageEnabled !== false;
    $("modelSearchInput").value = "";
    renderProviderSelect();
    fetchResultIdle(p);
    renderModelFilterMode();
    $("deleteProvider").disabled = draftProviders.length <= 1;
  }
  function uniqueProviderName(base) {
    let name = sanitizeName(base) || "来源 " + (draftProviders.length + 1);
    const taken = new Set(draftProviders.map(p => sanitizeName(p.name)));
    if (!taken.has(name)) return name.slice(0, MAX_NAME);
    for (let i = 2; i < 1000; i++) {
      const suffix = " " + i;
      const candidate = name.slice(0, MAX_NAME - suffix.length) + suffix;
      if (!taken.has(candidate)) return candidate;
    }
    return name.slice(0, MAX_NAME);
  }
  function addProvider() {
    syncDraftFields();
    const p = defaultProvider(0);
    p.name = uniqueProviderName("来源 " + (draftProviders.length + 1));
    draftProviders.push(p);
    switchDraftProvider(p.id);
    $("providerName").focus();
  }
  function duplicateProvider() {
    syncDraftFields();
    const src = draftProvider();
    if (!src) return;
    const base = (sanitizeName(src.name) || "来源 1") + " 副本";
    const copy = {
      ...src, id: uid(), name: uniqueProviderName(base),
      models: [...src.models], selectedModels: [...src.selectedModels]
    };
    const idx = draftProviders.findIndex(p => p.id === src.id);
    draftProviders.splice(idx + 1, 0, copy);
    switchDraftProvider(copy.id);
    $("providerName").focus();
  }
  function deleteProvider() {
    syncDraftFields();
    const p = draftProvider();
    if (!p) return;
    if (draftProviders.length <= 1) { toast("至少保留一个来源"); return; }
    askConfirm("删除来源「" + (sanitizeName(p.name) || "未命名来源") + "」？绑定此来源的对话不会被删除，但发送前需重新选择来源。", () => {
      const idx = draftProviders.findIndex(x => x.id === p.id);
      if (idx < 0 || draftProviders.length <= 1) return;
      draftProviders.splice(idx, 1);
      const next = draftProviders[Math.min(idx, draftProviders.length - 1)];
      switchDraftProvider(next.id);
    });
  }
  function openSettings() {
    settingsReturnFocus = document.activeElement;
    settingsReturnChatId = activeChat()?.id || null;
    settingsTouchedModels = new Set();
    draftProviders = state.providers.map(p => ({ ...p, models: [...p.models], selectedModels: [...p.selectedModels] }));
    draftSelectedId = state.settings.selectedProviderId;
    const s = state.settings;
    $("systemPrompt").value = s.systemPrompt;
    $("streamToggle").checked = s.stream; $("customParams").checked = s.customParams;
    $("temperature").value = s.temperature; $("maxTokens").value = s.maxTokens; $("themeSelect").value = s.theme;
    $("advancedRow").classList.toggle("show", s.customParams);
    switchDraftProvider(draftSelectedId, false);
    closeSidebar(); closePicker();
    $("settingsBackdrop").classList.add("show"); $("settingsBackdrop").setAttribute("aria-hidden", "false");
    $("closeSettings").focus();
  }
  function closeSettings() {
    abortFetch();
    // Never leave secrets lingering in the DOM or in the draft transaction buffer.
    $("apiKey").value = ""; $("apiKey").type = "password";
    draftProviders = []; draftSelectedId = null; settingsReturnChatId = null; settingsTouchedModels = null;
    $("settingsBackdrop").classList.remove("show"); $("settingsBackdrop").setAttribute("aria-hidden", "true");
    if (restoreDraftKey !== null) {
      const d = drafts.get(restoreDraftKey);
      if (d && restoreDraftKey === draftKey()) { $("messageInput").value = d.text; resizeComposer(); }
      restoreDraftKey = null;
    }
    settingsReturnFocus?.focus?.();
  }
  function validateDraftProviders() {
    syncDraftFields();
    if (!draftProviders.length) throw new Error("至少保留一个来源");
    const validated = draftProviders.map((p, i) => {
      const name = sanitizeName(p.name) || ("来源 " + (i + 1));
      let baseUrl, apiKey;
      try { baseUrl = C.normalizeBase(p.baseUrl); }
      catch (error) { throw new Error("来源「" + name + "」的 API 地址：" + error.message); }
      try { apiKey = String(p.apiKey || "").trim(); authHeaders(apiKey); }
      catch (error) { throw new Error("来源「" + name + "」：" + error.message); }
      const model = String(p.model || "").trim();
      if (!model) throw new Error("来源「" + name + "」：请选择或手动填写一个模型 ID");
      const models = Array.isArray(p.models) ? p.models.filter(m => typeof m === "string" && m.trim()) : [];
      return {
        id: p.id, name, baseUrl, apiKey, model,
        modelFilterMode: modeOf(p), selectedModels: cleanModelList(p.selectedModels),
        usageEnabled: p.usageEnabled !== false,
        models, modelsBase: models.length && p.modelsBase === baseUrl ? baseUrl : ""
      };
    });
    const seen = new Set();
    for (const p of validated) {
      if (seen.has(p.id)) throw new Error("来源 ID 重复，请重新打开设置");
      seen.add(p.id);
    }
    return validated;
  }
  function buildSettingsConfig(providers) {
    const selected = providers.find(p => p.id === draftSelectedId) || providers[0];
    const s = {
      ...state.settings,
      selectedProviderId: selected.id,
      baseUrl: selected.baseUrl, apiKey: native ? selected.apiKey : "",
      model: selected.model, models: [...selected.models], modelsBase: selected.modelsBase,
      modelFilterMode: selected.modelFilterMode, selectedModels: [...selected.selectedModels],
      systemPrompt: $("systemPrompt").value,
      stream: $("streamToggle").checked, customParams: $("customParams").checked,
      temperature: $("temperature").value, maxTokens: $("maxTokens").value,
      theme: $("themeSelect").value
    };
    if (s.model) C.buildPayload(s, []);
    return s;
  }
  function needsHttpConfirm(providers) {
    return providers.some(p => {
      if (!p.baseUrl.startsWith("http:")) return false;
      const old = state.providers.find(x => x.id === p.id);
      return !old || old.baseUrl !== p.baseUrl || old.apiKey !== p.apiKey;
    });
  }
  function commitSettings(config, providers) {
    const returnChatId = settingsReturnChatId;
    state.providers = providers;
    state.settings = config;
    setWebSearchArmed(false);
    if (returnChatId) {
      const chat = state.chats.find(c => c.id === returnChatId);
      // Only update the chat that opened this dialog when its own source is still valid and the
      // user explicitly edited that source's model in settings; merely checking preselected models,
      // rotating a key or refreshing the model list must not overwrite a chat's bound model.
      if (chat && !runs.has(chat.id) && chat.providerId === config.selectedProviderId &&
          settingsTouchedModels?.has(config.selectedProviderId)) {
        chat.providerId = config.selectedProviderId;
        chat.model = config.model;
      }
    }
    applyTheme(); snapshot(); renderHeader(); closeSettings();
    const orphaned = state.chats.filter(c => c.providerId && !state.providers.some(p => p.id === c.providerId)).length;
    toast(orphaned ? "设置已保存；有 " + orphaned + " 个对话的来源已删除，发送前需重新选择" :
      (native ? "设置已保存" : "预览设置已更新；密钥不会保存在浏览器中"));
  }
  function saveSettings() {
    if (storageBlocked) { toast("本地记录无法读取，未覆盖原有数据。请重启应用检查。"); return; }
    let providers, config;
    try {
      providers = validateDraftProviders();
      config = buildSettingsConfig(providers);
    } catch (error) { toast(error.message); return; }
    if (needsHttpConfirm(providers)) {
      askConfirm("有来源使用未加密的 HTTP，密钥和对话可能被网络中的其他人截获。仅建议用于可信局域网，仍要保存吗？", () => commitSettings(config, providers));
      return;
    }
    commitSettings(config, providers);
  }
  function fetchModels() {
    if (fetchToken) { abortFetch(); return; }
    let p, base, headers;
    try {
      p = draftProvider();
      if (!p) return;
      syncDraftFields();
      base = C.normalizeBase($("apiBase").value);
      headers = authHeaders($("apiKey").value);
    } catch (error) { toast(error.message); return; }
    // Capture providerId, controller and input credentials so a stale response can never
    // overwrite a different source's model list or UI.
    const token = { controller: new AbortController(), providerId: p.id, base, auth: headers };
    if (base.startsWith("http:")) {
      askConfirm("即将通过未加密 HTTP 发送密钥。确认这是可信的接口地址吗？", () => startFetchModels(token));
      return;
    }
    startFetchModels(token);
  }
  function tokenMatchesInputs(token) {
    const p = draftProvider(token.providerId);
    if (!p || draftSelectedId !== token.providerId) return false;
    try {
      return C.normalizeBase($("apiBase").value) === token.base &&
        authHeaders($("apiKey").value).Authorization === token.auth.Authorization;
    } catch (_) { return false; }
  }
  async function startFetchModels(token) {
    if (fetchToken) { abortFetch(); return; }
    fetchToken = token;
    $("fetchModels").disabled = true; $("fetchModels").innerHTML = icon("loader-circle") + "<span>获取中</span>"; icons();
    $("fetchResult").className = "fetch-result"; $("fetchResult").textContent = "正在连接模型接口...";
    try {
      const response = await transport({ url: token.base + "/models", method: "GET", headers: token.auth, stream: false }, token.controller.signal);
      if (fetchToken !== token || !tokenMatchesInputs(token)) return;
      if (response.status < 200 || response.status >= 300) throw new Error(C.errorMessage(response.status, response.body));
      const models = C.parseModels(response.body);
      if (fetchToken !== token || !tokenMatchesInputs(token)) return;
      const p = draftProvider(token.providerId);
      // Refresh only replaces the full model cache; checked preferences (p.selectedModels),
      // display mode and the current default model are never auto-added or overwritten here.
      p.models = models; p.modelsBase = token.base;
      if (!models.includes($("modelInput").value) && models.length) $("modelInput").value = models[0];
      syncDraftFields();
      renderModelFilterMode(); $("fetchResult").className = "fetch-result success";
      $("fetchResult").textContent = models.length ? "连接成功 · 获取到 " + models.length + " 个模型" : "连接成功，但列表为空；可手动填写模型 ID";
    } catch (error) {
      if (fetchToken === token && error.name !== "AbortError") { $("fetchResult").className = "fetch-result error"; $("fetchResult").textContent = error.message; }
    } finally {
      // Controller identity guard: only the active fetch may reset shared UI state.
      if (fetchToken === token) { fetchToken = null; resetFetchButton(); }
    }
  }
  function invalidateModels() {
    syncDraftFields();
    abortFetch();
    const p = draftProvider();
    if (p) { p.models = []; p.modelsBase = ""; }
    // Checked preferences are kept; with an empty cache they are hidden until the next fetch.
    renderModelFilterMode();
    $("fetchResult").className = "fetch-result"; $("fetchResult").textContent = "连接信息已修改，请重新获取模型；也可手动填写模型 ID";
  }
  function openPicker() {
    if (currentGeneration()) { toast("请先停止生成，再切换模型"); return; }
    const chat = activeChat();
    const activeCfg = effectiveConfig(chat);
    const groups = state.providers.map(p => ({
      p, host: hostOf(p.baseUrl), models: visibleModels(p, chat)
    }));
    const total = groups.reduce((n, g) => n + g.models.length, 0);
    if (!total) {
      const filtered = state.providers.some(p => modeOf(p) === "selected");
      $("pickerList").innerHTML = '<p class="picker-empty">' + (filtered
        ? "「仅显示已选」模式下没有勾选的可用模型。前往设置搜索并勾选，或切换为「全部」模式。"
        : "还没有可用模型。先在设置中填写接口地址和密钥，再获取模型。") + '</p><button type="button" class="picker-empty-action" id="pickerEmptySettings">' + icon("settings-2") + " 前往设置配置模型</button>";
    } else {
      $("pickerList").innerHTML = groups.filter(g => g.models.length).map(g =>
        '<div class="picker-group" data-provider="' + esc(g.p.id) + '">' +
          '<div class="picker-group-title"><strong>' + esc(g.p.name) + '</strong><small>' + esc(g.host) + '</small></div>' +
          g.models.map(m => {
            const sel = activeCfg && activeCfg.providerId === g.p.id && activeCfg.model === m;
            return '<button class="picker-item ' + (sel ? "selected" : "") + '" data-provider="' + esc(g.p.id) + '" data-pick="' + esc(m) + '">' + icon("box") + "<span>" + esc(m) + "</span>" + (sel ? icon("check") : "") + "</button>";
          }).join("") +
        '</div>'
      ).join("");
    }
    $("pickerBackdrop").classList.add("show"); $("pickerBackdrop").setAttribute("aria-hidden", "false"); icons(); $("closePicker").focus();
  }
  function closePicker() { $("pickerBackdrop").classList.remove("show"); $("pickerBackdrop").setAttribute("aria-hidden", "true"); }
  async function copy(text) {
    try { if (native) native.copy(text); else await navigator.clipboard.writeText(text); toast("已复制"); } catch (_) { toast("复制失败，请长按选择文字"); }
  }
  $("openSidebar").onclick = openSidebar; $("closeSidebar").onclick = closeSidebar; $("scrim").onclick = closeSidebar;
  $("newChatSidebar").onclick = newChat; $("newChatTop").onclick = newChat;
  $("sidebarSettings").onclick = openSettings; $("topSettings").onclick = openSettings;
  $("closeSettings").onclick = closeSettings; $("cancelSettings").onclick = closeSettings;
  $("saveSettings").onclick = saveSettings; $("fetchModels").onclick = fetchModels;
  $("providerSelect").onchange = () => switchDraftProvider($("providerSelect").value);
  $("addProvider").onclick = addProvider; $("duplicateProvider").onclick = duplicateProvider; $("deleteProvider").onclick = deleteProvider;
  $("modelPicker").onclick = openPicker; $("closePicker").onclick = closePicker; $("pickerSettings").onclick = openSettings;
  $("toggleKey").onclick = () => { $("apiKey").type = $("apiKey").type === "password" ? "text" : "password"; };
  $("customParams").onchange = () => $("advancedRow").classList.toggle("show", $("customParams").checked);
  $("searchInput").oninput = renderSidebar;
  $("providerName").oninput = () => { syncDraftFields(); renderProviderSelect(); };
  $("apiBase").oninput = invalidateModels; $("apiKey").oninput = invalidateModels;
  $("modelInput").oninput = () => { if (draftSelectedId) settingsTouchedModels?.add(draftSelectedId); syncDraftFields(); fillModelChips(); renderModelCheckList(); };
  $("messageInput").oninput = () => { saveComposerDraft(); resizeComposer(); };
  $("sendButton").onclick = send;
  for (const [id, mode] of [["webSearchPill", "qwen"], ["gptSearchPill", "gpt"]]) {
    $(id).onclick = () => { if (!$(id).disabled) setWebSearchArmed(webSearchArmed === mode ? "" : mode); };
  }
  $("pickAttachments").onclick = () => setAttachmentOptions($("attachmentOptions").hidden);
  $("attachmentOptions").onclick = event => {
    const button = event.target.closest("[data-attachment-mode]");
    if (button) pickAttachments(button.dataset.attachmentMode);
  };
  document.addEventListener("click", event => {
    if (!event.target.closest("#attachmentOptions, #pickAttachments")) setAttachmentOptions(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !$("attachmentOptions").hidden) { setAttachmentOptions(false); $("pickAttachments").focus(); }
  });
  for (const id of ["attachmentInput", "photoInput", "screenshotInput", "cameraInput"]) $(id).onchange = handleBrowserFiles;
  $("attachmentDraft").onclick = event => {
    const editBtn = event.target.closest("[data-edit-attachment]");
    if (editBtn) { openImageEditor(currentDraft(), Number(editBtn.dataset.editAttachment)); return; }
    const btn = event.target.closest("[data-remove-attachment]");
    if (btn) { currentDraft().files?.splice(Number(btn.dataset.removeAttachment), 1); renderAttachmentDraft(); }
  };
  $("imageEditorClose").onclick = closeImageEditor;
  $("imageEditorCancel").onclick = closeImageEditor;
  $("imageEditorApply").onclick = applyImageEditor;
  $("imageEditorFlipH").onclick = () => toggleImageFlip("h");
  $("imageEditorFlipV").onclick = () => toggleImageFlip("v");
  $("imageEditorReset").onclick = resetImageEditor;
  $("imageEditorBackdrop").onclick = event => { if (event.target === $("imageEditorBackdrop")) closeImageEditor(); };
  $("imageEditorBackdrop").querySelectorAll("[data-crop-aspect]").forEach(btn => { btn.onclick = () => setEditorAspect(btn.dataset.cropAspect); });
  $("imageEditorStage").addEventListener("pointerdown", editorPointerDown);
  $("imageEditorStage").addEventListener("pointermove", editorPointerMove);
  $("imageEditorStage").addEventListener("pointerup", editorPointerUp);
  $("imageEditorStage").addEventListener("pointercancel", editorPointerUp);
  $("messageInput").onkeydown = event => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !matchMedia("(pointer: coarse)").matches) { event.preventDefault(); send(); } };
  $("conversationContent").addEventListener("scroll", () => { const el = $("conversationContent"); streamFollow = el.scrollHeight - el.scrollTop - el.clientHeight < 100; });
  $("conversationList").onclick = event => { const remove = event.target.closest("[data-delete]"); if (remove) { deleteChat(remove.dataset.delete); return; } const chat = event.target.closest("[data-chat]"); if (chat) activateChat(chat.dataset.chat); };
  $("conversationList").onkeydown = event => { if (["Enter", " "].includes(event.key) && event.target.matches("[data-chat]")) { event.preventDefault(); activateChat(event.target.dataset.chat); } };
  $("messages").onclick = event => {
    const prompt = event.target.closest("[data-prompt]");
    if (prompt) { $("messageInput").value = prompts[Number(prompt.dataset.prompt)][4]; saveComposerDraft(); resizeComposer(); $("messageInput").focus(); return; }
    const delBtn = event.target.closest("[data-delete-msg]");
    if (delBtn) {
      const chat = activeChat();
      if (chat && !currentGeneration()) {
        const run = activeRun();
        if (run) finishDisplay(run);
        if (sentAttachments.get(chat.id)?.id === delBtn.dataset.deleteMsg) sentAttachments.delete(chat.id);
        chat.messages = chat.messages.filter(m => m.id !== delBtn.dataset.deleteMsg);
        renderMessages(true); renderSidebar(); snapshot();
      }
      return;
    }
    const copyBtn = event.target.closest("[data-copy]"); if (copyBtn) { const msg = activeChat()?.messages.find(m => m.id === copyBtn.dataset.copy); if (msg) copy(msg.content); return; }
    if (event.target.closest("[data-retry]")) { retry(); return; }
    const link = event.target.closest("a");
    if (link) {
      event.preventDefault();
      try {
        const url = new URL(link.getAttribute("href"));
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
        if (native?.openLink) native.openLink(url.href);
        else window.open(url.href, "_blank", "noopener,noreferrer");
      } catch (_) { toast("无法打开此链接"); }
    }
  };
  $("modelFilterMode").onclick = event => { const btn = event.target.closest("[data-mode]"); if (btn) setModelFilterMode(btn.dataset.mode); };
  $("modelSearchInput").oninput = renderModelCheckList;
  $("modelCheckList").onchange = event => {
    const el = event.target.closest("[data-select-model]");
    if (!el) return;
    const p = draftProvider();
    if (!p) return;
    const set = selectedModelSet(p);
    if (el.checked) set.add(el.dataset.selectModel);
    else set.delete(el.dataset.selectModel);
    // Keep a stable list order (cached models, hand-typed default, then vanished checked models)
    // so checked preferences of models absent from a refreshed list are never lost.
    const order = [...new Set([...(p.models || []), p.model, ...(p.selectedModels || [])])];
    p.selectedModels = order.filter(m => set.has(m));
    // Checking a model is an explicit intent to filter: switch from the default "all" mode to
    // "selected" so checking + saving takes effect without manually toggling the mode button.
    // Explicitly choosing "all" afterwards still restores the full list.
    if (el.checked && modeOf(p) === "all") {
      p.modelFilterMode = "selected";
      renderModelModeButtons();
    }
    fillModelChips();
  };
  $("modelChips").onclick = event => {
    if (event.target.closest("#modelChipsShowAll")) { setModelFilterMode("all"); return; }
    const el = event.target.closest("[data-model]");
    if (el) { if (draftSelectedId) settingsTouchedModels?.add(draftSelectedId); $("modelInput").value = el.dataset.model; syncDraftFields(); fillModelChips(); }
  };
  $("pickerList").onclick = event => {
    if (currentGeneration()) return;
    if (event.target.closest("#pickerEmptySettings")) { openSettings(); return; }
    const el = event.target.closest("[data-pick]");
    if (!el) return;
    const p = state.providers.find(x => x.id === el.dataset.provider);
    if (!p) return;
    const model = el.dataset.pick;
    const chat = activeChat();
    if (chat) { chat.providerId = p.id; chat.model = model; }
    else { state.settings.selectedProviderId = p.id; p.model = model; mirrorSettings(); }
    setWebSearchArmed(false);
    snapshot(); renderHeader(); closePicker();
  };
  $("settingsBackdrop").onclick = event => { if (event.target === $("settingsBackdrop")) closeSettings(); };
  $("pickerBackdrop").onclick = event => { if (event.target === $("pickerBackdrop")) closePicker(); };
  $("confirmBackdrop").onclick = event => { if (event.target === $("confirmBackdrop")) closeConfirm(); };
  $("confirmCancel").onclick = closeConfirm;
  $("confirmOk").onclick = () => { const callback = confirmCallback; closeConfirm(); callback?.(); };
  window.onNativeBack = () => {
    if ($("imageEditorBackdrop").classList.contains("show")) { closeImageEditor(); return true; }
    if ($("confirmBackdrop").classList.contains("show")) { closeConfirm(); return true; }
    if ($("pickerBackdrop").classList.contains("show")) { closePicker(); return true; }
    if ($("settingsBackdrop").classList.contains("show")) { closeSettings(); return true; }
    if ($("sidebar").classList.contains("open")) { closeSidebar(); return true; }
    return false;
  };
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") window.onNativeBack();
    if (event.key === "Tab") {
      const modal = document.querySelector(".image-editor-backdrop.show .image-editor, .confirm-backdrop.show .confirm-modal, .picker-backdrop.show .picker-modal, .modal-backdrop.show .settings-modal");
      if (!modal) return;
      const focusables = [...modal.querySelectorAll("button,input,textarea,select")].filter(el => !el.disabled && el.offsetParent !== null);
      const first = focusables[0], last = focusables.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("pagehide", snapshot);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    for (const run of runs.values()) if (run.netDone) finishDisplay(run);
    snapshot();
  });
  applyTheme(); render();
  if (storageBlocked) {
    showStorageResetBanner();
    setTimeout(() => toast("原有本地记录无法读取，已暂停保存以保护数据。可重启重试，或确认后重置本地数据。"), 600);
  }
})();
