/* Mock Android WebView bridge for end-to-end tests (browser + jsdom). */
(function (root) {
  "use strict";
  const calls = [];
  const requests = [];
  const saved = [];
  let state = "";
  const mock = {
    calls,
    requests,
    saved,
    getState: () => state,
    setState: value => { state = value; },
    onRequest: null,
    emit: event => { if (typeof root.NativeEvents === "function") root.NativeEvents(event); },
    reset: () => { calls.length = 0; requests.length = 0; saved.length = 0; state = ""; mock.onRequest = null; },
    respond: (id, type, extra) => mock.emit(Object.assign({ id, type }, extra || {}))
  };
  root.__mock = mock;
  root.Android = {
    loadState: () => state,
    saveState: json => { state = String(json); calls.push(["saveState", json]); saved.push(json); },
    setTheme: theme => calls.push(["setTheme", theme]),
    resetState: () => { calls.push(["resetState"]); state = ""; mock.emit({ id: "storage", type: "storage-reset" }); return true; },
    request: json => {
      let req;
      try { req = JSON.parse(json); } catch (e) { calls.push(["request", json]); return; }
      calls.push(["request", req]);
      requests.push(req);
      if (typeof mock.onRequest === "function") mock.onRequest(req);
    },
    cancel: id => calls.push(["cancel", id]),
    pickAttachments: (id, mode) => calls.push(["pickAttachments", id, mode]),
    copy: text => calls.push(["copy", text]),
    openLink: url => calls.push(["openLink", url])
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
