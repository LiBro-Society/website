(() => {
  const API_BASE = "https://libro-proxy.vercel.app/api";
  const API_URL = API_BASE + "/chat";
  const REPLIES_URL = API_BASE + "/replies";
  const SEND_LAST = 12;
  const KEEP_LAST = 40;
  const TIMEOUT_MS = 30000;
  const STORE_KEY = "libro-chat-v2";
  const OLD_STORE_KEY = "libro-chat-v1";

  function welcome(hour = new Date().getHours()) {
    if (hour >= 5 && hour < 11) return "Hey, early start today? What's going on?";
    if (hour >= 11 && hour < 14) return "Hey, taking a little break? What's going on?";
    if (hour >= 14 && hour < 18) return "Hey, how's the day treating you so far?";
    if (hour >= 18 && hour < 22) return "Hey, long day? Come sit for a bit. What's going on?";
    return "Hey, still up? Me too. What's going on?";
  }
  const TROUBLE =
    "Something went wrong on my side. Please try again, or reach us on Telegram at t.me/LiBro_Society.";
  const TOO_SLOW =
    "That's taking longer than usual. Please try again, or reach us on Telegram at t.me/LiBro_Society.";
  const HUMAN_LABEL = "LiBro angel";
  const PAUSED_NOTE = "A LiBro angel will answer you here.";

  const chatBox = document.getElementById("chat-box");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("user-input");
  const sendBtn = document.getElementById("send-btn");
  const newChatBtn = document.getElementById("new-chat");

  let { messages, cid, lastReplyId, lastActive, inbox } = load();
  let sending = false;
  let typingEl = null;
  let failed = null;
  let stickToBottom = true;
  let pollTimer = null;
  let polling = false;

  function cleanList(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map(m => {
        const out = { role: m.role, content: m.content };
        if (m.role === "assistant" && m.human === true) {
          out.human = true;
          if (Number.isSafeInteger(m.id)) out.id = m.id;
        }
        return out;
      })
      .slice(-KEEP_LAST);
  }

  function load() {
    const empty = { messages: [], cid: null, lastReplyId: 0, lastActive: 0, inbox: false };
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (saved && typeof saved === "object") {
        return {
          messages: cleanList(saved.messages),
          cid: typeof saved.cid === "string" && /^[0-9a-f]{32}$/.test(saved.cid) ? saved.cid : null,
          lastReplyId: Number.isSafeInteger(saved.lastReplyId) && saved.lastReplyId > 0 ? saved.lastReplyId : 0,
          lastActive: Number(saved.lastActive) || 0,
          inbox: saved.inbox === true
        };
      }
    } catch (e) {}
    try {
      const old = cleanList(JSON.parse(sessionStorage.getItem(OLD_STORE_KEY) || "[]"));
      if (old.length) return { ...empty, messages: old, lastActive: Date.now() };
    } catch (e) {}
    return empty;
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        messages: messages.slice(-KEEP_LAST), cid, lastReplyId, lastActive, inbox
      }));
      sessionStorage.removeItem(OLD_STORE_KEY);
    } catch (e) {}
  }

  function clearSaved() {
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
    try { sessionStorage.removeItem(OLD_STORE_KEY); } catch (e) {}
  }

  function newConversationId() {
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    } catch (e) {
      return null;
    }
  }

  const LINK_RE = /(https?:\/\/[^\s<>"']+|\b(?:t\.me|libro\.gives)\/[^\s<>"']*)/gi;

  function fillWithLinks(container, text) {
    let last = 0;
    for (const m of text.matchAll(LINK_RE)) {
      let url = m[0];
      const isFull = /^https?:\/\//i.test(url);
      const before = text[m.index - 1];
      if (!isFull && before && /[\w.@\/-]/.test(before)) continue;
      const trailing = url.match(/[.,!?;:)\]]+$/);
      if (trailing) url = url.slice(0, -trailing[0].length);
      if (!url) continue;

      container.append(text.slice(last, m.index));
      const a = document.createElement("a");
      a.href = isFull ? url : "https://" + url;
      a.textContent = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      container.append(a);
      last = m.index + url.length;
    }
    container.append(text.slice(last));
  }

  function scrollToLatest(bubble) {
    if (bubble && bubble.offsetHeight > chatBox.clientHeight) {
      chatBox.scrollTop = bubble.offsetTop - 8;
    } else {
      chatBox.scrollTop = chatBox.scrollHeight;
    }
  }

  function place(el) {
    if (typingEl && typingEl.parentNode === chatBox) chatBox.insertBefore(el, typingEl);
    else chatBox.appendChild(el);
  }

  function addBubble(role, text, human) {
    const el = document.createElement("div");
    el.className = "msg " + (role === "user" ? "user" : "bot") + (human ? " human" : "");
    if (role === "user") {
      el.textContent = text;
    } else {
      if (human) {
        const who = document.createElement("span");
        who.className = "who";
        who.textContent = HUMAN_LABEL;
        el.appendChild(who);
      }
      fillWithLinks(el, text);
    }
    place(el);
    scrollToLatest(el);
    return el;
  }

  function addNotice(text) {
    const el = document.createElement("div");
    el.className = "notice";
    el.textContent = text;
    place(el);
    scrollToLatest(el);
  }

  function showTyping() {
    typingEl = document.createElement("div");
    typingEl.className = "msg bot typing";
    typingEl.setAttribute("role", "status");
    typingEl.setAttribute("aria-label", "LiBro Society is typing");
    typingEl.innerHTML = "<span></span><span></span><span></span>";
    chatBox.appendChild(typingEl);
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  function hideTyping() {
    if (typingEl) typingEl.remove();
    typingEl = null;
  }

  function showError(message, text, userBubble) {
    const el = document.createElement("div");
    el.className = "msg bot error";
    fillWithLinks(el, message);
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "retry-btn";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => {
      if (sending) return;
      clearFailed(true);
      send(text);
    });
    el.appendChild(retry);
    place(el);
    scrollToLatest(el);
    failed = { text, userBubble, errorBubble: el };
  }

  function clearFailed(removeQuestion) {
    if (!failed) return;
    failed.errorBubble.remove();
    if (removeQuestion) failed.userBubble.remove();
    failed = null;
  }

  function updateControls() {
    document.body.classList.toggle("chatting", messages.length > 0);
    newChatBtn.hidden = messages.length === 0;
    newChatBtn.disabled = sending;
    sendBtn.disabled = sending;
    chatBox.setAttribute("aria-busy", sending ? "true" : "false");
  }

  function renderAll() {
    updateControls();
    chatBox.textContent = "";
    failed = null;
    typingEl = null;
    addBubble("bot", welcome());
    messages.forEach(m => addBubble(m.role === "user" ? "user" : "bot", m.content, m.human));
    stickToBottom = true;
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  function pollDelay() {
    const quiet = Date.now() - lastActive;
    if (quiet < 3 * 60 * 1000) return 4000;
    if (quiet < 15 * 60 * 1000) return 15000;
    if (quiet < 2 * 60 * 60 * 1000) return 60000;
    return null;
  }

  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (!inbox || !cid || document.hidden) return;
    const wait = delay === undefined ? pollDelay() : delay;
    if (wait === null) return;
    pollTimer = setTimeout(poll, wait);
  }

  async function poll() {
    pollTimer = null;
    if (!inbox || !cid || polling) return;
    polling = true;
    const askedFor = cid;
    let retryIn;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(REPLIES_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation: cid, after: lastReplyId }),
        signal: controller.signal
      });
      const data = await response.json().catch(() => null);
      if (askedFor !== cid) return;
      if (response.status === 429) retryIn = 60000;
      if (data && data.inbox === false) {
        inbox = false;
        save();
        return;
      }
      if (response.ok && data && Array.isArray(data.replies)) receive(data.replies);
    } catch (e) {}
    finally {
      clearTimeout(timer);
      polling = false;
      schedulePoll(retryIn);
    }
  }

  function receive(replies) {
    const seen = new Set(messages.filter(m => m.human && m.id).map(m => m.id));
    const fresh = replies
      .filter(r => r && Number.isSafeInteger(r.id) && r.id > lastReplyId && !seen.has(r.id) &&
        typeof r.text === "string" && r.text.trim())
      .sort((a, b) => a.id - b.id);
    if (!fresh.length) return;
    for (const r of fresh) {
      messages.push({ role: "assistant", content: r.text, human: true, id: r.id });
      addBubble("bot", r.text, true);
      lastReplyId = Math.max(lastReplyId, r.id);
    }
    lastActive = Date.now();
    save();
    updateControls();
  }

  async function send(rawText) {
    const text = (rawText || "").trim();
    if (!text || sending) return;

    clearFailed(false);
    sending = true;
    input.value = "";
    if (!cid) cid = newConversationId();
    lastActive = Date.now();
    const userMsg = { role: "user", content: text };
    messages.push(userMsg);
    const userBubble = addBubble("user", text);
    updateControls();
    showTyping();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const forget = () => {
      const i = messages.lastIndexOf(userMsg);
      if (i >= 0) messages.splice(i, 1);
    };

    try {
      const payload = {
        messages: messages.slice(-SEND_LAST).map(m => ({ role: m.role, content: m.content })),
        channel: "web"
      };
      if (cid) payload.conversation = cid;
      const response = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const data = await response.json().catch(() => null);
      hideTyping();
      if (data && data.inbox === true) inbox = true;
      else if (response.ok && data) inbox = false;

      if (response.ok && data && data.paused === true) {
        addNotice(PAUSED_NOTE);
      } else if (response.ok && data && typeof data.reply === "string" && data.reply.trim() && !data.fallback) {
        messages.push({ role: "assistant", content: data.reply });
        addBubble("bot", data.reply);
      } else {
        forget();
        const notice = data && typeof data.reply === "string" && data.reply.trim() ? data.reply : TROUBLE;
        showError(notice, text, userBubble);
      }
    } catch (err) {
      hideTyping();
      forget();
      showError(err && err.name === "AbortError" ? TOO_SLOW : TROUBLE, text, userBubble);
    } finally {
      clearTimeout(timer);
      sending = false;
      lastActive = Date.now();
      save();
      updateControls();
      schedulePoll();
      input.focus();
    }
  }

  form.addEventListener("submit", e => {
    e.preventDefault();
    send(input.value);
  });

  newChatBtn.addEventListener("click", () => {
    if (sending) return;
    messages = [];
    cid = null;
    lastReplyId = 0;
    lastActive = 0;
    inbox = false;
    schedulePoll();
    clearSaved();
    renderAll();
    input.focus();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) schedulePoll();
    else schedulePoll(0);
  });

  window.addEventListener("storage", e => {
    if (e.key !== STORE_KEY || sending) return;
    ({ messages, cid, lastReplyId, lastActive, inbox } = load());
    renderAll();
    schedulePoll();
  });

  renderAll();
  schedulePoll(0);

  const keepAtBottom = () => { if (stickToBottom) chatBox.scrollTop = chatBox.scrollHeight; };
  chatBox.addEventListener("scroll", () => {
    stickToBottom = chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 60;
  });
  if (window.ResizeObserver) new ResizeObserver(keepAtBottom).observe(chatBox);
  window.addEventListener("load", keepAtBottom);
  window.addEventListener("pageshow", keepAtBottom);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(keepAtBottom);
})();
