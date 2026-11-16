/**
 * Masking, ported from the console's own source.
 *
 * Source: https://github.com/yetone/magpie — internal/gui/assets/app.js, the `accountNames`
 * block and the `hideAccounts` IIFE (lines 24390-24664 in the shipped app.js). It is one
 * self-contained unit: the account names the API named, the pattern that finds them in text
 * and tooltips, the blurred stand-ins, the per-provider "shown" set behind each eye, and the
 * one switch stored in `magpie.maskEmails` that every page's button shares.
 *
 * Only the environment around it changed: the console's `mode` is "window" here (the panel
 * shows the switches), and `$`, `el`, `svg`, `t`, `state`, `quotas`, `providers` come from the
 * globals this page already loads.
 */

export function maskModuleSource() {
  return String.raw`// ---- masking: ported from the console's app.js (yetone/magpie) ----
const accountNames = new Set();
const NOT_ACCOUNTS = new Set(["default", "own", "desktop", "account", "main", "local", "unknown", "none", "free", "pro", "api key", "signed in"]);
const nameLike = (s) => [...s].length > 1 || /^(?!\p{ASCII})\p{L}$/u.test(s);
function noteAccount(s) {
  if (typeof s !== "string") return;
  s = s.trim();
  if (nameLike(s) && s.length <= 80 && !/[\n\r]/.test(s)) accountNames.add(s);
}
function noteAccounts(x, depth = 0) {
  if (!x || typeof x !== "object" || depth > 8) return;
  if (Array.isArray(x)) { for (const v of x) noteAccounts(v, depth + 1); return; }
  for (const k in x) {
    if (!Object.hasOwn(x, k)) continue;
    const v = x[k];
    if (typeof v === "string") {
      if (k === "user" || k === "account" || (k === "alias" && !x.named) || (k === "who" && x.kind === "account")) noteAccount(v);
    } else if (k === "who" && x.kind === "account" && Array.isArray(v)) for (const w of v) noteAccount(w);
    else if (v && typeof v === "object") noteAccounts(v, depth + 1);
  }
}
window.noteAccounts = noteAccounts;

function installHideAccounts() {
  if (window.hideAccounts) return true;
  const EYE = "M2 12s3.5-8 10-8 10 8 10 8-3.5 8-10 8-10-8-10-8zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z";
  const EYE_OFF = "M9.9 4.2A10.4 10.4 0 0 1 12 4c6.5 0 10 8 10 8a17.6 17.6 0 0 1-2.2 3.2M6.6 6.6C3.9 8.4 2 12 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20";
  const EMAIL = /[\w.+*•-]+@[\w*•-]+(?:\.[\w*•-]+)+/g, IS_EMAIL = new RegExp("^" + EMAIL.source + "$");
  const dots = (s) => { let h = 7; return s.replace(/[^@.]/g, (c) => (h = (h * 31 + c.charCodeAt(0)) >>> 0, "aeiounrstlcmdh"[h % 14])); };
  const esc = (s) => s.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
  function names() {
    const all = new Set(accountNames), not = new Set(NOT_ACCOUNTS);
    for (const p of providers?.providers || []) {
      for (const n of [p.id, p.name, p.account?.agentName, p.account?.agent]) if (n) not.add(String(n).toLowerCase());
      if (p.account) { all.add((p.account.user || "").trim()); for (const l of p.account.logins || []) all.add((l.user || "").trim()); }
      for (const n of Object.values(p.accountUsers || {})) all.add(String(n).trim());
    }
    for (const p of providers?.plugins || []) for (const n of [p.id, p.pid, p.name]) if (n) not.add(String(n).toLowerCase());
    for (const q of quotas || []) {
      for (const n of [q.provider, q.name, q.plan]) if (n) not.add(String(n).toLowerCase());
      all.add((q.user || "").trim());
      if (q.alias && !q.named && q.alias !== q.seat) all.add(q.alias.trim());
    }
    for (const a of state?.agents || []) for (const n of [a.id, a.name]) if (n) not.add(String(n).toLowerCase());
    return [...all].filter((n) => nameLike(n) && !IS_EMAIL.test(n) && !not.has(n.toLowerCase().replace(/ \(\d+\)$/, ""))).sort((a, b) => b.length - a.length);
  }
  let findKey = null, find = EMAIL;
  function finder() {
    const ns = names(), key = ns.join("\n");
    if (key !== findKey) {
      findKey = key;
      const at = (n) => n.includes("@");
      find = ns.length ? new RegExp([...ns.filter(at).map(esc), EMAIL.source, ...ns.filter((n) => !at(n)).map(esc)].join("|"), "g") : EMAIL;
    }
    return find;
  }
  const WORD = /[A-Za-z0-9_]/, JOIN = /[-.]/;
  const joined = (s, i, step) => WORD.test(s[i] || "") || (JOIN.test(s[i] || "") && WORD.test(s[i + step] || ""));
  const inWord = (s, i, end) => /[\p{L}\p{N}]$/u.test(s.slice(0, i)) || /^[\p{L}\p{N}]/u.test(s.slice(end));
  const shown = new Set(), low = (x) => String(x).trim().toLowerCase(), sk = (p, k) => p + "\n" + low(k);
  const isShown = (k, e) => {
    if (!shown.size) return false;
    for (; e && e !== document.body; e = e.parentElement) { const b = e.querySelector?.(":scope>.acct-eye,:scope>*>.acct-eye"); if (b?._p) return shown.has(sk(b._p, k)); }
    return [...shown].some((s) => s.endsWith("\n" + low(k)));
  };
  function* hits(s, re, at) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      if (isShown(m[0], at)) continue;
      const name = !m[0].includes("@"), end = m.index + m[0].length;
      if (name && ((WORD.test(m[0][0]) && joined(s, m.index - 1, -1)) || (WORD.test(m[0].at(-1)) && joined(s, end, 1)))) continue;
      if (name && [...m[0]].length < 2 && inWord(s, m.index, end)) continue;
      yield m;
    }
  }
  const OBS = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["title"] };
  const SKIP = new Set(["SCRIPT", "STYLE", "OPTION", "TEXTAREA"]);
  const KEEP = "[data-no-pii]";
  const NAMELESS = "#sessionsPane, #contextPane";
  const LABELS = ".own-name, .plan, .acct-plan, .model-value, .subscription-head > b", TIPS = ".plan, .acct-plan, .model-value";
  const sw = [["magpie.maskEmails", ["#rtMask", "#usageMask", "#pvMask"]]].map(([k, bs]) => {
    let c = null, p = null;
    try { c = localStorage.getItem(k); p = localStorage.getItem("magpie.maskProviders"); } catch {}
    if (p !== null) {
      c = c === "1" || p === "1" ? "1" : "0";
      try { localStorage.setItem(k, c); localStorage.removeItem("magpie.maskProviders"); } catch {}
    }
    return { k, c, on: c === null ? true : c === "1", btns: bs.map((b) => $(b)).filter(Boolean) };
  });
  const cur = () => sw[0];
  let masked = false;
  const page = (() => {
    const view = document.body;
    function mask(root = view) {
      const all = finder(), reOf = (e) => e?.closest(NAMELESS) || e?.closest?.(LABELS) ? EMAIL : all;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found = [];
      for (let n; (n = walk.nextNode());) {
        if (!n.data || SKIP.has(n.parentElement?.tagName) || n.parentElement?.closest(".pii, " + KEEP)) continue;
        const re = reOf(n.parentElement);
        re.lastIndex = 0;
        if (re.test(n.data)) found.push(n);
      }
      for (const n of found) {
        const bits = [];
        let last = 0;
        for (const m of hits(n.data, reOf(n.parentElement), n.parentElement)) {
          if (m.index > last) bits.push(n.data.slice(last, m.index));
          const s = el("span", "pii", dots(m[0]));
          s.dataset.raw = m[0];
          bits.push(s);
          last = m.index + m[0].length;
        }
        if (!last) continue;
        if (last < n.data.length) bits.push(n.data.slice(last));
        if (bits.length > 1) { const run = el("span", "pii-run"); run.append(...bits); n.replaceWith(run); }
        else n.replaceWith(...bits);
      }
      for (const e of [root, ...root.querySelectorAll("[title]")]) {
        if (!e.dataset || "piiTitle" in e.dataset || !e.title || e.closest(KEEP)) continue;
        let out = "", last = 0;
        for (const m of hits(e.title, e.matches?.(TIPS) || e.closest?.(NAMELESS) ? EMAIL : all, e)) {
          out += e.title.slice(last, m.index) + m[0].replace(m[0].includes("@") ? /[^@.]/g : /./gu, "•");
          last = m.index + m[0].length;
        }
        if (!last) continue;
        e.dataset.piiTitle = e.title;
        e.title = out + e.title.slice(last);
      }
    }
    function unmask() {
      for (const s of view.querySelectorAll(".pii")) s.replaceWith(s.dataset.raw);
      for (const r of view.querySelectorAll(".pii-run")) r.replaceWith(r.textContent);
      view.normalize();
      for (const e of view.querySelectorAll("[data-pii-title]")) { e.title = e.dataset.piiTitle; delete e.dataset.piiTitle; }
    }
    const watch = new MutationObserver((recs) => {
      if (!masked) return;
      watch.disconnect();
      const roots = new Set();
      for (const r of recs) {
        const e = r.target.nodeType === Node.TEXT_NODE ? r.target.parentElement : r.target;
        if (e?.isConnected) roots.add(e);
      }
      for (const e of roots) if (![...roots].some((o) => o !== e && o.contains(e))) mask(e);
      watch.observe(view, OBS);
    });
    return (on) => {
      masked = on;
      view.classList.toggle("masked", on);
      if (on) { watch.disconnect(); unmask(); mask(); watch.observe(view, OBS); }
      else { watch.disconnect(); unmask(); }
    };
  })();
  function setMasked(s, on, keep) {
    s.on = on;
    if (!keep) { s.c = on ? "1" : "0"; try { localStorage.setItem(s.k, s.c); } catch {} }
    for (const btn of s.btns) {
      btn.setAttribute("aria-pressed", String(on));
      btn.querySelector("path").setAttribute("d", on ? EYE_OFF : EYE);
      const label = btn.querySelector("[data-t]");
      label.dataset.en = on ? "Accounts hidden" : "Hide accounts";
      label.textContent = t(label.dataset.en);
      btn.dataset.enTitle = on ? "Accounts are masked for a screenshot — click to show them"
        : "Mask the accounts on every page — email addresses and account names — for a screenshot to share";
      btn.title = t(btn.dataset.enTitle);
    }
    page(cur().on);
  }
  for (const s of sw) for (const btn of s.btns) btn.onclick = () => {
    setMasked(s, !s.on);
    document.body.classList.add("masking");
    clearTimeout(btn._t);
    btn._t = setTimeout(() => document.body.classList.remove("masking"), 450);
  };
  const kin = (u, pid) => {
    const k = [u];
    for (const p of providers?.providers || []) if (p.id === pid) for (const m of [p.accountNames, p.accountUsers]) for (const [a, n] of Object.entries(m || {})) if (a === low(u) || n === u) k.push(a, n);
    for (const q of quotas || []) if (q.provider === pid && (q.user === u || q.alias === u)) k.push(q.user, q.alias);
    return k.filter(Boolean).map((x) => sk(pid, x));
  };
  const paintEye = (b) => {
    const on = shown.has(sk(b._p, b._u));
    b.setAttribute("aria-pressed", on);
    b.title = t(on ? "Hide this account" : "Show this account");
    b.querySelector("path").setAttribute("d", on ? EYE : EYE_OFF);
  };
  const redraw = () => {
    document.querySelectorAll(".acct-eye").forEach(paintEye);
    if (masked) page(true);
  };
  window.hideAccounts = {
    eye: (u, p) => {
      const b = el("button", "acct-eye");
      b._u = u;
      b._p = p;
      b.setAttribute("aria-label", t("Show this account"));
      b.append(svg("", 13, 2));
      b.firstChild.setAttribute("viewBox", "0 0 24 24");
      paintEye(b);
      b.onclick = (e) => {
        e.stopPropagation();
        const on = !shown.has(sk(p, u));
        for (const k of kin(u, p)) on ? shown.add(k) : shown.delete(k);
        redraw();
      };
      return b;
    },
    closed: () => { if (shown.size) { shown.clear(); redraw(); } },
    on: () => sw[0].on,
    set: (on) => { for (const s of sw) setMasked(s, on); },
    follow: (personal) => { for (const s of sw) if (s.c === null && personal !== s.on) setMasked(s, personal, true); },
    page: () => { if (cur().on !== masked) page(cur().on); },
  };
  window.addEventListener("storage", (e) => {
    const s = sw.find((x) => x.k === e.key);
    if (!s) return;
    s.c = e.newValue;
    if ((e.newValue === "1") !== s.on) setMasked(s, e.newValue === "1", true);
  });
  for (const s of sw) setMasked(s, s.on, true);
  return true;
}
`;
}
