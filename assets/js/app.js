/* ============================================================
   页面逻辑路由：根据 <body data-page="..."> 分发
   依赖：store.js（Store）、qqzone.js
   ============================================================ */

/* ---------- 站点配置 ---------- */
const SITE_CONFIG = {
    repoOwner: "SmarietVan",
    repoName: "SmarietVan.github.io",
    branch: "main",
    commentsRepo: "guestbook-comments",  // 评论以 issue 形式存这里
    approvedLabel: "已通过",              // 打上此 label 的评论才公开展示
};

/* ---------- 通用工具 ---------- */
function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
}

function fmtTime(t) {
    // "2025-01-01 12:00" → "2025年1月1日 12:00"
    const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(t || "");
    if (!m) return t;
    return `${+m[1]}年${+m[2]}月${+m[3]}日${m[4]}`;
}

function toast(msg) {
    document.querySelectorAll(".toast").forEach((t) => t.remove());
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
}

/* 通用模态框：modal(title, bodyHTML) → { mask, close } */
function modal(title, bodyHTML) {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
        <div class="modal">
            <div class="modal-head">${esc(title)}<button class="modal-close">✕</button></div>
            <div class="modal-body"></div>
        </div>`;
    mask.querySelector(".modal-body").innerHTML = bodyHTML;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.querySelector(".modal-close").addEventListener("click", close);
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    return { mask, close };
}

function getQuery(key) {
    return new URLSearchParams(location.search).get(key);
}

const COMMENT_AVATARS = ["🐱", "🐶", "🦊", "🐼", "🐸", "🦁", "🐰", "🐨"];
function avatarOf(name) {
    let h = 0;
    for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0;
    return COMMENT_AVATARS[h % COMMENT_AVATARS.length];
}

/* ============================================================
   站长登录（GitHub Personal Access Token，仅存站长本机浏览器）
   token 只需 Contents 读写权限、仅限本仓库；访客永远接触不到
   ============================================================ */
const Session = {
    KEY: "qqzone-gh-token",
    token: null,
    login: null,

    init() {
        this.token = localStorage.getItem(this.KEY);
    },

    get ready() { return !!this.token; },

    /* 校验 token 有效且是站长本人 */
    async check() {
        if (!this.token) return false;
        try {
            const r = await fetch("https://api.github.com/user", {
                headers: { Authorization: "Bearer " + this.token, Accept: "application/vnd.github+json" },
            });
            if (!r.ok) throw 0;
            const me = await r.json();
            if (me.login !== SITE_CONFIG.repoOwner) {
                toast(`该 token 属于 ${me.login}，不是站长账号`);
                this.logout();
                return false;
            }
            this.login = me.login;
            document.documentElement.classList.add("owner");
            return true;
        } catch {
            this.token = null;
            localStorage.removeItem(this.KEY);
            return false;
        }
    },

    /* 登录弹窗：粘贴 PAT */
    login() {
        const { mask, close } = modal("站长登录（GitHub Token）", `
            <ol style="font-size:13px;color:var(--card-dim);line-height:2;padding-left:18px">
                <li>打开 <a href="https://github.com/settings/tokens/new" target="_blank" rel="noopener">GitHub 新建 token（classic）</a></li>
                <li>Note 随便填，Expiration 建议 90 天</li>
                <li>勾选 <b>public_repo</b> 这一个权限就够了</li>
                <li>生成后把 token 粘贴到下面</li>
            </ol>
            <input type="password" id="patInput" placeholder="ghp_..." autocomplete="off">
            <div class="modal-actions" style="padding:14px 0 0;border:none">
                <button class="btn-blue" id="patOk">验证并登录</button>
            </div>
            <p style="font-size:12px;color:var(--card-dim);margin-top:10px">token 只保存在你自己的浏览器里，用于调用 GitHub API 发文和审核评论，不会上传到任何第三方。</p>`);
        mask.querySelector("#patOk").addEventListener("click", async () => {
            const v = mask.querySelector("#patInput").value.trim();
            if (!v) { toast("请先粘贴 token"); return; }
            Session.token = v;
            const ok = await Session.check();
            if (ok) {
                localStorage.setItem(Session.KEY, v);
                close();
                toast("登录成功，欢迎站长回家！");
                setTimeout(() => location.reload(), 800);
            } else if (Session.token) {
                toast("token 无效或已过期");
                Session.token = null;
            }
        });
    },

    logout() {
        this.token = null;
        this.login = null;
        localStorage.removeItem(this.KEY);
        toast("已退出登录");
    },

    /* ---- 直接调 GitHub Contents API 发文/删文 ---- */
    _headers() {
        return {
            Authorization: "Bearer " + this.token,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
        };
    },
    _api(path) {
        return `https://api.github.com/repos/${SITE_CONFIG.repoOwner}/${SITE_CONFIG.repoName}/contents/${path}`;
    },

    async savePost(path, content) {
        try {
            const exist = await fetch(this._api(path) + "?ref=" + SITE_CONFIG.branch, { headers: this._headers() });
            const body = {
                message: `${exist.ok ? "更新" : "发布"}日志 ${path}`,
                content: btoa(unescape(encodeURIComponent(content))),
                branch: SITE_CONFIG.branch,
            };
            if (exist.ok) body.sha = (await exist.json()).sha;
            const r = await fetch(this._api(path), { method: "PUT", headers: this._headers(), body: JSON.stringify(body) });
            return r.ok ? { ok: true } : { error: (await r.json()).message || ("HTTP " + r.status) };
        } catch (e) {
            return { error: "网络异常：" + e.message };
        }
    },

    /* 删除仓库文件（Contents API） */
    async deleteFile(path, message) {
        try {
            const exist = await fetch(this._api(path) + "?ref=" + SITE_CONFIG.branch, { headers: this._headers() });
            if (!exist.ok) return { error: "文件不存在" };
            const sha = (await exist.json()).sha;
            const r = await fetch(this._api(path), {
                method: "DELETE",
                headers: this._headers(),
                body: JSON.stringify({ message: message || `删除 ${path}`, sha, branch: SITE_CONFIG.branch }),
            });
            return r.ok ? { ok: true } : { error: (await r.json()).message || ("HTTP " + r.status) };
        } catch (e) {
            return { error: "网络异常：" + e.message };
        }
    },

    async deletePost(path) {
        try {
            const exist = await fetch(this._api(path) + "?ref=" + SITE_CONFIG.branch, { headers: this._headers() });
            if (!exist.ok) return { error: "文件不存在" };
            const sha = (await exist.json()).sha;
            const r = await fetch(this._api(path), {
                method: "DELETE",
                headers: this._headers(),
                body: JSON.stringify({ message: `删除日志 ${path}`, sha, branch: SITE_CONFIG.branch }),
            });
            return r.ok ? { ok: true } : { error: (await r.json()).message || ("HTTP " + r.status) };
        } catch (e) {
            return { error: "网络异常：" + e.message };
        }
    },

    /* 上传二进制文件（如音乐）：Contents API 限 1MB，走 Git Data API 支持大文件 */
    async uploadBinary(path, file, message) {
        const dataUrl = await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(file);
        });
        return this.commitFiles([{ path, base64: dataUrl.split(",")[1] }], message || `上传文件 ${path}`);
    },

    /* 单 commit 提交多个文件：files = [{ path, base64 }] 或 [{ path, text }]
       onProgress(stage, i, total)：blob=逐个上传中，tree/commit/ref=收尾阶段 */
    async commitFiles(files, message, onProgress) {
        const git = `https://api.github.com/repos/${SITE_CONFIG.repoOwner}/${SITE_CONFIG.repoName}/git`;
        const headers = this._headers();
        const report = (s, i, t) => { if (onProgress) onProgress(s, i, t); };
        try {
            // 1. 每个文件建 blob
            const treeItems = [];
            for (let i = 0; i < files.length; i++) {
                const f = files[i];
                report("blob", i + 1, files.length);
                const base64 = f.base64 ?? btoa(unescape(encodeURIComponent(f.text)));
                const blob = await fetch(`${git}/blobs`, {
                    method: "POST", headers,
                    body: JSON.stringify({ content: base64, encoding: "base64" }),
                }).then((r) => r.json());
                if (!blob.sha) return { error: blob.message || "创建 blob 失败", stage: "blob", index: i };
                treeItems.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
            }

            // 2. 当前分支 head → base tree
            report("tree", 0, 0);
            const ref = await fetch(`${git}/ref/heads/${SITE_CONFIG.branch}`, { headers }).then((r) => r.json());
            const headSha = ref.object && ref.object.sha;
            if (!headSha) return { error: "读取分支失败", stage: "tree" };
            const headCommit = await fetch(`${git}/commits/${headSha}`, { headers }).then((r) => r.json());

            // 3. 新 tree → 新 commit → 更新 ref
            const tree = await fetch(`${git}/trees`, {
                method: "POST", headers,
                body: JSON.stringify({ base_tree: headCommit.tree.sha, tree: treeItems }),
            }).then((r) => r.json());
            if (!tree.sha) return { error: tree.message || "创建 tree 失败", stage: "tree" };

            report("commit", 0, 0);
            const commit = await fetch(`${git}/commits`, {
                method: "POST", headers,
                body: JSON.stringify({ message: message || "更新", tree: tree.sha, parents: [headSha] }),
            }).then((r) => r.json());
            if (!commit.sha) return { error: commit.message || "创建 commit 失败", stage: "commit" };

            report("ref", 0, 0);
            const upd = await fetch(`${git}/refs/heads/${SITE_CONFIG.branch}`, {
                method: "PATCH", headers,
                body: JSON.stringify({ sha: commit.sha }),
            });
            return upd.ok ? { ok: true } : { error: "更新分支失败", stage: "ref" };
        } catch (e) {
            return { error: "网络异常：" + e.message, stage: "network" };
        }
    },
};

/* 读取仓库 JSON 文件（同源加载 + 防缓存；本地/线上通用） */
function rootAssetUrl(p) {
    return p && !/^(https?:|data:|blob:|\/)/i.test(p) ? "/" + p : p;
}

async function fetchRepoJson(path) {
    const r = await fetch(rootAssetUrl(path) + "?t=" + Date.now(), { cache: "no-store" });
    return r.ok ? r.json() : null;
}

/* Markdown 渲染（marked 加载失败时自动重试，最终兜底纯文本） */
function mdToHtml(md) {
    return marked.parse(md, { breaks: true, gfm: true })
        .replace(/<a href="(https?:[^"]+)"/g, '<a href="$1" target="_blank" rel="noopener"')
        .replace(/<img /g, '<img loading="lazy" ');
}

function renderMdHtml(el, md) {
    el.innerHTML = mdToHtml(md);

    el.querySelectorAll("li").forEach((li) => {
        let textNode = null;
        for (const n of li.childNodes) {
            if (n.nodeType === 3 && n.nodeValue.trim()) { textNode = n; break; }
            if (n.nodeType === 1 && n.tagName === "P") {
                if (n.firstChild && n.firstChild.nodeType === 3) textNode = n.firstChild;
                break;
            }
            if (n.nodeType === 1 && n.tagName !== "BR") break;
        }
        if (!textNode) return;

        const m = /^([^：，。；\n]{2,24})：\s*/.exec(textNode.nodeValue);
        if (!m) return;

        const frag = document.createDocumentFragment();
        const strong = document.createElement("strong");
        strong.className = "md-lead";
        strong.textContent = m[1] + "：";
        frag.appendChild(strong);
        frag.appendChild(document.createTextNode(textNode.nodeValue.slice(m[0].length)));
        textNode.parentNode.replaceChild(frag, textNode);
    });
}

function renderMd(el, md) {
    if (typeof marked !== "undefined") {
        renderMdHtml(el, md);
        return;
    }
    if (renderMd._loading) { renderMd._queue.push([el, md]); return; }
    renderMd._loading = true;
    renderMd._queue = [[el, md]];
    const s = document.createElement("script");
    s.src = "/assets/js/marked.min.js";
    s.onload = () => {
        renderMd._queue.forEach(([e, m]) => renderMdHtml(e, m));
        renderMd._loading = false;
        renderMd._queue = [];
    };
    s.onerror = () => {
        renderMd._queue.forEach(([e, m]) => { e.textContent = m; });
        renderMd._loading = false;
        renderMd._queue = [];
    };
    document.body.appendChild(s);
}
renderMd._loading = false;
renderMd._queue = [];

/* ---------- 正文图片查看器：弹出/弹回动效、滚轮缩放、拖拽平移、点空白关闭 ---------- */
function initPostImageLightbox(container) {
    if (!container || container.dataset.lightboxBound) return;
    container.dataset.lightboxBound = "1";

    const prepImgs = () => {
        container.querySelectorAll("img").forEach((img) => {
            if (!img.hasAttribute("tabindex")) img.tabIndex = 0;
        });
    };
    prepImgs();

    let active = null;

    function open(srcImg) {
        if (active || !srcImg) return;

        const thumbRect = srcImg.getBoundingClientRect();
        const natW = srcImg.naturalWidth || thumbRect.width || 800;
        const natH = srcImg.naturalHeight || thumbRect.height || 600;
        const fit = Math.min((window.innerWidth * 0.88) / natW, (window.innerHeight * 0.82) / natH);
        const baseW = Math.max(120, Math.round(natW * fit));
        const baseH = Math.max(80, Math.round(natH * fit));
        const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

        const overlay = document.createElement("div");
        overlay.className = "md-lightbox";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-label", "图片预览");
        overlay.innerHTML = `
            <div class="md-lb-stage"><img class="md-lb-img" alt="" draggable="false"></div>
            <button type="button" class="md-lb-close" aria-label="关闭预览">✕</button>
            <div class="md-lb-bar">
                <button type="button" class="md-lb-btn" data-zoom="out" aria-label="缩小">−</button>
                <button type="button" class="md-lb-val" data-zoom="reset" title="恢复适应屏幕">100%</button>
                <button type="button" class="md-lb-btn" data-zoom="in" aria-label="放大">＋</button>
                <span class="md-lb-hint">滚轮缩放 · 拖动平移 · 点空白关闭</span>
            </div>`;

        const stage = overlay.querySelector(".md-lb-stage");
        const lbImg = overlay.querySelector(".md-lb-img");
        const valBtn = overlay.querySelector(".md-lb-val");
        lbImg.src = srcImg.currentSrc || srcImg.src;
        lbImg.alt = srcImg.alt || "";
        lbImg.style.width = baseW + "px";
        lbImg.style.height = baseH + "px";

        const prevOverflow = document.body.style.overflow;
        const prevPaddingRight = document.body.style.paddingRight;
        const scrollbarW = window.innerWidth - document.documentElement.clientWidth;
        document.body.style.overflow = "hidden";
        if (scrollbarW > 0) document.body.style.paddingRight = scrollbarW + "px";
        document.body.appendChild(overlay);

        const state = { scale: 1, tx: 0, ty: 0, closing: false, cleaned: false };
        let suppressClick = false;
        let drag = null;

        function applyTransform(smooth) {
            lbImg.classList.toggle("no-anim", !smooth);
            lbImg.classList.toggle("is-zoomed", state.scale > 1.01);
            lbImg.style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0) scale(${state.scale})`;
            valBtn.textContent = Math.round(state.scale * 100) + "%";
        }

        function zoomAt(clientX, clientY, factor) {
            const old = state.scale;
            const next = Math.min(6, Math.max(0.4, old * factor));
            if (Math.abs(next - old) < 0.0001) return;
            const px = clientX - window.innerWidth / 2;
            const py = clientY - window.innerHeight / 2;
            state.tx = px - (px - state.tx) * (next / old);
            state.ty = py - (py - state.ty) * (next / old);
            state.scale = next;
            applyTransform(true);
        }

        function resetZoom() {
            state.scale = 1;
            state.tx = 0;
            state.ty = 0;
            applyTransform(true);
        }

        function cleanup() {
            if (state.cleaned) return;
            state.cleaned = true;
            overlay.remove();
            document.body.style.overflow = prevOverflow;
            document.body.style.paddingRight = prevPaddingRight;
            document.removeEventListener("keydown", onKey, true);
            if (window.__closeMdLightbox === closeFn) window.__closeMdLightbox = null;
            active = null;
            if (document.contains(srcImg)) srcImg.focus({ preventScroll: true });
        }

        function close(immediate) {
            if (state.closing || state.cleaned) return;
            state.closing = true;
            document.removeEventListener("keydown", onKey, true);

            if (immediate) { cleanup(); return; }

            stage.getAnimations().forEach((a) => { try { a.finish(); } catch (_) {} });
            const box = stage.getBoundingClientRect();
            const tRect = srcImg.getBoundingClientRect();
            const dx = (tRect.left + tRect.width / 2) - (box.left + box.width / 2);
            const dy = (tRect.top + tRect.height / 2) - (box.top + box.height / 2);
            const endScale = Math.max(0.04, tRect.width / (box.width || baseW));
            const dur = reduceMotion ? 120 : 340;
            const ease = reduceMotion ? "ease-out" : "cubic-bezier(.3, 1.18, .45, 1)";

            lbImg.classList.add("no-anim");
            const curTransform = lbImg.style.transform || "translate3d(0px, 0px, 0px) scale(1)";
            const a1 = stage.animate([
                { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
                { transform: `translate(${dx}px, ${dy}px) scale(${endScale})`, opacity: 0.35 },
            ], { duration: dur, easing: ease, fill: "forwards" });
            lbImg.animate([
                { transform: curTransform },
                { transform: "translate3d(0px, 0px, 0px) scale(1)" },
            ], { duration: dur, easing: "ease-out", fill: "forwards" });
            overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
                duration: reduceMotion ? 120 : 240, easing: "ease-in", fill: "forwards",
            });
            a1.finished.then(cleanup).catch(cleanup);
        }

        const closeFn = (immediate) => close(!!immediate);
        active = { close: closeFn };
        window.__closeMdLightbox = closeFn;

        function onKey(e) {
            if (e.key === "Escape") { e.preventDefault(); close(false); }
            else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.2); }
            else if (e.key === "-") { e.preventDefault(); zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1 / 1.2); }
            else if (e.key === "0") { e.preventDefault(); resetZoom(); }
        }
        document.addEventListener("keydown", onKey, true);

        overlay.addEventListener("wheel", (e) => {
            e.preventDefault();
            const d = Math.max(-160, Math.min(160, e.deltaY));
            zoomAt(e.clientX, e.clientY, Math.exp(-d * 0.0022));
        }, { passive: false });

        overlay.addEventListener("click", (e) => {
            if (suppressClick) { suppressClick = false; return; }
            if (e.target === overlay || e.target === stage) close(false);
        });

        overlay.querySelector(".md-lb-close").addEventListener("click", (e) => {
            e.stopPropagation();
            close(false);
        });

        const bar = overlay.querySelector(".md-lb-bar");
        bar.addEventListener("click", (e) => {
            e.stopPropagation();
            const btn = e.target.closest("[data-zoom]");
            if (!btn) return;
            if (btn.dataset.zoom === "in") zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.25);
            else if (btn.dataset.zoom === "out") zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1 / 1.25);
            else resetZoom();
        });

        lbImg.addEventListener("dblclick", (e) => {
            e.preventDefault();
            if (state.scale > 1.05) resetZoom();
            else zoomAt(e.clientX, e.clientY, 2);
        });

        lbImg.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            drag = {
                id: e.pointerId,
                offX: e.clientX - state.tx,
                offY: e.clientY - state.ty,
                startX: e.clientX,
                startY: e.clientY,
                moved: false,
            };
            try { lbImg.setPointerCapture(e.pointerId); } catch (_) {}
            lbImg.classList.add("dragging", "no-anim");
        });

        lbImg.addEventListener("pointermove", (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) drag.moved = true;
            if (!drag.moved) return;
            state.tx = e.clientX - drag.offX;
            state.ty = e.clientY - drag.offY;
            applyTransform(false);
        });

        const endDrag = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            try { lbImg.releasePointerCapture(e.pointerId); } catch (_) {}
            lbImg.classList.remove("dragging");
            if (drag.moved) suppressClick = true;
            drag = null;
            applyTransform(true);
        };
        lbImg.addEventListener("pointerup", endDrag);
        lbImg.addEventListener("pointercancel", endDrag);

        /* 从缩略图位置弹出 */
        const box = stage.getBoundingClientRect();
        const dx = (thumbRect.left + thumbRect.width / 2) - (box.left + box.width / 2);
        const dy = (thumbRect.top + thumbRect.height / 2) - (box.top + box.height / 2);
        const startScale = Math.max(0.04, thumbRect.width / (box.width || baseW));
        overlay.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: reduceMotion ? 100 : 220, easing: "ease-out",
        });
        if (!reduceMotion) {
            stage.animate([
                { transform: `translate(${dx}px, ${dy}px) scale(${startScale})`, opacity: 0.7 },
                { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
            ], { duration: 420, easing: "cubic-bezier(.2, 1.3, .32, 1)" });
        }
        applyTransform(false);
        overlay.querySelector(".md-lb-close").focus({ preventScroll: true });
    }

    container.addEventListener("click", (e) => {
        const img = e.target.closest("img");
        if (img && container.contains(img)) open(img);
    });
    container.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target.tagName === "IMG") {
            e.preventDefault();
            open(e.target);
        }
    });
}

/* Markdown → 纯文本（摘要用，去掉格式符号） */
function stripMd(s) {
    return s
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[图片]")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/(\*\*|__)(.*?)\1/g, "$2")
        .replace(/(\*|_)(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/`{1,3}([^`]+)`{1,3}/g, "$1")
        .replace(/^>\s?/gm, "")
        .replace(/^[-*+]\s+/gm, "")
        .replace(/^\d+\.\s+/gm, "")
        .replace(/\|/g, " ")
        .replace(/\n{2,}/g, " ")
        .replace(/\n/g, " ")
        .trim();
}

/* ============================================================
   音乐播放器（全局）：播放列表存仓库 data/music.json
   [{ name, path }] —— 所有访客可见可听
   ============================================================ */
const Player = {
    tracks: [],
    idx: -1,
    audio: null,

    async init() {
        this.audio = document.getElementById("bgm");
        if (!this.audio) return;
        let manifest = null;
        try {
            const m = await fetchRepoJson("data/music.json");
            if (Array.isArray(m)) manifest = m;
        } catch { /* 清单拉不到 */ }
        if (manifest) this.tracks = manifest;
        else this.tracks = [{ name: "背景音乐", path: "assets/music/bgm.mp3" }]; // 旧版单文件兼容
        this.bindMini();
        this.restoreState();
    },

    /* 播放状态持久化：切页/刷新/冷启动都续上 */
    saveState() {
        if (this.idx < 0) return;
        localStorage.setItem("qqzone-player", JSON.stringify({
            idx: this.idx,
            time: this.audio.currentTime || 0,
            playing: !this.audio.paused,
        }));
    },

    restoreState() {
        let s = null;
        try { s = JSON.parse(localStorage.getItem("qqzone-player")); } catch { /* 无 */ }
        if (!s || s.idx < 0 || s.idx >= this.tracks.length) return;
        this.idx = s.idx;
        this.audio.src = rootAssetUrl(this.tracks[s.idx].path);
        this.updateName();
        this.audio.addEventListener("loadedmetadata", () => {
            if (s.time) this.audio.currentTime = s.time;
        }, { once: true });
        if (s.playing) {
            this.audio.play().catch(() => {
                // 浏览器禁止自动播放：呼吸灯提示，页面任意处点一下即续播
                const btn = document.getElementById("playBtn");
                if (btn) btn.classList.add("pulse");
                document.addEventListener("click", () => {
                    this.audio.play().catch(() => {});
                    if (btn) btn.classList.remove("pulse");
                }, { once: true });
            });
        }
    },

    bindMini() {
        const btn = document.getElementById("playBtn");
        const nameEl = document.getElementById("musicName");
        const box = document.getElementById("musicPlayer");
        if (!btn || !nameEl) return;

        nameEl.textContent = this.tracks.length ? this.tracks[0].name : "暂无音乐";
        const statMusic = document.getElementById("statMusic");
        if (statMusic) statMusic.textContent = this.tracks.length;

        btn.addEventListener("click", () => this.toggle());
        nameEl.style.cursor = "pointer";
        nameEl.title = "打开音乐盒";
        nameEl.addEventListener("click", () => (location.href = "music.html"));

        this.audio.addEventListener("play", () => { box.classList.add("playing"); btn.textContent = "⏸"; btn.classList.remove("pulse"); this.saveState(); });
        this.audio.addEventListener("pause", () => { box.classList.remove("playing"); btn.textContent = "▶"; this.saveState(); });
        this.audio.addEventListener("ended", () => this.next());
        this.audio.addEventListener("waiting", () => { nameEl.textContent = "缓冲中…"; });
        this.audio.addEventListener("playing", () => this.updateName());
        this.audio.addEventListener("timeupdate", () => {
            if (!this._lastSave || Date.now() - this._lastSave > 2000) {
                this._lastSave = Date.now();
                this.saveState();
            }
        });
        this.audio.addEventListener("error", () => {
            box.classList.remove("playing");
            nameEl.textContent = "暂无音乐，去音乐盒上传";
        });
    },

    updateName() {
        const nameEl = document.getElementById("musicName");
        if (nameEl && this.idx >= 0) nameEl.textContent = this.tracks[this.idx].name;
    },

    playAt(i) {
        if (!this.tracks.length) return;
        this.idx = ((i % this.tracks.length) + this.tracks.length) % this.tracks.length;
        this.audio.src = rootAssetUrl(this.tracks[this.idx].path);
        this.updateName();
        this.audio.play().catch(() => toast("播放失败，文件可能还在部署中"));
        document.dispatchEvent(new CustomEvent("player:change"));
    },

    toggle() {
        if (this.audio.paused) {
            if (this.idx < 0) this.playAt(0);
            else this.audio.play().catch(() => toast("播放失败"));
        } else {
            this.audio.pause();
        }
    },

    next() { this.playAt(this.idx + 1); },
    prev() { this.playAt(this.idx - 1); },
};

/* ============================================================
   站点配置（所有人可见）：仓库 data/site.json
   ============================================================ */
const SiteCfg = {
    data: null,

    async load() {
        try {
            const c = await fetchRepoJson("data/site.json");
            if (c && typeof c === "object") this.data = c;
        } catch { /* 无配置 */ }
        this.apply();
    },

    nick() { return (this.data && this.data.ownerNick) || "老贝"; },
    spaceName() { return (this.data && this.data.spaceName) || "Terminus"; },

    apply() {
        const c = this.data;
        if (!c) return;

        if (c.spaceName) {
            document.querySelectorAll(".space-name").forEach((el) => {
                for (const n of el.childNodes) {
                    if (n.nodeType === 3) { n.textContent = c.spaceName + " "; break; }
                }
            });
            document.querySelectorAll(".logo").forEach((el) => {
                el.innerHTML = `<span class="logo-star">★</span> ${esc(c.spaceName)}`;
            });
            const prefix = /^(.*) - /.exec(document.title);
            document.title = (prefix ? prefix[1] + " - " : "") + c.spaceName;
        }
        if (c.ownerNick) {
            document.querySelectorAll(".owner-nick, .topbar-nick, .post-name").forEach((el) => {
                el.textContent = c.ownerNick;
            });
        }
        if (c.profile && Array.isArray(c.profile)) {
            const list = document.querySelector(".info-list");
            if (list) {
                list.innerHTML = c.profile.map((line) => {
                    const i = line.indexOf("|");
                    const icon = i > 0 ? line.slice(0, i) : "📌";
                    const text = i > 0 ? line.slice(i + 1) : line;
                    return `<li><span class="info-icon">${esc(icon)}</span> ${esc(text)}</li>`;
                }).join("");
            }
        }
        /* 顶部横幅背景 */
        const banner = document.querySelector(".banner");
        if (banner) {
            const b = c.banner || { mode: "theme" };
            banner.style.backgroundImage = "";
            banner.style.backgroundColor = "";
            if (b.mode === "color" && b.color) {
                banner.style.backgroundImage = "none";
                banner.style.backgroundColor = b.color;
            } else if (b.mode === "image" && b.image) {
                banner.style.backgroundImage = `url("${b.image}")`;
            }
            banner.style.backgroundPosition = b.position || "";
        }
        /* 页面背景：theme 模式跟随皮肤 */
        const bg = c.pageBg || { mode: "theme" };
        document.body.style.backgroundColor = "";
        document.body.style.backgroundImage = "";
        if (bg.mode === "color" && bg.color) {
            document.body.style.backgroundColor = bg.color;
        } else if (bg.mode === "image" && bg.image) {
            document.body.style.backgroundImage = `url("${bg.image}")`;
            document.body.style.backgroundSize = "cover";
            document.body.style.backgroundPosition = "center";
            document.body.style.backgroundAttachment = "fixed";
        }
        /* 正文行高：只覆盖变量，不干扰代码块 */
        const lh = Number.parseFloat(c.lineHeight);
        if (lh >= 1.35 && lh <= 2.2) {
            document.documentElement.style.setProperty("--md-line-height", String(lh));
        } else {
            document.documentElement.style.removeProperty("--md-line-height");
        }
    },
};

/* ============================================================
   GitHub 评论体系
   评论 = guestbook-comments 仓库的 issue（作者即 GitHub 用户名）
   审核 = label「已通过」：没有该 label 的公开页面不展示
   ============================================================ */
const GhComments = {
    apiBase() {
        return `https://api.github.com/repos/${SITE_CONFIG.repoOwner}/${SITE_CONFIG.commentsRepo}`;
    },

    /* 某篇日志下已通过的评论（公开，无需登录） */
    async approved(postId) {
        const r = await fetch(`${this.apiBase()}/issues?state=open&labels=${encodeURIComponent(SITE_CONFIG.approvedLabel)}&per_page=100`);
        if (!r.ok) return [];
        const issues = await r.json();
        return issues
            .filter((i) => i.title.startsWith(`[${postId}]`))
            .map((i) => ({
                n: i.number,
                author: i.user.login,
                avatar: i.user.avatar_url,
                url: i.user.html_url,
                text: i.body || "",
                time: i.created_at.slice(0, 16).replace("T", " "),
            }))
            .sort((a, b) => a.time.localeCompare(b.time));
    },

    /* 待审核 = open 且没有「已通过」label（站长用） */
    async pending() {
        const r = await fetch(`${this.apiBase()}/issues?state=open&per_page=100`, {
            headers: Session._headers(),
        });
        if (!r.ok) return null;
        const issues = await r.json();
        return issues.filter((i) => !i.labels.some((l) => l.name === SITE_CONFIG.approvedLabel));
    },

    /* 已通过列表（站长用） */
    async approvedAll() {
        const r = await fetch(`${this.apiBase()}/issues?state=open&labels=${encodeURIComponent(SITE_CONFIG.approvedLabel)}&per_page=100`, {
            headers: Session._headers(),
        });
        if (!r.ok) return null;
        return r.json();
    },

    async approve(n) {
        const r = await fetch(`${this.apiBase()}/issues/${n}/labels`, {
            method: "POST",
            headers: Session._headers(),
            body: JSON.stringify({ labels: [SITE_CONFIG.approvedLabel] }),
        });
        return r.ok;
    },

    async revoke(n) {
        const r = await fetch(`${this.apiBase()}/issues/${n}/labels/${encodeURIComponent(SITE_CONFIG.approvedLabel)}`, {
            method: "DELETE",
            headers: Session._headers(),
        });
        return r.ok;
    },

    async reject(n) {
        const r = await fetch(`${this.apiBase()}/issues/${n}`, {
            method: "PATCH",
            headers: Session._headers(),
            body: JSON.stringify({ state: "closed" }),
        });
        return r.ok;
    },

    /* 访客写评论：跳 GitHub 新建 issue（未登录会先引导登录） */
    commentUrl(postId, postTitle) {
        const t = encodeURIComponent(`[${postId}] ${postTitle.slice(0, 20)}`);
        const b = encodeURIComponent("在这里写下你的评论……\n\n（提交后需站长审核通过才会展示）");
        return `https://github.com/${SITE_CONFIG.repoOwner}/${SITE_CONFIG.commentsRepo}/issues/new?title=${t}&body=${b}`;
    },
};

/* ============================================================
   仓库日志加载器（posts/*.md）
   本地预览：读 posts/index.json + 相对路径
   线上：GitHub API 列目录 + raw.githubusercontent 读内容
   ============================================================ */
const RepoPosts = {
    list: null,
    loadedAt: 0,

    parseMd(filename, text) {
        const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
        const fm = {};
        if (m) {
            m[1].split(/\r?\n/).forEach((line) => {
                const i = line.indexOf(":");
                if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
            });
        }
        return {
            id: filename.replace(/\.md$/, ""),
            repo: true,
            title: fm.title || filename,
            cate: fm.cate || "个人日记",
            time: fm.time || "",
            content: (m ? m[2] : text).trim(),
        };
    },

    buildMd({ title, cate, time, content }) {
        return `---\ntitle: ${title}\ncate: ${cate}\ntime: ${time}\n---\n${content}\n`;
    },

    async load(force) {
        if (this.list && !force) return this.list;
        try {
            const files = (await fetch("/posts/index.json?t=" + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])))
                .filter((n) => n.endsWith(".md"));
            const results = await Promise.all(files.map(async (f) => {
                const text = await fetch("/posts/" + f + "?t=" + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.text() : null));
                if (text === null || !text.trim()) return null; // 索引里的幽灵条目：文件已不存在
                return this.parseMd(f, text);
            }));
            this.list = results.filter(Boolean);
        } catch {
            this.list = this.list || [];
        }
        this.loadedAt = Date.now();
        return this.list;
    },

    async getById(id) {
        const list = await this.load();
        return list.find((p) => p.id === id) || null;
    },
};

/* 任意日志（仓库/本地）统一取 meta */
function metaOf(id) { return Store.getMeta(id); }

/* ============================================================
   主页：动态流
   ============================================================ */
async function pageHome(opts = {}) {
    const silent = !!opts.silent;
    const d = Store.data;
    document.getElementById("statAlbums").textContent = d.albums.filter((a) => !a.deleted && a.photos.length > 0).length;

    const feed = document.getElementById("feed");
    const hasStaticCards = feed.querySelectorAll(".post-card").length > 0;
    if (!silent && !hasStaticCards) {
        feed.innerHTML = Array.from({ length: 3 }, () => `
            <section class="card skeleton-card" aria-hidden="true">
                <div class="sk-line w40"></div>
                <div class="sk-line w75"></div>
                <div class="sk-line w95"></div>
            </section>`).join("");
    }

    const posts = (await RepoPosts.load()).sort((a, b) => b.time.localeCompare(a.time));
    document.getElementById("statPosts").textContent = posts.length;

    if (!posts.length) {
        feed.innerHTML = `<section class="card"><div class="feed-empty">暂时还没有公开日志，欢迎去 <a href="https://github.com/SmarietVan" target="_blank" rel="noopener">GitHub</a> 看看。</div></section>`;
        return;
    }

    feed.innerHTML = posts.map((p) => {
        const plain = stripMd(p.content);
        const excerpt = plain.slice(0, 180);
        const readMin = Math.max(1, Math.ceil(plain.length / 420));
        const href = `p/${encodeURIComponent(p.id)}.html`;
        return `
        <article class="card post-card" data-id="${esc(p.id)}">
            <div class="post-card-meta">
                <span class="post-cate">${esc(p.cate)}</span>
                <time>${esc(fmtTime(p.time))}</time>
                <span>约 ${readMin} 分钟</span>
            </div>
            <h2 class="post-card-title"><a href="${href}">${esc(p.title)}</a></h2>
            <p class="post-summary">${esc(excerpt)}</p>
            <div class="post-card-foot">
                <a class="post-cmt-link" href="${href}#comments">评论需审核后展示</a>
                <div class="post-card-actions">
                    <button type="button" class="post-action share-btn">分享</button>
                    <a class="post-read-more" href="${href}">阅读全文 →</a>
                </div>
            </div>
        </article>`;
    }).join("");

    if (!feed.dataset.shareBound) {
        feed.dataset.shareBound = "1";
        feed.addEventListener("click", (e) => {
            const btn = e.target.closest(".share-btn");
            if (!btn) return;
            const card = btn.closest(".post-card");
            const id = card ? card.dataset.id : "";
            if (!id) return;
            const url = location.origin + "/p/" + encodeURIComponent(id) + ".html";
            (navigator.clipboard?.writeText(url) || Promise.reject())
                .then(() => toast("链接已复制，快去分享吧"))
                .catch(() => toast("分享链接：" + url));
        });
    }
}

/* ============================================================
   日志列表页（公开只读）
   ============================================================ */
function pageBlog() {
    let cateFilter = null;
    let monthFilter = null;
    let year = new Date().getFullYear();

    const listEl = document.getElementById("blogList");
    const cateEl = document.getElementById("cateList");

    RepoPosts.load().then((posts) => {
        posts.sort((a, b) => b.time.localeCompare(a.time));

        function visible(p) {
            if (cateFilter && p.cate !== cateFilter) return false;
            if (monthFilter && !p.time.startsWith(monthFilter)) return false;
            return true;
        }

        function renderList() {
            const filtered = posts.filter(visible);
            if (!filtered.length) {
                listEl.innerHTML = `<div class="empty-state">没有符合条件的日志</div>`;
                return;
            }
            listEl.innerHTML = filtered.map((p) => {
                const plain = stripMd(p.content);
                return `
                <li class="blog-entry">
                    <a class="blog-entry-title" href="p/${encodeURIComponent(p.id)}.html">${esc(p.title)}</a>
                    <p class="blog-entry-summary">${esc(plain.slice(0, 200))}</p>
                    <div class="blog-entry-meta">
                        <span>${esc(p.time)}</span>
                        <span>分类：${esc(p.cate)}</span>
                    </div>
                </li>`;
            }).join("");
        }

        function renderCates() {
            const counts = new Map();
            posts.forEach((p) => counts.set(p.cate, (counts.get(p.cate) || 0) + 1));
            const items = [["全部日志", posts.length, null]]
                .concat([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, n, c]));
            cateEl.innerHTML = items.map(([name, n, val]) =>
                `<li data-cate="${esc(val ?? "")}" ${cateFilter === val ? 'style="color:var(--accent)"' : ""}>
                    <span>${esc(name)}</span><span>(${n})</span>
                </li>`).join("");
            cateEl.querySelectorAll("li").forEach((li) => {
                li.addEventListener("click", () => {
                    cateFilter = li.dataset.cate || null;
                    renderAll();
                });
            });
        }

        function renderArchive() {
            document.getElementById("yrLabel").textContent = year + "年";
            const box = document.getElementById("archiveMonths");
            box.innerHTML = "";
            for (let m = 1; m <= 12; m++) {
                const key = `${year}-${String(m).padStart(2, "0")}`;
                const n = posts.filter((p) => p.time.startsWith(key)).length;
                const cell = document.createElement("span");
                cell.textContent = n ? `${m}月(${n})` : `${m}月`;
                if (monthFilter === key) cell.style.color = "var(--accent)";
                cell.addEventListener("click", () => {
                    monthFilter = monthFilter === key ? null : key;
                    renderAll();
                });
                box.appendChild(cell);
            }
        }

        function renderAll() { renderList(); renderCates(); renderArchive(); }
        document.getElementById("yrPrev").addEventListener("click", () => { year--; renderArchive(); });
        document.getElementById("yrNext").addEventListener("click", () => { year++; renderArchive(); });
        renderAll();
    });
}



/* ============================================================
   日志详情页（公开只读）
   ============================================================ */
async function pagePost() {
    const box = document.getElementById("postDetail");
    if (!box) return;

    /* 静态预渲染文章页：正文已经在 HTML 中，直接接管评论、灯箱与阅读量 */
    if (box.dataset.static === "1" && box.dataset.postId) {
        const sid = box.dataset.postId;
        const contentEl = document.getElementById("pdContent");
        loadApprovedComments(sid);
        if (contentEl && typeof MdPreview !== "undefined") MdPreview.enhance(contentEl);
        if (contentEl) initPostImageLightbox(contentEl);
        injectPostPv(sid);
        return;
    }

    /* 旧版 post.html?id=xxx 地址跳转到对应静态页 */
    const id = getQuery("id");
    if (id) {
        location.replace("/p/" + encodeURIComponent(id) + ".html" + location.hash);
        return;
    }
    box.innerHTML = `<div class="empty-state">缺少文章参数<br><br><a href="/blog.html">« 返回日志列表</a></div>`;
}

function loadApprovedComments(id) {
    GhComments.approved(id).then((list) => {
        const cbox = document.getElementById("commentList");
        if (!cbox) return;
        if (!list.length) {
            cbox.innerHTML = '<div style="font-size:13px;color:var(--card-dim);padding:6px 0">还没有已通过的评论，来抢沙发～</div>';
            return;
        }
        cbox.innerHTML = list.map((c) => `
            <div class="comment-item">
                <img class="ci-avatar gh" src="${c.avatar}" alt="" loading="lazy">
                <div class="ci-body">
                    <a class="ci-name" href="${c.url}" target="_blank" rel="noopener">${esc(c.author)}<span class="ci-time">${esc(c.time)}</span></a>
                    <div class="ci-text">${esc(c.text)}</div>
                </div>
            </div>`).join("");
        const title = document.querySelector(".pd-comments-title");
        if (title) title.textContent = `评论（${list.length}）`;
    }).catch(() => {
        const cbox = document.getElementById("commentList");
        if (cbox) cbox.innerHTML = '<div class="comment-hint" style="padding:6px 0">评论加载失败，可点击下方按钮前往 GitHub 查看。</div>';
    });
}

function injectPostPv(id) {
    if (window.__bszForPost !== id) {
        window.__bszForPost = id;
        const sc = document.createElement("script");
        sc.src = "https://busuanzi.ibruce.info/busuanzi/2.3/busuanzi.pure.mini.js";
        sc.async = true;
        document.body.appendChild(sc);
    }
}

/* ============================================================
   相册列表页
   ============================================================ */

/* 图片压缩（localStorage 空间有限，统一压到 1000px 内的 jpeg） */
function fileToDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => {
            const img = new Image();
            img.onerror = reject;
            img.onload = () => {
                const MAX = 1000;
                const scale = Math.min(1, MAX / Math.max(img.width, img.height));
                const canvas = document.createElement("canvas");
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL("image/jpeg", 0.82));
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

function pageAlbum() {
    const grid = document.getElementById("albumGrid");
    const albums = Store.data.albums.filter((a) => !a.deleted && a.photos.length > 0);
    if (!albums.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">相册还在整理中，欢迎先去 <a href="blog.html">日志</a> 坐坐</div>`;
        return;
    }
    grid.innerHTML = albums.map((a) => `
        <a class="photo-album" href="album-view.html?id=${a.id}">
            <div class="photo-cover"><img src="${a.photos[0].src}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:4px" alt=""><span class="photo-num">${a.photos.length}</span></div>
            <div class="photo-name">${esc(a.name)}</div>
        </a>`).join("");
}

function pageAlbumView() {
    const id = getQuery("id");
    const album = Store.getAlbum(id);
    const grid = document.getElementById("photoGrid");

    if (!album || album.deleted) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">相册不存在或已删除<br><br><a href="album.html">« 返回相册列表</a></div>`;
        document.getElementById("albumName").textContent = "相册";
        return;
    }

    document.getElementById("albumName").textContent = album.name;
    document.title = album.name + " - 相册 - " + SiteCfg.spaceName();

    if (!album.photos.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">这个相册还没有照片</div>`;
        return;
    }

    const lb = document.getElementById("lightbox");
    grid.innerHTML = album.photos.map((p) => `
        <div class="photo-item" data-pid="${p.id}" title="${esc(p.name)}">
            <img src="${p.src}" alt="${esc(p.name)}" loading="lazy">
        </div>`).join("");

    grid.querySelectorAll(".photo-item").forEach((el) => {
        el.addEventListener("click", () => {
            const p = album.photos.find((x) => x.id === el.dataset.pid);
            if (!p) return;
            document.getElementById("lbImg").src = p.src;
            document.getElementById("lbName").textContent = p.name;
            lb.classList.remove("hidden");
        });
    });
    document.getElementById("lbClose").addEventListener("click", () => lb.classList.add("hidden"));
    lb.addEventListener("click", (e) => { if (e.target === lb) lb.classList.add("hidden"); });
}

/* ============================================================
   站长后台：评论审核（仅站长）
   ============================================================ */
async function pageAdmin() {
    const box = document.getElementById("adminBody");
    const loggedIn = await Session.check();

    if (!loggedIn) {
        box.innerHTML = `
            <div class="empty-state">
                这里是站长后台，仅站长可见<br><br>
                <a id="adminLogin" style="cursor:pointer;color:var(--link)">站长登录</a>
            </div>`;
        document.getElementById("adminLogin").addEventListener("click", () => Session.login());
        return;
    }

    let tab = "pending"; // pending | approved

    function issueRow(i, actions) {
        const m = /^\[(.+?)\]\s*(.*)$/.exec(i.title);
        const postId = m ? m[1] : "";
        return `
        <li class="comment-item">
            <img class="ci-avatar gh" src="${i.user.avatar_url}" alt="" loading="lazy">
            <div class="ci-body">
                <a class="ci-name" href="${i.user.html_url}" target="_blank" rel="noopener">${esc(i.user.login)}</a>
                <span class="ci-time">${esc(i.created_at.slice(0, 16).replace("T", " "))}</span>
                ${postId ? `<div class="admin-post-ref">评论于：<a href="post.html?id=${encodeURIComponent(postId)}" target="_blank">${esc(postId)}</a></div>` : ""}
                <div class="ci-text">${esc(i.body || "")}</div>
                <div class="admin-ops">${actions}</div>
            </div>
        </li>`;
    }

    async function render() {
        box.innerHTML = `<div class="empty-state">加载中……</div>`;
        if (tab === "pending") {
            const list = await GhComments.pending();
            if (!list) { box.innerHTML = `<div class="empty-state">读取失败，请重新登录</div>`; return; }
            box.innerHTML = list.length
                ? `<ul class="msg-list">${list.map((i) => issueRow(i,
                    `<a data-approve="${i.number}">✅ 通过</a><a data-reject="${i.number}" class="danger">❌ 拒绝</a>`)).join("")}</ul>`
                : `<div class="empty-state">没有待审核的评论，世界和平 🕊️</div>`;
            box.querySelectorAll("[data-approve]").forEach((a) => {
                a.addEventListener("click", async () => {
                    if (await GhComments.approve(+a.dataset.approve)) { toast("已通过，现在公开可见"); render(); }
                    else toast("操作失败");
                });
            });
            box.querySelectorAll("[data-reject]").forEach((a) => {
                a.addEventListener("click", async () => {
                    if (!confirm("拒绝并关闭这条评论？")) return;
                    if (await GhComments.reject(+a.dataset.reject)) { toast("已拒绝"); render(); }
                    else toast("操作失败");
                });
            });
        } else {
            const list = await GhComments.approvedAll();
            if (!list) { box.innerHTML = `<div class="empty-state">读取失败，请重新登录</div>`; return; }
            box.innerHTML = list.length
                ? `<ul class="msg-list">${list.map((i) => issueRow(i,
                    `<a data-revoke="${i.number}" class="danger">撤下</a>`)).join("")}</ul>`
                : `<div class="empty-state">还没有已通过审核的评论</div>`;
            box.querySelectorAll("[data-revoke]").forEach((a) => {
                a.addEventListener("click", async () => {
                    if (await GhComments.revoke(+a.dataset.revoke)) { toast("已撤下（回到待审核）"); render(); }
                    else toast("操作失败");
                });
            });
        }
    }

    document.querySelectorAll(".ptab[data-atab]").forEach((t) => {
        t.addEventListener("click", () => {
            document.querySelectorAll(".ptab[data-atab]").forEach((x) => x.classList.remove("active"));
            t.classList.add("active");
            tab = t.dataset.atab;
            render();
        });
    });

    render();
}

/* ============================================================
   音乐盒（公开只读播放）
   ============================================================ */
function pageMusic() {
    const listEl = document.getElementById("trackList");
    const curName = document.getElementById("curName");
    const bar = document.getElementById("playBar");
    const audio = Player.audio;

    function fmt(s) {
        if (!isFinite(s)) return "--:--";
        return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    }

    function renderList() {
        if (!Player.tracks.length) {
            listEl.innerHTML = `<div class="empty-state">歌单还是空的</div>`;
            return;
        }
        listEl.innerHTML = Player.tracks.map((t, i) => `
            <li class="track-item ${i === Player.idx ? "playing" : ""}" data-i="${i}">
                <span class="track-no">${i === Player.idx ? "♪" : i + 1}</span>
                <span class="track-name">${esc(t.name)}</span>
            </li>`).join("");
        listEl.querySelectorAll(".track-item").forEach((el) => {
            el.addEventListener("click", () => { Player.playAt(+el.dataset.i); });
        });
    }

    function syncCur() {
        curName.textContent = Player.idx >= 0 && Player.tracks[Player.idx] ? Player.tracks[Player.idx].name : "未在播放";
    }

    document.getElementById("btnPrev").addEventListener("click", () => Player.prev());
    document.getElementById("btnNext").addEventListener("click", () => Player.next());
    document.getElementById("btnPlay").addEventListener("click", () => Player.toggle());
    bar.addEventListener("click", (e) => {
        if (!audio.duration) return;
        const r = bar.getBoundingClientRect();
        audio.currentTime = audio.duration * (e.clientX - r.left) / r.width;
    });

    if (!audio._musicPageBound) {
        audio._musicPageBound = true;
        audio.addEventListener("play", () => {
            const b = document.getElementById("btnPlay");
            if (b) b.textContent = "⏸";
        });
        audio.addEventListener("pause", () => {
            const b = document.getElementById("btnPlay");
            if (b) b.textContent = "▶";
        });
        audio.addEventListener("timeupdate", () => {
            const f = document.getElementById("playFill");
            const t = document.getElementById("curTime");
            if (!audio.duration || !f || !t) return;
            f.style.width = (audio.currentTime / audio.duration * 100) + "%";
            t.textContent = `${fmt(audio.currentTime)} / ${fmt(audio.duration)}`;
        });
        document.addEventListener("player:change", () => {
            if (!document.body || document.body.dataset.page !== "music") return;
            const cn = document.getElementById("curName");
            if (cn) syncCur();
            const tl = document.getElementById("trackList");
            if (tl) tl.querySelectorAll(".track-item").forEach((el) => {
                el.classList.toggle("playing", +el.dataset.i === Player.idx);
                const no = el.querySelector(".track-no");
                if (no) no.textContent = +el.dataset.i === Player.idx ? "♪" : (+el.dataset.i + 1);
            });
        });
    }

    syncCur();
    renderList();
}

/* ============================================================
   站点设置（仅站长，配置存仓库 data/site.json，全站可见）
   ============================================================ */
async function pageSettings() {
    const box = document.getElementById("settingsBody");
    const loggedIn = await Session.check();

    if (!loggedIn) {
        box.innerHTML = `
            <div class="empty-state">
                站点设置仅站长可用<br><br>
                <a id="setLogin" style="cursor:pointer;color:var(--link)">站长登录</a>
            </div>`;
        document.getElementById("setLogin").addEventListener("click", () => Session.login());
        return;
    }

    const c = SiteCfg.data || {};
    const profileText = (c.profile || [
        "📇|代码搬砖工 · 男 · 现居赛博空间",
        "💼|人生娱乐公司",
        "📍|来自 github.com/SmarietVan",
        "✍️|Talk is cheap. Show me the code.",
    ]).join("\n");

    box.innerHTML = `
        <div class="set-form">
            <label class="set-label">空间名称</label>
            <input type="text" id="setSpaceName" value="${esc(c.spaceName || "SmarietVan的空间")}" maxlength="30">
            <label class="set-label">主人昵称</label>
            <input type="text" id="setNick" value="${esc(c.ownerNick || "SmarietVan")}" maxlength="20">
            <label class="set-label">个人档（每行一条，格式：emoji|内容）</label>
            <textarea id="setProfile" rows="5">${esc(profileText)}</textarea>

            <label class="set-label">日志正文行高</label>
            <select id="setLineHeight" class="ed-select" style="display:block">
                <option value="1.5" ${c.lineHeight === "1.5" ? "selected" : ""}>紧凑（1.5）</option>
                <option value="1.65" ${!c.lineHeight || c.lineHeight === "1.65" ? "selected" : ""}>标准（1.65）</option>
                <option value="1.7" ${c.lineHeight === "1.7" ? "selected" : ""}>舒适（1.7）</option>
                <option value="1.8" ${c.lineHeight === "1.8" ? "selected" : ""}>舒适（1.8）</option>
                <option value="2" ${c.lineHeight === "2" ? "selected" : ""}>宽松（2.0）</option>
            </select>

            ${["banner", "pageBg"].map((k) => {
                const conf = c[k] || {};
                const label = k === "banner" ? "顶部横幅背景" : "页面背景";
                return `
                <div class="set-bg" data-key="${k}">
                    <label class="set-label">${label}</label>
                    <label class="set-radio"><input type="radio" name="${k}Mode" value="theme" ${(!conf.mode || conf.mode === "theme") ? "checked" : ""}> 跟随皮肤</label>
                    <label class="set-radio"><input type="radio" name="${k}Mode" value="color" ${conf.mode === "color" ? "checked" : ""}> 纯色
                        <input type="color" class="set-color" value="${conf.color || (k === "banner" ? "#0a1f4d" : "#eef1f5")}"></label>
                    <label class="set-radio"><input type="radio" name="${k}Mode" value="image" ${conf.mode === "image" ? "checked" : ""}> 自定义图片
                        <button class="btn-plain set-img-btn" type="button">选择图片</button>
                        <span class="set-img-name">${conf.image ? "当前：" + esc(conf.image) : "未选择"}</span></label>
                </div>`;
            }).join("")}

            <div class="ed-actions">
                <button class="btn-blue" id="setSave">保存设置</button>
                <span style="font-size:12px;color:var(--card-dim)">保存后约 1 分钟全站生效，所有访客可见</span>
            </div>
        </div>`;

    /* 背景图选择（存本地待提交） */
    const pendingBgs = {};
    box.querySelectorAll(".set-bg").forEach((wrap) => {
        const key = wrap.dataset.key;
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = "image/*";
        picker.hidden = true;
        box.appendChild(picker);
        wrap.querySelector(".set-img-btn").addEventListener("click", () => picker.click());
        picker.addEventListener("change", async () => {
            const f = picker.files[0];
            picker.value = "";
            if (!f) return;
            const ext = (f.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
            const dataURL = await fileToDataURL(f);
            pendingBgs[key] = { path: `assets/img/bg/${key}-${Date.now().toString(36)}.${ext}`, dataURL };
            wrap.querySelector(".set-img-name").textContent = "已选择：" + f.name;
            wrap.querySelector(`input[value=image]`).checked = true;
        });
    });

    document.getElementById("setSave").addEventListener("click", async () => {
        const cfg = {
            spaceName: document.getElementById("setSpaceName").value.trim() || "SmarietVan的空间",
            ownerNick: document.getElementById("setNick").value.trim() || "SmarietVan",
            profile: document.getElementById("setProfile").value.split("\n").map((s) => s.trim()).filter(Boolean),
            lineHeight: document.getElementById("setLineHeight").value,
            banner: { mode: box.querySelector('input[name=bannerMode]:checked').value, color: box.querySelectorAll(".set-color")[0].value, image: (c.banner && c.banner.image) || "", position: (c.banner && c.banner.position) || "center 20%" },
            pageBg: { mode: box.querySelector('input[name=pageBgMode]:checked').value, color: box.querySelectorAll(".set-color")[1].value, image: (c.pageBg && c.pageBg.image) || "" },
        };

        const files = [{ path: "data/site.json", text: JSON.stringify(cfg, null, 2) }];
        for (const [k, img] of Object.entries(pendingBgs)) {
            cfg[k].image = img.path;
            files.push({ path: img.path, base64: img.dataURL.split(",")[1] });
            files[0].text = JSON.stringify(cfg, null, 2);
        }

        toast("正在保存设置……");
        const r = await Session.commitFiles(files, "⚙️ 更新站点设置");
        if (r.ok) {
            SiteCfg.data = cfg;
            SiteCfg.apply();
            toast("已保存，约 1 分钟全站生效");
        } else {
            toast("保存失败：" + (r.error || "未知错误"));
        }
    });
}

/* ---------- 启动 ---------- */
Session.init();
Player.init();
SiteCfg.load();

/* 顶栏注入「音乐盒」导航（兼容旧缓存页面） */
(function initNavInject() {
    const dress = document.querySelector(".dress");
    if (!dress || dress.parentElement.querySelector('a[href$="music.html"]')) return;
    const a = document.createElement("a");
    a.className = "topnav-item" + (document.body.dataset.page === "music" ? " active" : "");
    a.href = "music.html";
    a.textContent = "音乐盒";
    dress.parentElement.insertBefore(a, dress);
})();

const App = {
    initPage() {
        const fn = {
            home: pageHome,
            blog: pageBlog,
            post: pagePost,
            album: pageAlbum,
            "album-view": pageAlbumView,
            admin: pageAdmin,
            music: pageMusic,
            settings: pageSettings,
        }[document.body.dataset.page];
        if (fn) fn();
        if (SiteCfg.data) SiteCfg.apply();

        const navMap = {
            home: "index.html", blog: "blog.html", post: "blog.html", editor: "blog.html",
            album: "album.html", "album-view": "album.html", music: "music.html",
        };
        const activeHref = navMap[document.body.dataset.page] || "";
        document.querySelectorAll(".topnav a.topnav-item").forEach((a) => {
            a.classList.toggle("active", a.getAttribute("href") === activeHref);
        });
        document.querySelectorAll(".mobile-menu a").forEach((a) => {
            a.classList.toggle("mm-active", a.getAttribute("href") === activeHref);
        });
    },
};
App.initPage();

/* ============================================================
   PJAX 站内跳转：只替换内容区，顶栏和播放器不刷新，音乐不断
   ============================================================ */
const PJAX = {
    KEEP: ["header.topbar", ".float-layer", ".back-top", ".mobile-menu"],

    async go(url, push = true) {
        if (window.__closeMdLightbox) window.__closeMdLightbox(true);
        try {
            const html = await fetch(url).then((r) => {
                if (!r.ok) throw new Error("http " + r.status);
                return r.text();
            });
            const doc = new DOMParser().parseFromString(html, "text/html");

            /* 当前页面要保留的元素：顶栏（含播放器）、漂浮层、返回顶部、脚本、文件框 */
            const keep = new Set();
            this.KEEP.forEach((sel) => document.querySelectorAll(sel).forEach((el) => keep.add(el)));
            document.querySelectorAll("script, input[type=file]").forEach((el) => keep.add(el));
            [...document.body.children].forEach((el) => { if (!keep.has(el)) el.remove(); });

            /* 新页面内容：跳过它自己的顶栏/漂浮层/脚本/文件框 */
            const skip = new Set();
            this.KEEP.forEach((sel) => doc.querySelectorAll(sel).forEach((el) => skip.add(el)));
            doc.querySelectorAll("script, input[type=file]").forEach((el) => skip.add(el));
            [...doc.body.children].forEach((el) => {
                if (!skip.has(el)) document.body.appendChild(document.importNode(el, true));
            });

            document.body.dataset.page = doc.body.dataset.page || "";
            document.title = doc.title;
            if (push) history.pushState(null, "", url);
            window.scrollTo(0, 0);
            App.initPage();
        } catch {
            location.href = url; // 失败降级为正常跳转
        }
    },
};

document.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
    const href = a.getAttribute("href") || "";
    if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
    if (!/\.html($|[#?])/.test(href)) return;
    if (location.pathname.startsWith("/p/") || href.startsWith("p/") || href.startsWith("/p/")) return;
    if (href.startsWith("studio.html") || href.startsWith("editor.html") || href.startsWith("/studio.html")) return;
    e.preventDefault();
    PJAX.go(href);
});

window.addEventListener("popstate", () => {
    PJAX.go(location.pathname.split("/").pop() + location.search, false);
});

/* 主页标签切回前台时，距上次拉取超过 15 秒则静默拉取新文章（不闪骨架屏、不刷新整页、不影响音乐） */
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || document.body.dataset.page !== "home") return;
    if (window.__homeSilentRefreshing) return;
    if (!RepoPosts.loadedAt || Date.now() - RepoPosts.loadedAt < 15000) return;
    window.__homeSilentRefreshing = true;
    RepoPosts.list = null;
    Promise.resolve(pageHome({ silent: true })).finally(() => { window.__homeSilentRefreshing = false; });
});
