/**
 * Market Datafeed & Broker Status Panel (Yahoo Finance Default + Upstox Read-Only)
 * Mirrors BackTestAlgo's BrokerStatusPanel UX inside Market Lab with zero raw token exposure.
 */

const STYLE_ID = "df-panel-styles";
let modalEl = null;
let lastStatus = null;
let pollTimer = null;
let isBusy = false;
let feedbackState = null; // { kind: "ok" | "err" | "info", text: string }

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement("style");
  st.id = STYLE_ID;
  st.textContent = `
#df-trigger-btn{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#141a26;font:600 11.5px Inter,system-ui,sans-serif;cursor:pointer;transition:all .15s}
#df-trigger-btn:hover{border-color:#2563eb;color:#2563eb;background:#f8faff}
#df-trigger-btn.upstox{border-color:#86efac;background:#ecfdf5;color:#166534}
#df-trigger-btn.warn{border-color:#fcd34d;background:#fffbeb;color:#92400e}
#df-trigger-btn .df-dot{width:7px;height:7px;border-radius:50%;background:#64748b;display:inline-block}
#df-trigger-btn.upstox .df-dot{background:#16a34a}
#df-trigger-btn.warn .df-dot{background:#d97706}
#df-trigger-btn .df-mini{font:600 10.5px "JetBrains Mono",monospace;opacity:.85}

#df-overlay{position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.52);backdrop-filter:blur(2px);display:none;align-items:center;justify-content:center;padding:18px;font-family:Inter,system-ui,sans-serif}
#df-overlay.open{display:flex}
#df-modal{width:100%;max-width:740px;max-height:92vh;overflow-y:auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 24px 60px rgba(15,23,42,.24);color:#141a26}
.df-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid #e2e8f0;background:#f8fafc;border-radius:12px 12px 0 0}
.df-head h2{margin:0;font:700 15.5px Inter,system-ui,sans-serif;color:#0f172a}
.df-head p{margin:3px 0 0;font:400 12px Inter,system-ui,sans-serif;color:#475569}
.df-close{border:1px solid #cbd5e1;background:#fff;color:#475569;border-radius:6px;width:28px;height:28px;cursor:pointer;font:700 15px Inter,sans-serif;display:inline-flex;align-items:center;justify-content:center}
.df-close:hover{background:#f1f5f9;color:#0f172a}

.df-body{padding:16px 20px 20px;display:flex;flex-direction:column;gap:14px}
.df-banner{padding:9px 12px;border-radius:7px;font:500 12px Inter,system-ui,sans-serif;line-height:1.45;border:1px solid transparent}
.df-banner.ok{background:#ecfdf5;border-color:#86efac;color:#166534}
.df-banner.err{background:#fef2f2;border-color:#fca5a5;color:#991b1b}
.df-banner.info{background:#eff6ff;border-color:#bfdbfe;color:#1e40af}
.df-banner.warn{background:#fffbeb;border-color:#fcd34d;color:#92400e}

.df-cards{display:grid;grid-template-columns:1fr;gap:14px}
.df-card{border:1.5px solid #d9dee6;border-radius:10px;padding:15px 16px;background:#ffffff;transition:border-color .15s}
.df-card.active{border-color:#16a34a;box-shadow:0 0 0 1px rgba(22,163,74,.14)}
.df-card-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.df-card-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.df-card-title h3{margin:0;font:700 14px Inter,system-ui,sans-serif;color:#0f172a}
.df-sub{margin:4px 0 0;font:400 11.8px Inter,system-ui,sans-serif;color:#64748b}

.df-tag{display:inline-flex;align-items:center;padding:2px 7px;border-radius:4px;font:700 10px "JetBrains Mono",monospace;letter-spacing:.35px;text-transform:uppercase}
.df-tag.green{background:#dcfce7;color:#166534;border:1px solid #86efac}
.df-tag.slate{background:#f1f5f9;color:#475569;border:1px solid #cbd5e1}
.df-tag.blue{background:#dbeafe;color:#1d4ed8;border:1px solid #93c5fd}
.df-tag.amber{background:#fef3c7;color:#92400e;border:1px solid #fcd34d}

.df-meta-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:10px;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:7px;font:500 11.5px "JetBrains Mono",monospace;color:#334155}

.df-budget{margin-top:12px;padding:10px 12px;border-radius:8px;border:1px solid #e2e8f0;background:#f8fafc}
.df-budget-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font:600 11.5px Inter,system-ui,sans-serif;color:#0f172a;margin-bottom:6px}
.df-budget-count{font:700 12px "JetBrains Mono",monospace}
.df-bar-track{height:8px;border-radius:4px;background:#e2e8f0;overflow:hidden}
.df-bar-fill{height:100%;border-radius:4px;background:#16a34a;transition:width .25s ease}
.df-bar-fill.mid{background:#d97706}
.df-bar-fill.high{background:#dc2626}
.df-budget-sub{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:6px;font:500 10.8px "JetBrains Mono",monospace;color:#475569}
.df-budget-note{margin-top:5px;font:400 11px Inter,system-ui,sans-serif;color:#64748b}

.df-form{margin-top:12px;padding-top:12px;border-top:1px dashed #cbd5e1;display:flex;flex-direction:column;gap:9px}
.df-label{font:600 12px Inter,system-ui,sans-serif;color:#0f172a}
.df-input{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:500 12px "JetBrains Mono",monospace}
.df-input:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.df-checks{display:flex;align-items:center;gap:16px;flex-wrap:wrap;font:500 11.8px Inter,system-ui,sans-serif;color:#334155}
.df-checks label{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.df-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}

.df-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:600 12px Inter,system-ui,sans-serif;cursor:pointer;transition:all .14s}
.df-btn:hover:not(:disabled){background:#f8fafc;border-color:#94a3b8}
.df-btn:disabled{opacity:.55;cursor:not-allowed}
.df-btn.primary{background:#141a26;border-color:#141a26;color:#fff}
.df-btn.primary:hover:not(:disabled){background:#1e293b}
.df-btn.upstox-act{background:#166534;border-color:#166534;color:#fff}
.df-btn.upstox-act:hover:not(:disabled){background:#15803d}
.df-btn.danger{border-color:#fecaca;color:#b91c1c;background:#fff}
.df-btn.danger:hover:not(:disabled){background:#fef2f2;border-color:#f87171}

.df-quote-box{margin-top:10px;padding:8px 10px;border-radius:7px;background:#f0fdf4;border:1px solid #bbf7d0;font:500 11.5px "JetBrains Mono",monospace;color:#14532d}
`;
  document.head.appendChild(st);
}

function el(tag, attrs = {}, text = "") {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k === "checked") node.checked = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function updateTriggerButton(status) {
  const btn = document.getElementById("df-trigger-btn");
  if (!btn || !status) return;
  btn.textContent = "";
  btn.classList.remove("upstox", "warn");

  const dot = el("span", { class: "df-dot" });
  btn.appendChild(dot);

  const label = el("span");
  if (status.effectiveProvider === "upstox_readonly") {
    btn.classList.add("upstox");
    label.textContent = "Feed: Upstox";
    btn.appendChild(label);
    const b = status.upstox?.sharedBudget;
    if (b) {
      const mini = el("span", { class: "df-mini" }, `${b.requestsLast30m}/${b.maxPer30m}`);
      btn.appendChild(mini);
    }
    btn.title = "Upstox Read-Only active (click to inspect shared 30m API budget or switch to Yahoo)";
  } else if (status.fallbackActive) {
    btn.classList.add("warn");
    label.textContent = "Feed: Yahoo (Fallback)";
    btn.appendChild(label);
    btn.title = status.fallbackReason || "Upstox fallback active — click to update token";
  } else {
    label.textContent = "Feed: Yahoo";
    btn.appendChild(label);
    btn.title = "Yahoo Finance zero-setup default (click to configure Upstox Read-Only Market Data)";
  }
}

async function fetchStatus() {
  try {
    const res = await fetch("/api/datafeed/status", { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    lastStatus = data;
    updateTriggerButton(data);
    if (modalEl && modalEl.classList.contains("open")) {
      renderModalContent();
    }
    return data;
  } catch {
    return null;
  }
}

function setFeedback(kind, text) {
  feedbackState = text ? { kind, text } : null;
  if (modalEl && modalEl.classList.contains("open")) {
    renderModalContent();
  }
}

async function handleSelectProvider(providerId) {
  if (isBusy) return;
  isBusy = true;
  renderModalContent();
  try {
    const res = await fetch("/api/datafeed/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setFeedback("err", data.error || "Unable to switch provider.");
    } else {
      lastStatus = data.status;
      updateTriggerButton(data.status);
      setFeedback(
        "ok",
        providerId === "upstox_readonly"
          ? "Switched to Upstox Read-Only Market Data (batch quotes + v3 cached candles)."
          : "Switched to Yahoo Finance (zero-setup default)."
      );
      window.dispatchEvent(new CustomEvent("datafeed-changed", { detail: data.status }));
    }
  } catch (e) {
    setFeedback("err", e?.message || "Network error switching provider.");
  } finally {
    isBusy = false;
    renderModalContent();
  }
}

async function handleConfigureUpstox(token, verify, activate) {
  if (isBusy) return;
  const clean = (token || "").trim();
  if (!clean) {
    setFeedback("err", "Please paste your Upstox read-only access token first.");
    return;
  }
  isBusy = true;
  setFeedback("info", verify ? "Verifying token via live Nifty 50 Full Market Quote…" : "Saving session token…");
  try {
    const res = await fetch("/api/datafeed/configure", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "upstox_readonly",
        accessToken: clean,
        verify,
        activate,
      }),
    });
    const data = await res.json();
    if (data.status) {
      lastStatus = data.status;
      updateTriggerButton(data.status);
    }
    if (!res.ok || !data.ok) {
      setFeedback("err", data.error || "Upstox token verification failed.");
    } else {
      const v = data.verification;
      const msg = v?.ok
        ? `Token verified via Nifty 50 (LTP ${v.ltp.toLocaleString("en-IN")} · ${v.latencyMs}ms). Stored in server RAM only.`
        : "Upstox read-only token stored in server RAM only.";
      setFeedback("ok", msg);
      window.dispatchEvent(new CustomEvent("datafeed-changed", { detail: data.status }));
    }
  } catch (e) {
    setFeedback("err", e?.message || "Network error configuring Upstox token.");
  } finally {
    isBusy = false;
    renderModalContent();
  }
}

async function handleClearSessionToken() {
  if (isBusy) return;
  isBusy = true;
  renderModalContent();
  try {
    const res = await fetch("/api/datafeed/configure", { method: "DELETE" });
    const data = await res.json();
    if (data.status) {
      lastStatus = data.status;
      updateTriggerButton(data.status);
    }
    setFeedback("ok", "Session token cleared from server RAM. Reverted cleanly to Yahoo Finance.");
    window.dispatchEvent(new CustomEvent("datafeed-changed", { detail: data.status }));
  } catch (e) {
    setFeedback("err", e?.message || "Failed to clear session token.");
  } finally {
    isBusy = false;
    renderModalContent();
  }
}

async function handleTestLiveQuote() {
  if (isBusy) return;
  isBusy = true;
  setFeedback("info", "Testing live Nifty 50 Full Market Quote v2…");
  try {
    const res = await fetch("/api/datafeed/test", { method: "POST" });
    const data = await res.json();
    if (data.status) {
      lastStatus = data.status;
      updateTriggerButton(data.status);
    }
    if (!res.ok || !data.ok) {
      setFeedback("err", data.error || "Live Nifty 50 quote test failed.");
    } else {
      const v = data.verification;
      setFeedback(
        "ok",
        `Live Nifty 50 Quote OK: LTP ${v.ltp.toLocaleString("en-IN")} · Open ${v.open.toLocaleString("en-IN")} · Prev ${v.prevClose.toLocaleString("en-IN")} (${v.latencyMs}ms)`
      );
    }
  } catch (e) {
    setFeedback("err", e?.message || "Network error testing live quote.");
  } finally {
    isBusy = false;
    renderModalContent();
  }
}

function renderModalContent() {
  if (!modalEl) return;
  const box = modalEl.querySelector("#df-modal");
  if (!box) return;

  // Preserve current unsaved input text & checkbox states across periodic status refreshes
  const prevInput = box.querySelector("#df-token-input")?.value || "";
  const prevVerify = box.querySelector("#df-chk-verify") ? box.querySelector("#df-chk-verify").checked : true;
  const prevActivate = box.querySelector("#df-chk-activate") ? box.querySelector("#df-chk-activate").checked : true;

  box.textContent = "";

  const status = lastStatus;

  // Header
  const head = el("div", { class: "df-head" });
  const headLeft = el("div");
  headLeft.appendChild(el("h2", {}, "Market Datafeed Settings"));
  headLeft.appendChild(
    el(
      "p",
      {},
      "Yahoo Finance stays the zero-setup default. Optionally add a read-only Upstox token with shared half-budget rate protection."
    )
  );
  const closeBtn = el("button", { class: "df-close", type: "button", title: "Close" }, "×");
  closeBtn.onclick = closeModal;
  head.appendChild(headLeft);
  head.appendChild(closeBtn);
  box.appendChild(head);

  const body = el("div", { class: "df-body" });

  if (!status) {
    body.appendChild(el("div", { class: "df-banner info" }, "Loading datafeed status…"));
    box.appendChild(body);
    return;
  }

  if (status.fallbackActive && status.fallbackReason) {
    body.appendChild(el("div", { class: "df-banner warn" }, `Automatic Yahoo Fallback Active: ${status.fallbackReason}`));
  }

  if (feedbackState) {
    body.appendChild(el("div", { class: `df-banner ${feedbackState.kind}` }, feedbackState.text));
  }

  const cards = el("div", { class: "df-cards" });

  // ==================== CARD 1: YAHOO FINANCE ====================
  const isYahooEff = status.effectiveProvider === "yahoo";
  const yahooCard = el("div", { class: `df-card${isYahooEff ? " active" : ""}` });
  const yTop = el("div", { class: "df-card-top" });
  const yLeft = el("div");
  const yTitle = el("div", { class: "df-card-title" });
  yTitle.appendChild(el("h3", {}, "Yahoo Finance (Zero-Setup Default)"));
  yTitle.appendChild(
    el("span", { class: `df-tag ${isYahooEff ? "green" : "slate"}` }, isYahooEff ? "ACTIVE" : "STANDBY")
  );
  yTitle.appendChild(el("span", { class: "df-tag blue" }, "NO TOKEN NEEDED"));
  yLeft.appendChild(yTitle);
  yLeft.appendChild(
    el(
      "p",
      { class: "df-sub" },
      "Public NSE equity & index quotes + historical charts. Automatically serves as untouched fallback when no Upstox token is active or if a daily token expires."
    )
  );
  yTop.appendChild(yLeft);

  if (status.activeProvider !== "yahoo") {
    const useYahooBtn = el("button", { class: "df-btn", type: "button", disabled: isBusy }, "Use Yahoo Finance");
    useYahooBtn.onclick = () => handleSelectProvider("yahoo");
    yTop.appendChild(useYahooBtn);
  }
  yahooCard.appendChild(yTop);
  cards.appendChild(yahooCard);

  // ==================== CARD 2: UPSTOX READ-ONLY ====================
  const up = status.upstox;
  const isUpEff = status.effectiveProvider === "upstox_readonly";
  const upCard = el("div", { class: `df-card${isUpEff ? " active" : ""}` });

  const uTop = el("div", { class: "df-card-top" });
  const uLeft = el("div");
  const uTitle = el("div", { class: "df-card-title" });
  uTitle.appendChild(el("h3", {}, "Upstox Read-Only Market Data"));
  if (isUpEff) {
    uTitle.appendChild(el("span", { class: "df-tag green" }, "ACTIVE"));
  } else if (up.tokenExpired) {
    uTitle.appendChild(el("span", { class: "df-tag amber" }, "TOKEN EXPIRED (401)"));
  } else if (up.configured) {
    uTitle.appendChild(el("span", { class: "df-tag blue" }, "CONFIGURED"));
  } else {
    uTitle.appendChild(el("span", { class: "df-tag slate" }, "NOT CONFIGURED"));
  }
  uTitle.appendChild(el("span", { class: "df-tag slate" }, "READ-ONLY · NO ORDERS"));
  uLeft.appendChild(uTitle);
  uLeft.appendChild(
    el(
      "p",
      { class: "df-sub" },
      "Full Market Quote v2 (1 batch call for up to 500 symbols including VWAP) + Historical & Intraday Candles v3 with aggressive local disk caching."
    )
  );
  uTop.appendChild(uLeft);

  if (up.configured && !isUpEff && !up.tokenExpired) {
    const actBtn = el("button", { class: "df-btn upstox-act", type: "button", disabled: isBusy }, "Activate Upstox");
    actBtn.onclick = () => handleSelectProvider("upstox_readonly");
    uTop.appendChild(actBtn);
  }
  upCard.appendChild(uTop);

  // Token metadata strip (never shows raw token!)
  const metaRow = el("div", { class: "df-meta-row" });
  const sourceLabel =
    up.tokenSource === "session"
      ? "Session RAM (never saved to disk)"
      : up.tokenSource === "env"
        ? "Server .env"
        : "None";
  metaRow.appendChild(el("span", {}, `Token: ${up.maskedToken || "—"}`));
  metaRow.appendChild(el("span", {}, `Source: ${sourceLabel}`));
  if (up.verifiedAt) {
    metaRow.appendChild(
      el("span", {}, `Verified: ${new Date(up.verifiedAt).toLocaleTimeString("en-IN", { hour12: false })}`)
    );
  }
  upCard.appendChild(metaRow);

  // Shared 30-Min API Budget Meter
  const b = up.sharedBudget;
  const pct = Math.min(100, Math.max(0, Number(b.utilizationPct) || 0));
  const budgetBox = el("div", { class: "df-budget" });
  const bHead = el("div", { class: "df-budget-head" });
  bHead.appendChild(el("span", {}, "Shared 30-Min API Budget Meter (Concurrent 2-App Cap)"));
  bHead.appendChild(
    el("span", { class: "df-budget-count" }, `${b.requestsLast30m} / ${b.maxPer30m} reqs used (${pct}%)`)
  );
  budgetBox.appendChild(bHead);

  const track = el("div", { class: "df-bar-track" });
  const fillClass = pct >= 85 ? "df-bar-fill high" : pct >= 60 ? "df-bar-fill mid" : "df-bar-fill";
  const fill = el("div", { class: fillClass });
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  budgetBox.appendChild(track);

  const bSub = el("div", { class: "df-budget-sub" });
  bSub.appendChild(el("span", {}, `1s: ${b.requestsLast1s}/${b.maxPer1s} (min ${b.minSpacingMs}ms)`));
  bSub.appendChild(el("span", {}, `1m: ${b.requestsLast1m}/${b.maxPer1m}`));
  bSub.appendChild(el("span", {}, `Cache hits: ${b.cacheHits}`));
  bSub.appendChild(el("span", {}, `429s: ${b.total429s}`));
  budgetBox.appendChild(bSub);

  budgetBox.appendChild(
    el(
      "div",
      { class: "df-budget-note" },
      `Hard-capped at ${b.maxPer30m}/30m & ${b.maxPer1m}/min (<43% of Upstox's 2,000/30m account quota) so BackTestAlgo keeps >55% headroom with zero 429 bans.`
    )
  );
  upCard.appendChild(budgetBox);

  // Live Quote confirmation box (if previously verified)
  if (up.lastLiveQuote) {
    const q = up.lastLiveQuote;
    const qBox = el(
      "div",
      { class: "df-quote-box" },
      `Last Live Nifty 50 Quote: LTP ${Number(q.ltp).toLocaleString("en-IN")} · O ${Number(q.open).toLocaleString("en-IN")} · H ${Number(q.high).toLocaleString("en-IN")} · L ${Number(q.low).toLocaleString("en-IN")} · Prev ${Number(q.prevClose).toLocaleString("en-IN")} (${q.latencyMs}ms)`
    );
    upCard.appendChild(qBox);
  }

  // Paste Read-Only Token Form
  const form = el("form", { class: "df-form" });
  form.appendChild(el("label", { class: "df-label", for: "df-token-input" }, "Paste Read-Only Token (Stored in Server RAM Only)"));

  const input = el("input", {
    id: "df-token-input",
    class: "df-input",
    type: "password",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: "Paste daily Upstox read-only access token (never written to disk or browser storage)…",
  });
  input.value = prevInput;
  form.appendChild(input);

  const checks = el("div", { class: "df-checks" });
  const verifyLbl = el("label");
  const verifyChk = el("input", { id: "df-chk-verify", type: "checkbox", checked: prevVerify });
  verifyLbl.appendChild(verifyChk);
  verifyLbl.appendChild(document.createTextNode("Verify via Live Nifty 50 Full Market Quote"));

  const actLbl = el("label");
  const actChk = el("input", { id: "df-chk-activate", type: "checkbox", checked: prevActivate });
  actLbl.appendChild(actChk);
  actLbl.appendChild(document.createTextNode("Activate immediately"));

  checks.appendChild(verifyLbl);
  checks.appendChild(actLbl);
  form.appendChild(checks);

  const actions = el("div", { class: "df-actions" });
  const saveBtn = el("button", { class: "df-btn primary", type: "submit", disabled: isBusy }, isBusy ? "Working…" : "Save & Verify Token");
  actions.appendChild(saveBtn);

  const testBtn = el(
    "button",
    { class: "df-btn", type: "button", disabled: isBusy || !up.configured },
    "Test Live Quote"
  );
  testBtn.onclick = handleTestLiveQuote;
  actions.appendChild(testBtn);

  const clearBtn = el(
    "button",
    { class: "df-btn danger", type: "button", disabled: isBusy || up.tokenSource !== "session" },
    "Clear Session Token"
  );
  clearBtn.onclick = handleClearSessionToken;
  actions.appendChild(clearBtn);

  form.appendChild(actions);

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const tok = input.value;
    const v = verifyChk.checked;
    const a = actChk.checked;
    input.value = "";
    await handleConfigureUpstox(tok, v, a);
  };

  upCard.appendChild(form);
  cards.appendChild(upCard);

  body.appendChild(cards);
  box.appendChild(body);
}

function ensureModal() {
  if (modalEl) return modalEl;
  modalEl = el("div", { id: "df-overlay", role: "dialog", "aria-modal": "true", "aria-label": "Market Datafeed Settings" });
  const inner = el("div", { id: "df-modal" });
  modalEl.appendChild(inner);
  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalEl.classList.contains("open")) {
      closeModal();
    }
  });
  document.body.appendChild(modalEl);
  return modalEl;
}

function openModal() {
  injectStyles();
  ensureModal();
  feedbackState = null;
  modalEl.classList.add("open");
  renderModalContent();
  fetchStatus();
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(fetchStatus, 10_000);
}

function closeModal() {
  if (modalEl) modalEl.classList.remove("open");
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function mountHeaderTrigger() {
  injectStyles();
  const slot = document.getElementById("datafeed-slot");
  if (!slot) return;
  slot.textContent = "";
  const btn = el("button", { id: "df-trigger-btn", type: "button" });
  btn.appendChild(el("span", { class: "df-dot" }));
  btn.appendChild(el("span", {}, "Feed: Yahoo"));
  btn.onclick = openModal;
  slot.appendChild(btn);

  fetchStatus();
  setInterval(fetchStatus, 30_000);
}

window.DATAFEED_PANEL = {
  open: openModal,
  close: closeModal,
  refresh: fetchStatus,
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountHeaderTrigger);
} else {
  mountHeaderTrigger();
}
