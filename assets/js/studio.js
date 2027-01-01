/* ============================================================
   Terminus 独立写作后台
   只在本页面加载：与公开站点脚本完全分离
   ============================================================ */
(function () {
    const CFG = {
        owner: "SmarietVan",
        repo: "SmarietVan.github.io",
        branch: "main",
        tokenKey: "studio-gh-token",
        legacyTokenKey: "qqzone-gh-token",
        workerUrlKey: "studio-worker-url",
        oauthSessionKey: "studio-oauth-session",
    };
    const REPO_API = `/repos/${CFG.owner}/${CFG.repo}`;

    const state = {
        token: null,
        user: null,
        posts: [],
        indexFiles: [],
        musicTracks: [],
        musicLoaded: false,
        ed: null,
        imageQueues: new Map(),
        search: "",
        musicAudio: null,
        authConfig: { workerUrl: "" },
        customCates: [],
    };

    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

    function esc(s) {
        return String(s ?? "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        }[c]));
    }

    function toast(msg) {
        const box = $("#toastBox");
        const el = document.createElement("div");
        el.className = "st-toast";
        el.textContent = msg;
        box.appendChild(el);
        setTimeout(() => el.remove(), 2800);
    }

    function fmtLocal(d = new Date()) {
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    function makePostId() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}-${Math.random().toString(36).slice(2, 5)}`;
    }

    function b64EncodeBytes(bytes) {
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
    }

    function b64ToUtf8(b64) {
        const bin = atob(String(b64 || "").replace(/\s+/g, ""));
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(arr);
    }

    function readFileBase64(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result).split(",")[1] || "");
            fr.onerror = () => reject(new Error("读取文件失败"));
            fr.readAsDataURL(file);
        });
    }

    function encodePath(p) {
        return p.split("/").map(encodeURIComponent).join("/");
    }

    /* ---------- GitHub API ---------- */
    async function api(path, options = {}) {
        let resp;
        try {
            resp = await fetch("https://api.github.com" + path, {
                ...options,
                cache: "no-store",
                headers: {
                    Authorization: "Bearer " + (state.token || ""),
                    Accept: "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                    ...(options.body ? { "Content-Type": "application/json" } : {}),
                    ...(options.headers || {}),
                },
            });
        } catch (_) {
            const err = new Error("网络异常，无法连接 GitHub（本机 token 已保留）");
            err.code = "network";
            throw err;
        }

        if (resp.status === 204) return null;
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (resp.status === 401) {
                const err = new Error("GitHub 返回 401：token 已失效或过期，请重新登录");
                err.code = "unauthorized";
                throw err;
            }
            const err = new Error(body.message || `HTTP ${resp.status}`);
            err.status = resp.status;
            throw err;
        }
        return body;
    }

    async function verifyToken(token) {
        let resp;
        try {
            resp = await fetch("https://api.github.com/user", {
                cache: "no-store",
                headers: {
                    Authorization: "Bearer " + token,
                    Accept: "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            });
        } catch (_) {
            const err = new Error("无法连接 GitHub，请检查网络后重试（本机 token 已保留）");
            err.code = "network";
            throw err;
        }
        if (resp.status === 401) {
            const err = new Error("token 无效或已过期（401）");
            err.code = "unauthorized";
            throw err;
        }
        if (!resp.ok) {
            const err = new Error(`GitHub 校验失败（HTTP ${resp.status}），请稍后重试`);
            err.code = "http-" + resp.status;
            throw err;
        }
        const me = await resp.json();
        if (me.login !== CFG.owner) {
            const err = new Error(`该 token 属于 ${me.login}，不是站长账号 ${CFG.owner}`);
            err.code = "wrong-user";
            throw err;
        }
        return me;
    }

    function saveTokens(token) {
        localStorage.setItem(CFG.tokenKey, token);
        localStorage.setItem(CFG.legacyTokenKey, token);
    }

    function clearTokens() {
        localStorage.removeItem(CFG.tokenKey);
        localStorage.removeItem(CFG.legacyTokenKey);
    }

    /* 多文件 / 删除 / 新图合并为单次原子提交 */
    async function commitChanges({ textFiles = {}, binaryFiles = {}, deletePaths = [], message }) {
        const treeItems = [];
        for (const [path, text] of Object.entries(textFiles)) {
            const blob = await api(`${REPO_API}/git/blobs`, {
                method: "POST",
                body: JSON.stringify({ content: text, encoding: "utf-8" }),
            });
            treeItems.push({ path, mode: "100644", type: "blob", sha: blob.sha });
        }
        for (const [path, base64] of Object.entries(binaryFiles)) {
            const blob = await api(`${REPO_API}/git/blobs`, {
                method: "POST",
                body: JSON.stringify({ content: base64, encoding: "base64" }),
            });
            treeItems.push({ path, mode: "100644", type: "blob", sha: blob.sha });
        }
        for (const path of deletePaths) {
            treeItems.push({ path, mode: "100644", type: "blob", sha: null });
        }

        const maxAttempts = 3;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const ref = await api(`${REPO_API}/git/ref/heads/${CFG.branch}`);
            const headSha = ref.object.sha;
            const headCommit = await api(`${REPO_API}/git/commits/${headSha}`);
            const tree = await api(`${REPO_API}/git/trees`, {
                method: "POST",
                body: JSON.stringify({ base_tree: headCommit.tree.sha, tree: treeItems }),
            });
            const commit = await api(`${REPO_API}/git/commits`, {
                method: "POST",
                body: JSON.stringify({ message, tree: tree.sha, parents: [headSha] }),
            });
            try {
                await api(`${REPO_API}/git/refs/heads/${CFG.branch}`, {
                    method: "PATCH",
                    body: JSON.stringify({ sha: commit.sha }),
                });
                return commit.sha;
            } catch (err) {
                if (err.status === 422 && attempt < maxAttempts - 1) {
                    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
                    continue;
                }
                throw err;
            }
        }
        throw new Error("分支更新冲突，请刷新文章列表后重试");
    }

    async function getRepoJson(path, fallback) {
        try {
            const data = await api(`${REPO_API}/contents/${encodePath(path)}?ref=${CFG.branch}`);
            return JSON.parse(b64ToUtf8(data.content));
        } catch (err) {
            if (err.status === 404) return fallback;
            throw err;
        }
    }

    /* ---------- Markdown 解析/生成 ---------- */
    function parsePost(filename, text) {
        const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
        const fm = {};
        if (m) {
            m[1].split(/\r?\n/).forEach((line) => {
                const i = line.indexOf(":");
                if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
            });
        }
        const id = filename.replace(/\.md$/, "");
        return {
            id,
            filename,
            path: "posts/" + filename,
            title: fm.title || id,
            cate: fm.cate || "个人日记",
            time: fm.time || "",
            content: (m ? m[2] : text).trim(),
        };
    }

    function buildMarkdown({ title, cate, time, content }) {
        const cleanTitle = title.replace(/[\r\n]+/g, " ").trim();
        const cleanCate = cate.replace(/[\r\n]+/g, " ").trim() || "个人日记";
        return `---\ntitle: ${cleanTitle}\ncate: ${cleanCate}\ntime: ${time}\n---\n${content.trim()}\n`;
    }

    function normalizeTime(raw) {
        const m = /^\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(raw || "");
        return m ? `${m[1]} ${m[2]}` : fmtLocal();
    }

    async function loadPosts() {
        const index = await getRepoJson("posts/index.json", []);
        state.indexFiles = Array.isArray(index) ? index.filter((f) => typeof f === "string" && f.endsWith(".md")) : [];

        const results = new Array(state.indexFiles.length);
        let cursor = 0;
        async function worker() {
            while (cursor < state.indexFiles.length) {
                const i = cursor++;
                const filename = state.indexFiles[i];
                try {
                    const data = await api(`${REPO_API}/contents/${encodePath("posts/" + filename)}?ref=${CFG.branch}`);
                    results[i] = parsePost(filename, b64ToUtf8(data.content));
                } catch (err) {
                    if (err.code === "unauthorized" || err.code === "network") throw err;
                    // 索引里的幽灵条目跳过
                    results[i] = null;
                }
            }
        }
        await Promise.all(Array.from({ length: Math.min(6, state.indexFiles.length) }, worker));
        state.posts = results.filter(Boolean).sort((a, b) => b.time.localeCompare(a.time));
        renderCateMenu();
        renderPostList();
    }

    function loadCustomCates() {
        try {
            const arr = JSON.parse(localStorage.getItem("studio-custom-cates") || "[]");
            return Array.isArray(arr) ? arr.filter((s) => typeof s === "string" && s.trim()) : [];
        } catch { return []; }
    }

    function saveCustomCates(list) {
        try { localStorage.setItem("studio-custom-cates", JSON.stringify(list)); } catch {}
    }

    function allCateNames() {
        const set = new Set();
        state.posts.forEach((p) => { if (p.cate) set.add(p.cate); });
        (state.customCates || []).forEach((c) => set.add(c));
        set.add("技术");
        set.add("个人日记");
        return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
    }

    function renderCateMenu() {
        const menu = $("#cateMenu");
        if (!menu) return;
        const current = $("#fCate").value.trim();
        const names = allCateNames();
        const counts = {};
        state.posts.forEach((p) => { counts[p.cate] = (counts[p.cate] || 0) + 1; });
        menu.innerHTML = `
            <div class="st-cate-new">
                <input type="text" id="cateNewInput" placeholder="输入新分类名，回车添加" autocomplete="off">
                <button type="button" id="cateNewBtn">添加</button>
            </div>
            <div class="st-cate-items">
                ${names.map((name) => `
                    <button type="button" class="st-cate-item ${name === current ? "active" : ""}" data-cate="${esc(name)}">
                        <span>${esc(name)}</span><span class="st-cate-count">${counts[name] ? counts[name] + " 篇" : ""}</span>
                    </button>`).join("")}
            </div>`;
    }

    function openCateMenu() {
        renderCateMenu();
        $("#cateMenu").classList.remove("hidden");
    }

    function closeCateMenu() {
        $("#cateMenu").classList.add("hidden");
    }

    function pickCategory(name) {
        $("#fCate").value = name;
        $("#fCate").dispatchEvent(new Event("input", { bubbles: true }));
        closeCateMenu();
    }

    function createCategoryFromMenu() {
        const input = $("#cateNewInput");
        const name = input ? input.value.trim() : "";
        if (!name) { toast("请输入新分类名称"); if (input) input.focus(); return; }
        const custom = loadCustomCates();
        if (!custom.includes(name)) { custom.push(name); saveCustomCates(custom); }
        state.customCates = custom;
        pickCategory(name);
        toast("已选择新分类：" + name);
    }

    function renderPostList() {
        const box = $("#postList");
        const q = state.search.toLowerCase();
        const filtered = state.posts.filter((p) =>
            !q || p.title.toLowerCase().includes(q) || p.content.toLowerCase().includes(q) || p.cate.toLowerCase().includes(q));

        if (!filtered.length) {
            box.innerHTML = `<div class="st-empty">${q ? "没有匹配的文章" : "仓库里还没有文章"}</div>`;
            return;
        }
        box.innerHTML = "";
        filtered.forEach((p) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "st-post-item" + (state.ed && state.ed.id === p.id && state.ed.isExisting ? " active" : "");
            btn.innerHTML = `
                <span class="st-post-title">${esc(p.title)}</span>
                <span class="st-post-meta"><span>${esc(p.cate)}</span><span>${esc((p.time || "").slice(0, 10))}</span></span>`;
            btn.addEventListener("click", () => openExistingPost(p.id));
            box.appendChild(btn);
        });
    }

    /* ---------- 本地草稿 ---------- */
    const draftKeyFor = (id) => "studio-draft-v1:" + (id || "new");

    function readDraft(key) {
        try { return JSON.parse(localStorage.getItem(draftKeyFor(key)) || "null"); } catch { return null; }
    }

    function snapshotNow() {
        if (!sourceMode) syncVisualToSource(false);
        return JSON.stringify({
            title: $("#fTitle").value,
            cate: $("#fCate").value,
            time: $("#fTime").value,
            content: $("#fContent").value,
        });
    }

    function writeDraft(showToast) {
        if (!state.ed) return;
        const snap = snapshotNow();
        const d = JSON.parse(snap);
        const unchanged = !!state.ed.cleanSnapshot && snap === state.ed.cleanSnapshot;
        const empty = !d.title.trim() && !d.content.trim();
        if (unchanged || empty) {
            localStorage.removeItem(draftKeyFor(state.ed.draftKey));
            state.ed.dirty = false;
            $("#draftStatus").textContent = unchanged ? (state.ed.isExisting ? "与仓库内容一致" : "尚未修改") : "内容为空";
            if (showToast) toast(unchanged ? "当前没有未发布的修改" : "当前内容为空");
            return;
        }
        d.savedAt = Date.now();
        try { localStorage.setItem(draftKeyFor(state.ed.draftKey), JSON.stringify(d)); }
        catch { toast("浏览器本地存储空间不足，草稿未保存"); return; }
        state.ed.dirty = true;
        $("#draftStatus").textContent = `本机草稿已自动保存 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
        if (showToast) toast("草稿已保存到本机浏览器");
    }

    let autosaveTimer = null;
    function onFieldInput() {
        $("#draftBanner").classList.add("hidden");
        state.ed.dirty = true;
        $("#draftStatus").textContent = "编辑中（自动保存中…）";
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => writeDraft(false), 500);
        if (previewOn) schedulePreview();
    }

    function offerDraft(key) {
        const draft = readDraft(key);
        const banner = $("#draftBanner");
        if (!draft || (!String(draft.title || "").trim() && !String(draft.content || "").trim())) {
            banner.classList.add("hidden");
            return;
        }
        banner.innerHTML = "";
        const span = document.createElement("span");
        span.textContent = `检测到未发布的本机草稿（${new Date(draft.savedAt || Date.now()).toLocaleString("zh-CN")}）`;
        const btns = document.createElement("div");
        btns.className = "banner-btns";
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "st-btn st-btn-primary";
        restore.textContent = "恢复草稿";
        restore.addEventListener("click", () => {
            $("#fTitle").value = draft.title || "";
            $("#fCate").value = draft.cate || "技术";
            $("#fTime").value = draft.time || fmtLocal();
            $("#fContent").value = draft.content || "";
            renderVisualFromMarkdown(draft.content || "");
            banner.classList.add("hidden");
            state.ed.dirty = true;
            $("#draftStatus").textContent = "已恢复本机草稿（尚未发布）";
            if (previewOn) renderPreview();
        });
        const drop = document.createElement("button");
        drop.type = "button";
        drop.className = "st-btn st-btn-ghost";
        drop.textContent = "丢弃";
        drop.addEventListener("click", () => {
            localStorage.removeItem(draftKeyFor(key));
            banner.classList.add("hidden");
        });
        btns.appendChild(restore);
        btns.appendChild(drop);
        banner.appendChild(span);
        banner.appendChild(btns);
        banner.classList.remove("hidden");
    }

    /* ---------- 编辑器载入与切换 ---------- */
    function confirmLeave() {
        if (!state.ed || !state.ed.dirty) return true;
        writeDraft(false);
        return confirm("当前修改已自动存为本机草稿，但尚未发布上线。\n\n确定切换文章吗？（下次回到这篇文章可恢复本地草稿）");
    }

    function fillEditor(data) {
        $("#fTitle").value = data.title || "";
        $("#fCate").value = data.cate || "技术";
        $("#fTime").value = data.time || fmtLocal();
        $("#fContent").value = data.content || "";
        renderVisualFromMarkdown(data.content || "");
        updateEditorLayout();
        if (state.ed) state.ed.cleanSnapshot = snapshotNow();
    }

    function updatePendingBadge() {
        const key = state.ed ? state.ed.draftKey : "";
        const n = (state.imageQueues.get(key) || []).length;
        const label = $("#pendingImgsLabel");
        label.classList.toggle("hidden", n === 0);
        label.textContent = n ? `· ${n} 张新图待随发布提交` : "";
    }

    function openNewPost(force = false) {
        if (!force && !confirmLeave()) return;
        clearTimeout(autosaveTimer);
        state.ed = {
            draftKey: "new",
            id: null,
            filename: null,
            path: null,
            isExisting: false,
            dirty: false,
        };
        fillEditor({ title: "", cate: "技术", time: fmtLocal(), content: "" });
        $("#edModeLabel").textContent = "新文章";
        $("#deletePostBtn").classList.add("hidden");
        $("#fileHint").textContent = "发布时自动生成文件名";
        $("#draftStatus").textContent = "尚未修改";
        $("#publishBanner").classList.add("hidden");
        offerDraft("new");
        updatePendingBadge();
        renderPostList();
        if (previewOn) renderPreview();
    }

    function openExistingPost(id, force = false) {
        const p = state.posts.find((x) => x.id === id);
        if (!p) { toast("文章尚未加载或不存在"); return; }
        if (!force && !(state.ed && state.ed.isExisting && state.ed.id === id) && !confirmLeave()) return;
        clearTimeout(autosaveTimer);
        state.ed = {
            draftKey: p.id,
            id: p.id,
            filename: p.filename,
            path: p.path,
            isExisting: true,
            dirty: false,
        };
        fillEditor(p);
        $("#edModeLabel").textContent = "编辑已发布文章";
        $("#deletePostBtn").classList.remove("hidden");
        $("#fileHint").textContent = p.path + "（文件名保持不变）";
        $("#draftStatus").textContent = "已加载仓库版本";
        $("#publishBanner").classList.add("hidden");
        offerDraft(p.id);
        updatePendingBadge();
        renderPostList();
        if (previewOn) renderPreview();
    }

    /* ---------- 静态 SEO 页面与 sitemap 同步（与仓库同一次原子提交） ---------- */
    async function fetchRepoText(path) {
        const data = await api(`${REPO_API}/contents/${encodePath(path)}?ref=${CFG.branch}`);
        return b64ToUtf8(data.content);
    }

    function renderStaticBodyHtml(md) {
        const html = typeof marked !== "undefined" ? marked.parse(md || "", { breaks: true, gfm: true }) : escapeHtmlText(md || "");
        return html.replace(/<li>([^<：，。；\n]{2,24})：/g, '<li><strong class="md-lead">$1：</strong>');
    }

    async function buildStaticBundleFiles(posts) {
        if (typeof PageTemplates === "undefined") throw new Error("页面模板模块未加载，请刷新后台页面");
        const [curIndexHtml, curBlogHtml] = await Promise.all([
            fetchRepoText("index.html"),
            fetchRepoText("blog.html"),
        ]);
        const injected = PageTemplates.injectStaticLists(curIndexHtml, curBlogHtml, posts);
        return {
            "index.html": injected.indexHtml,
            "blog.html": injected.blogHtml,
            "sitemap.xml": PageTemplates.buildSitemap(posts),
            "robots.txt": PageTemplates.robotsTxt(),
        };
    }

    /* ---------- 发布与删除（单次提交） ---------- */
    function showPublishBanner(html, isError = false) {
        const b = $("#publishBanner");
        b.classList.toggle("error", isError);
        b.innerHTML = html;
        b.classList.remove("hidden");
    }

    async function publishPost() {
        const ed = state.ed;
        if (!ed || state.publishing) return;
        const title = $("#fTitle").value.trim();
        if (!title) { toast("请填写文章标题"); $("#fTitle").focus(); return; }
        const cate = $("#fCate").value.trim() || "个人日记";
        const time = normalizeTime($("#fTime").value);
        $("#fTime").value = time;
        const content = $("#fContent").value;

        const id = ed.isExisting ? ed.id : makePostId();
        const filename = ed.isExisting ? ed.filename : id + ".md";
        const path = "posts/" + filename;

        const nextIndex = state.indexFiles.includes(filename)
            ? [...state.indexFiles]
            : [...state.indexFiles, filename];

        const entry = { id, filename, path, title, cate, time, content: content.trim() };
        const nextPosts = ed.isExisting
            ? state.posts.map((p) => (p.id === id ? entry : p))
            : [entry, ...state.posts];

        const queue = state.imageQueues.get(ed.draftKey) || [];
        const binaryFiles = {};
        queue.forEach((img) => { binaryFiles[img.path] = img.base64; });

        state.publishing = true;
        setBusy(true, "正在生成静态页…");
        try {
            const staticFiles = await buildStaticBundleFiles(nextPosts);
            const textFiles = {
                [path]: buildMarkdown({ title, cate, time, content }),
                [PageTemplates.postPath(id)]: PageTemplates.renderArticlePage({
                    id, title, cate, time, content: content.trim(),
                    bodyHtml: renderStaticBodyHtml(content),
                }),
                "posts/index.json": JSON.stringify(nextIndex, null, 2),
                ...staticFiles,
            };
            setBusy(true, "正在提交…");
            const sha = await commitChanges({
                textFiles,
                binaryFiles,
                deletePaths: [],
                message: `📝 ${ed.isExisting ? "更新" : "发布"}日志：${title}`,
            });

            localStorage.removeItem(draftKeyFor(ed.draftKey));
            state.imageQueues.delete(ed.draftKey);
            state.indexFiles = nextIndex;

            state.posts = [...nextPosts].sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));

            state.ed = { draftKey: id, id, filename, path, isExisting: true, dirty: false };
            state.ed.cleanSnapshot = snapshotNow();
            $("#edModeLabel").textContent = "编辑已发布文章";
            $("#deletePostBtn").classList.remove("hidden");
            $("#fileHint").textContent = path + "（文件名保持不变）";
            $("#draftStatus").textContent = `已发布 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
            updatePendingBadge();
            renderCateMenu();
            renderPostList();

            const viewUrl = `p/${encodeURIComponent(id)}.html`;
            showPublishBanner(`
                <span>已提交到 GitHub（commit <code>${esc(sha.slice(0, 7))}</code>，单次提交）。已同步生成静态页、Sitemap 与列表；Pages 部署约 30–60 秒后即可被搜索引擎和访客访问。</span>
                <div class="banner-btns"><a href="index.html" target="_blank" rel="noopener">查看主页 ↗</a><a href="${viewUrl}" target="_blank" rel="noopener">打开文章页 ↗</a></div>`);
            toast("发布成功，已提交 GitHub");
        } catch (err) {
            await handleApiError(err);
            if (!$("#loginView").classList.contains("hidden")) return;
            showPublishBanner("发布失败：" + esc(err.message) + "（本地草稿已自动保留）", true);
        } finally {
            state.publishing = false;
            setBusy(false);
        }
    }

    async function deleteCurrentPost() {
        const ed = state.ed;
        if (!ed || !ed.isExisting || state.publishing) return;
        if (!confirm(`确定删除「${$("#fTitle").value}」吗？\n\n会从仓库删除 ${ed.path} 并同步更新索引（单次提交），此操作不可在后台撤销。`)) return;

        const nextIndex = state.indexFiles.filter((f) => f !== ed.filename);
        const nextPosts = state.posts.filter((p) => p.id !== ed.id);
        state.publishing = true;
        setBusy(true, "正在同步删除…");
        try {
            const staticFiles = await buildStaticBundleFiles(nextPosts);
            const sha = await commitChanges({
                textFiles: {
                    "posts/index.json": JSON.stringify(nextIndex, null, 2),
                    ...staticFiles,
                },
                deletePaths: [ed.path, PageTemplates.postPath(ed.id)],
                message: `🗑 删除日志：${ed.filename}`,
            });
            localStorage.removeItem(draftKeyFor(ed.id));
            state.imageQueues.delete(ed.draftKey);
            state.indexFiles = nextIndex;
            state.posts = nextPosts;
            openNewPost(true);
            showPublishBanner(`已提交删除（commit <code>${esc(sha.slice(0, 7))}</code>）。Pages 部署约 20–60 秒后全站移除。`);
        } catch (err) {
            await handleApiError(err);
            if (!$("#loginView").classList.contains("hidden")) return;
            showPublishBanner("删除失败：" + esc(err.message), true);
        } finally {
            state.publishing = false;
            setBusy(false);
        }
    }

    function setBusy(busy, label) {
        $("#publishBtn").disabled = busy;
        $("#deletePostBtn").disabled = busy;
        $("#newPostBtn").disabled = busy;
        $("#publishBtn").textContent = busy ? label : "发布上线";
    }

    /* ---------- 图片上传与剪贴板粘贴 ---------- */
    function imageExt(file) {
        const map = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
        if (map[file.type]) return map[file.type];
        const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
        return /^[a-z0-9]{2,4}$/.test(ext) ? ext : "jpg";
    }

    function processImage(file) {
        return new Promise((resolve, reject) => {
            const previewUrl = URL.createObjectURL(file);
            const ext = imageExt(file);
            if (file.type === "image/gif" || file.size <= 600 * 1024) {
                readFileBase64(file).then((base64) => resolve({ base64, ext, previewUrl })).catch(reject);
                return;
            }
            const srcUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(srcUrl);
                const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext("2d");
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve({ base64: canvas.toDataURL("image/jpeg", 0.86).split(",")[1], ext: "jpg", previewUrl });
            };
            img.onerror = () => {
                URL.revokeObjectURL(srcUrl);
                reject(new Error("图片解析失败"));
            };
            img.src = srcUrl;
        });
    }

    /* ---------- 笔记模式（可视化编辑）与 Markdown 源码互通 ---------- */
    let sourceMode = false;
    let previewOn = false;
    let previewTimer = null;
    let lastVisualRange = null;
    let selectedImg = null;
    let syncingVisual = false;

    function escapeHtmlText(s) {
        return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function escapeMdText(s) {
        return String(s ?? "")
            .replace(/\u00a0/g, " ")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/`/g, "\\`")
            .replace(/\*/g, "\\*")
            .replace(/\[/g, "\\[")
            .replace(/\]/g, "\\]");
    }

    function resolveImgPath(img) {
        if (img.dataset.path) return img.dataset.path;
        const srcAttr = img.getAttribute("src") || "";
        const queues = [...state.imageQueues.values()].flat();
        const hit = queues.find((q) => q.previewUrl === srcAttr || q.path === srcAttr);
        return hit ? hit.path : srcAttr;
    }

    function resolveImgPreview(src) {
        const queues = [...state.imageQueues.values()].flat();
        const hit = queues.find((q) => q.path === src);
        return hit ? hit.previewUrl : src;
    }

    function inlineMdOf(nodes, htmlMode) {
        return Array.from(nodes).map((n) => serializeInlineNode(n, htmlMode)).join("");
    }

    function serializeInlineNode(n, htmlMode) {
        if (n.nodeType === 3) return htmlMode ? escapeHtmlText(n.nodeValue) : escapeMdText(n.nodeValue);
        if (n.nodeType !== 1) return "";
        const tag = n.tagName;
        if (tag === "BR") return "<br>";
        if (tag === "IMG") return serializeImgBlock(n, "left", null);
        if (tag === "STRONG" || tag === "B") {
            const inner = inlineMdOf(n.childNodes, htmlMode);
            if (n.parentElement && (n.parentElement.tagName === "STRONG" || n.parentElement.tagName === "B")) return inner;
            return inner.trim() ? (htmlMode ? `<strong>${inner}</strong>` : `**${inner}**`) : inner;
        }
        if (tag === "EM" || tag === "I") {
            const inner = inlineMdOf(n.childNodes, htmlMode);
            if (n.parentElement && (n.parentElement.tagName === "EM" || n.parentElement.tagName === "I")) return inner;
            return inner.trim() ? (htmlMode ? `<em>${inner}</em>` : `*${inner}*`) : inner;
        }
        if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
            const inner = inlineMdOf(n.childNodes, htmlMode);
            return inner.trim() ? (htmlMode ? `<del>${inner}</del>` : `~~${inner}~~`) : inner;
        }
        if (tag === "CODE") {
            if (n.parentElement && n.parentElement.tagName === "PRE") return "";
            const txt = n.textContent.replace(/\u00a0/g, " ");
            if (htmlMode) return `<code>${escapeHtmlText(txt)}</code>`;
            return txt.includes("`") ? ` ``${txt}`` ` : `\`${txt}\``;
        }
        if (tag === "A") {
            const inner = inlineMdOf(n.childNodes, htmlMode);
            const href = n.getAttribute("href") || "";
            if (!inner) return "";
            if (htmlMode) return `<a href="${escapeHtmlText(href)}">${inner}</a>`;
            return href ? `[${inner}](${href})` : inner;
        }
        if (tag === "U" || tag === "MARK") {
            const inner = inlineMdOf(n.childNodes, htmlMode);
            const t = tag.toLowerCase();
            return inner ? `<${t}>${inner}</${t}>` : inner;
        }
        // SPAN / FONT 等容器：保留文本与常见内联样式
        let inner = inlineMdOf(n.childNodes, htmlMode);
        const style = n.getAttribute("style") || "";
        if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style) && inner.trim()) {
            inner = htmlMode ? `<strong>${inner}</strong>` : `**${inner}**`;
        }
        if (/font-style\s*:\s*italic/i.test(style) && inner.trim()) {
            inner = htmlMode ? `<em>${inner}</em>` : `*${inner}*`;
        }
        if (/line-through/i.test(style) && inner.trim()) {
            inner = htmlMode ? `<del>${inner}</del>` : `~~${inner}~~`;
        }
        return inner;
    }

    function serializeImgBlock(img, defaultAlign = "left", captionText = null) {
        const src = resolveImgPath(img);
        if (!src || src.startsWith("blob:")) return "";
        const alt = (img.getAttribute("alt") || "").replace(/"/g, "&quot;").replace(/\n/g, " ");
        const align = (img.dataset.align || defaultAlign || "left").toLowerCase();
        const width = Math.min(100, Math.max(10, Math.round(Number(img.dataset.width || parseFloat(img.style.width)) || 100)));
        if (align === "left" && width === 100 && !captionText) {
            return `![${alt}](${src})`;
        }
        const capHtml = captionText ? `<figcaption style="margin-top:8px;font-size:13px;color:var(--card-dim)">${escapeHtmlText(captionText)}</figcaption>` : "";
        return `<figure style="margin:24px 0;text-align:${align}" align="${align}"><img src="${src}" alt="${alt}" style="width:${width}%;display:inline-block">${capHtml}</figure>`;
    }

    const BLOCK_TAGS = new Set(["P", "DIV", "SECTION", "ARTICLE", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE", "PRE", "FIGURE", "TABLE", "HR"]);
    const isBlockNode = (n) => n.nodeType === 1 && BLOCK_TAGS.has(n.tagName);

    function serializeBlockContainer(nodes, depth = 0, align = "") {
        const blocks = [];
        let inlineRun = [];
        const flush = () => {
            if (!inlineRun.length) return;
            let text = inlineMdOf(inlineRun, !!(align && align !== "left"));
            inlineRun = [];
            text = text.replace(/^(?:<br\s*\/?>|\s)+|(?:<br\s*\/?>|\s)+$/gi, "");
            if (!text) return;
            if (align && align !== "left") {
                blocks.push(`<p align="${align}" style="text-align:${align}">${text}</p>`);
            } else {
                blocks.push(text);
            }
        };
        Array.from(nodes).forEach((n) => {
            if (isBlockNode(n)) {
                flush();
                blocks.push(...serializeBlockNode(n, depth, align));
            } else {
                inlineRun.push(n);
            }
        });
        flush();
        return blocks;
    }

    function blockAlignOf(el, fallback = "") {
        const a = el.dataset.align || el.getAttribute("align") || el.style.textAlign || fallback || "";
        return ["left", "center", "right"].includes(a) ? a : (a ? "left" : "");
    }

    function serializeList(listEl, depth) {
        const ordered = listEl.tagName === "OL";
        const indent = "  ".repeat(depth);
        const lines = [];
        Array.from(listEl.children).filter((c) => c.tagName === "LI").forEach((li, idx) => {
            const nested = [];
            const inlineNodes = [];
            let cb = null;
            Array.from(li.childNodes).forEach((n) => {
                if (n.nodeType === 1 && (n.tagName === "UL" || n.tagName === "OL")) nested.push(...serializeList(n, depth + 1));
                else if (n.nodeType === 1 && n.tagName === "INPUT" && n.type === "checkbox") cb = n;
                else inlineNodes.push(n);
            });
            const text = inlineMdOf(inlineNodes, false).replace(/<br\s*\/?>/gi, " ").replace(/\s{2,}/g, " ").replace(/^\s+/, "").trim();
            const marker = cb ? `- [${cb.checked || cb.hasAttribute("checked") ? "x" : " "}] ` : ordered ? `${idx + 1}. ` : "- ";
            lines.push(`${indent}${marker}${text}`.trimEnd());
            if (nested.length) lines.push(...nested);
        });
        return lines;
    }

    function serializeTable(table) {
        const rows = Array.from(table.querySelectorAll("tr"));
        if (!rows.length) return "";
        const cellsOf = (r) => Array.from(r.children).filter((c) => c.tagName === "TD" || c.tagName === "TH")
            .map((c) => inlineMdOf(c.childNodes, false).replace(/<br\s*\/?>/gi, " ").replace(/\|/g, "\\|").trim());
        const first = cellsOf(rows[0]);
        const lines = [`| ${first.join(" | ")} |`, `| ${first.map(() => "---").join(" | ")} |`];
        rows.slice(1).forEach((r) => { const c = cellsOf(r); lines.push(`| ${c.join(" | ")} |`); });
        return lines.join("\n");
    }

    function serializeBlockNode(el, depth, inheritedAlign = "") {
        const tag = el.tagName;
        if (tag === "HR") return ["---"];
        if (tag === "PRE") {
            const codeEl = el.querySelector("code") || el;
            const txt = codeEl.textContent.replace(/\n$/, "");
            const cls = codeEl.className || el.className || "";
            const lang = (cls.match(/language-([\w-]+)/) || [])[1] || "";
            const fence = txt.includes("```") ? "````" : "```";
            return [`${fence}${lang}\n${txt}\n${fence}`];
        }
        if (tag === "TABLE") { const t = serializeTable(el); return t ? [t] : []; }
        if (tag === "UL" || tag === "OL") { const l = serializeList(el, depth); return l.length ? [l.join("\n")] : []; }
        if (tag === "BLOCKQUOTE") {
            const inner = serializeBlockContainer(el.childNodes, depth, "").join("\n\n");
            if (!inner) return [];
            return [inner.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")];
        }
        if (tag === "FIGURE") {
            const img = el.querySelector("img");
            if (!img) return [];
            const capEl = el.querySelector("figcaption");
            const cap = capEl ? capEl.textContent.trim() : null;
            const align = blockAlignOf(el, inheritedAlign || "left") || "left";
            const width = Math.round(Number(el.dataset.width || img.dataset.width || parseFloat(img.style.width)) || 100);
            return [serializeImgBlockWith(img, align, width, cap)];
        }
        if (/^H[1-6]$/.test(tag)) {
            const lvl = Math.min(4, Number(tag.slice(1)));
            const inner = inlineMdOf(el.childNodes, false).replace(/<br\s*\/?>/gi, " ").trim();
            return inner ? [`${"#".repeat(lvl)} ${inner}`] : [];
        }
        // P / DIV 等块：若只含图片则按对齐图片输出，否则按文本段落输出
        const align = blockAlignOf(el, inheritedAlign || "");
        const imgs = el.querySelectorAll("img");
        const plainText = (el.textContent || "").replace(/\u00a0/g, " ").trim();
        if (imgs.length && !plainText && !el.querySelector("figure")) {
            return Array.from(imgs).map((img) => {
                const fig = img.closest("figure");
                if (fig) return serializeBlockNode(fig, depth)[0] || "";
                const w = Math.round(Number(img.dataset.width || parseFloat(img.style.width)) || 100);
                return serializeImgBlockWith(img, align || img.dataset.align || "left", w, null);
            }).filter(Boolean);
        }
        const blocks = serializeBlockContainer(el.childNodes, depth, align || inheritedAlign || "");
        if (blocks.length) return blocks;
        return plainText ? [align && align !== "left" ? `<p align="${align}">${escapeHtmlText(plainText)}</p>` : escapeMdText(plainText)] : [];
    }

    function serializeImgBlockWith(img, align, width, captionText) {
        const src = resolveImgPath(img);
        if (!src || src.startsWith("blob:")) return "";
        const alt = (img.getAttribute("alt") || "").replace(/"/g, "&quot;").replace(/\n/g, " ");
        const w = Math.min(100, Math.max(10, Math.round(Number(width) || 100)));
        if (align === "left" && w === 100 && !captionText) return `![${alt}](${src})`;
        const capHtml = captionText ? `<figcaption style="margin-top:8px;font-size:13px;color:var(--card-dim)">${escapeHtmlText(captionText)}</figcaption>` : "";
        return `<figure style="margin:24px 0;text-align:${align}" align="${align}"><img src="${src}" alt="${alt}" style="width:${w}%;display:inline-block">${capHtml}</figure>`;
    }

    function serializeVisual() {
        const ve = $("#visualEditor");
        const blocks = serializeBlockContainer(ve.childNodes, 0, "").map((s) => s.replace(/^\n+|\n+$/g, "")).filter((s) => s.trim());
        return blocks.join("\n\n");
    }

    function safeSerializeVisual() {
        try {
            return serializeVisual();
        } catch (err) {
            console.error("序列化兜底：", err);
            return ($("#visualEditor").innerText || "").trim();
        }
    }

    function syncVisualToSource(triggerInput) {
        if (sourceMode || syncingVisual) return;
        $("#fContent").value = safeSerializeVisual();
        if (triggerInput) onFieldInput();
    }

    function renderVisualFromMarkdown(md) {
        const ve = $("#visualEditor");
        if (!ve) return;
        hideImgBubble();
        lastVisualRange = null;
        syncingVisual = true;
        try {
            const html = md && md.trim() && typeof marked !== "undefined"
                ? marked.parse(md, { breaks: true, gfm: true })
                : "<p><br></p>";
            ve.innerHTML = html;

            // 统一把图片放进 figure 容器，记录相对仓库路径与对齐/宽度
            const rawImgs = Array.from(ve.querySelectorAll("img")).filter((img) => !img.closest("figure"));
            rawImgs.forEach((img) => {
                const parent = img.parentElement;
                const fig = document.createElement("figure");
                const pAlign = blockAlignOf(parent, "") || img.dataset.align || "left";
                const w = Math.round(Number(parseFloat(img.style.width)) || 100);
                fig.dataset.align = pAlign;
                fig.dataset.width = String(w);
                fig.style.margin = "24px 0";
                fig.style.textAlign = pAlign;
                if (parent && (parent.tagName === "P" || parent.tagName === "DIV") && parent.textContent.trim() === "" && parent.querySelectorAll("img").length === 1) {
                    parent.replaceWith(fig);
                } else {
                    img.replaceWith(fig);
                }
                fig.appendChild(img);
                img.style.display = "inline-block";
                if (!img.style.width) img.style.width = w + "%";
            });
            ve.querySelectorAll("figure").forEach((fig) => {
                const img = fig.querySelector("img");
                if (!img) return;
                const origSrc = img.getAttribute("src") || "";
                const queues = [...state.imageQueues.values()].flat();
                const hit = queues.find((q) => q.path === origSrc || q.previewUrl === origSrc);
                const repoPath = hit ? hit.path : origSrc;
                img.dataset.path = repoPath;
                if (hit) img.src = hit.previewUrl;
                if (!fig.dataset.align) fig.dataset.align = blockAlignOf(fig, "left") || "left";
                if (!fig.dataset.width) fig.dataset.width = String(Math.round(Number(parseFloat(img.style.width)) || 100));
                img.style.width = (fig.dataset.width || "100") + "%";
                img.style.display = "inline-block";
            });
            if (!ve.innerHTML.trim()) ve.innerHTML = "<p><br></p>";
            enableTaskCheckboxes(ve);
        } finally {
            syncingVisual = false;
        }
        resetVisualHistory();
    }

    function updateEditorLayout() {
        const ve = $("#visualEditor"), ta = $("#fContent"), pv = $("#previewPane");
        ve.classList.toggle("hidden", sourceMode);
        ta.classList.toggle("hidden", !sourceMode);
        $("#richToolbar").classList.toggle("hidden", sourceMode);
        $("#sourceTools").classList.toggle("hidden", !sourceMode);
        $("#previewToggle").classList.toggle("hidden", !sourceMode);
        $("#previewToggle").textContent = previewOn ? "关闭预览" : "分栏预览";
        const showPv = sourceMode && previewOn;
        pv.classList.toggle("hidden", !showPv);
        $("#editorSplit").classList.toggle("preview-on", showPv);
        $("#modeVisualBtn").classList.toggle("active", !sourceMode);
        $("#modeSourceBtn").classList.toggle("active", sourceMode);
        if (sourceMode) { hideImgBubble(); closeSlashMenu(); }
    }

    function setSourceMode(on) {
        if (typeof painter !== "undefined" && painter.active) stopFormatPainter();
        if (on === sourceMode) return;
        if (on) {
            try { syncVisualToSource(false); } catch (_) {}
            sourceMode = true;
            previewOn = false;
        } else {
            try { renderVisualFromMarkdown($("#fContent").value); } catch (err) { console.error(err); }
            sourceMode = false;
            previewOn = false;
        }
        updateEditorLayout();
    }

    function saveVisualSelection() {
        syncBlockStyleSelect();
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        const ve = $("#visualEditor");
        if (ve && ve.contains(range.commonAncestorContainer)) {
            lastVisualRange = range.cloneRange();
        }
    }

    function restoreVisualSelection() {
        const ve = $("#visualEditor");
        ve.focus();
        const sel = window.getSelection();
        sel.removeAllRanges();
        if (lastVisualRange && ve.contains(lastVisualRange.commonAncestorContainer)) {
            try { sel.addRange(lastVisualRange); return; } catch (_) {}
        }
        const r = document.createRange();
        r.selectNodeContents(ve);
        r.collapse(false);
        sel.addRange(r);
        lastVisualRange = r.cloneRange();
    }

    function enableTaskCheckboxes(rootEl) {
        if (!rootEl) return;
        rootEl.querySelectorAll('input[type="checkbox"]').forEach((input) => {
            input.disabled = false;
        });
    }

    /* ---------- 笔记模式撤销 / 重做历史栈（覆盖手动 DOM 格式变更） ---------- */
    const visualHist = { undo: [], redo: [], last: null, lastCategory: "", lastTime: 0, forceBreak: false };
    let historyApplying = false;
    let currentNativeInputCat = "";

    function getNodePath(rootEl, node) {
        const path = [];
        let cur = node;
        while (cur && cur !== rootEl) {
            const p = cur.parentNode;
            if (!p) return null;
            path.unshift(Array.prototype.indexOf.call(p.childNodes, cur));
            cur = p;
        }
        return cur === rootEl ? path : null;
    }

    function resolveNodePath(rootEl, path) {
        let cur = rootEl;
        for (let i = 0; path && i < path.length; i++) {
            if (!cur || !cur.childNodes || path[i] >= cur.childNodes.length) return null;
            cur = cur.childNodes[path[i]];
        }
        return cur;
    }

    function snapshotEditorState() {
        const ve = $("#visualEditor");
        if (!ve) return null;
        const st = { html: ve.innerHTML, sp: null, so: 0, ep: null, eo: 0 };
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
            const r = sel.getRangeAt(0);
            if (ve.contains(r.commonAncestorContainer)) {
                st.sp = getNodePath(ve, r.startContainer);
                st.so = r.startOffset;
                st.ep = getNodePath(ve, r.endContainer);
                st.eo = r.endOffset;
            }
        }
        return st;
    }

    function resetVisualHistory() {
        visualHist.undo.length = 0;
        visualHist.redo.length = 0;
        visualHist.last = snapshotEditorState();
        visualHist.lastCategory = "";
        visualHist.lastTime = 0;
        visualHist.forceBreak = false;
    }

    function recordHistoryAfterMutation(inputCat) {
        if (historyApplying || sourceMode || syncingVisual) return;
        const ve = $("#visualEditor");
        if (!ve) return;
        const cur = snapshotEditorState();
        if (!cur) return;
        if (!visualHist.last) { visualHist.last = cur; return; }

        if (visualHist.last.html !== cur.html) {
            const now = Date.now();
            let merge = false;
            if (inputCat === "text" || inputCat === "delete") {
                merge = !visualHist.forceBreak && visualHist.lastCategory === inputCat && (now - visualHist.lastTime < 900);
            }
            if (!merge) {
                visualHist.undo.push(visualHist.last);
                if (visualHist.undo.length > 100) visualHist.undo.shift();
            }
            visualHist.redo.length = 0;
            visualHist.lastCategory = inputCat === "text" || inputCat === "delete" ? inputCat : "";
            visualHist.lastTime = now;
            visualHist.forceBreak = false;
        }
        visualHist.last = cur;
    }

    function restoreEditorSnapshot(st) {
        const ve = $("#visualEditor");
        if (!ve || !st) return;
        historyApplying = true;
        try {
            ve.innerHTML = st.html;
            enableTaskCheckboxes(ve);
            const sNode = st.sp ? resolveNodePath(ve, st.sp) : null;
            const eNode = st.ep ? resolveNodePath(ve, st.ep) : sNode;
            ve.focus();
            const sel = window.getSelection();
            sel.removeAllRanges();
            if (sNode) {
                const r = document.createRange();
                try {
                    const maxS = sNode.nodeType === 3 ? sNode.nodeValue.length : sNode.childNodes.length;
                    r.setStart(sNode, Math.min(st.so, maxS));
                    if (eNode) {
                        const maxE = eNode.nodeType === 3 ? eNode.nodeValue.length : eNode.childNodes.length;
                        r.setEnd(eNode, Math.min(st.eo, maxE));
                    }
                } catch (_) {
                    r.selectNodeContents(ve);
                    r.collapse(false);
                }
                sel.addRange(r);
            }
            afterVisualMutation();
            syncBlockStyleSelect();
        } finally {
            historyApplying = false;
            visualHist.last = snapshotEditorState();
        }
    }

    function undoVisualHistory() {
        if (sourceMode) return;
        if (!visualHist.undo.length) return;
        const cur = snapshotEditorState() || visualHist.last;
        if (cur) visualHist.redo.push(cur);
        const prev = visualHist.undo.pop();
        visualHist.lastCategory = "";
        visualHist.forceBreak = false;
        restoreEditorSnapshot(prev);
    }

    function redoVisualHistory() {
        if (sourceMode) return;
        if (!visualHist.redo.length) return;
        const cur = snapshotEditorState() || visualHist.last;
        if (cur) visualHist.undo.push(cur);
        const next = visualHist.redo.pop();
        visualHist.lastCategory = "";
        visualHist.forceBreak = false;
        restoreEditorSnapshot(next);
    }

    function afterVisualMutation() {
        enableTaskCheckboxes($("#visualEditor"));
        syncVisualToSource(false);
        onFieldInput();
        if (previewOn) schedulePreview();
        saveVisualSelection();
        recordHistoryAfterMutation(currentNativeInputCat);
    }

    function execVisual(cmd, value = null) {
        if (sourceMode) return;
        hideImgBubble();
        restoreVisualSelection();
        document.execCommand(cmd, false, value);
        afterVisualMutation();
    }

    function wrapSelectedInTag(tagName, placeholder) {
        if (sourceMode) return;
        hideImgBubble();
        restoreVisualSelection();
        const sel = window.getSelection();
        if (!sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        const existing = tagName === "mark" || tagName === "code" ? findAncestor(tagName) : null;
        if (existing) {
            const frag = document.createDocumentFragment();
            while (existing.firstChild) frag.appendChild(existing.firstChild);
            existing.replaceWith(frag);
        } else {
            const el = document.createElement(tagName);
            if (range.collapsed) el.textContent = placeholder || (tagName === "mark" ? "高亮文字" : "code");
            else el.appendChild(range.extractContents());
            range.insertNode(el);
            const r = document.createRange();
            r.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(r);
        }
        afterVisualMutation();
    }

    function findAncestor(tagName) {
        const sel = window.getSelection();
        if (!sel || !sel.anchorNode) return null;
        let node = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
        const ve = $("#visualEditor");
        while (node && node !== ve) {
            if (node.nodeName && node.nodeName.toLowerCase() === tagName.toLowerCase()) return node;
            node = node.parentElement;
        }
        return null;
    }

    function insertHtmlAtVisual(html) {
        restoreVisualSelection();
        document.execCommand("insertHTML", false, html);
        afterVisualMutation();
    }

    function insertVisualCodeBlock() {
        const taSel = window.getSelection();
        let txt = "";
        if (taSel && taSel.rangeCount) txt = taSel.toString();
        const html = `<pre><code>${escapeHtmlText(txt || "// 代码")}</code></pre><p><br></p>`;
        insertHtmlAtVisual(html);
    }

    /* 简单输入弹窗（用于链接地址等） */
    function askText(title, placeholder, defaultValue = "") {
        return new Promise((resolve) => {
            const mask = document.createElement("div");
            mask.className = "st-modal-mask";
            mask.innerHTML = `
                <div class="st-modal" role="dialog" aria-label="${escapeHtmlText(title)}">
                    <div class="st-modal-title">${escapeHtmlText(title)}</div>
                    <input type="text" class="st-modal-input" placeholder="${escapeHtmlText(placeholder)}" value="${escapeHtmlText(defaultValue)}">
                    <div class="st-modal-ops"><button type="button" data-cancel>取消</button><button type="button" data-ok class="st-modal-primary">确定</button></div>
                </div>`;
            document.body.appendChild(mask);
            const input = mask.querySelector("input");
            const finish = (val) => { mask.remove(); resolve(val); };
            mask.querySelector("[data-ok]").addEventListener("click", () => finish(input.value.trim() || null));
            mask.querySelector("[data-cancel]").addEventListener("click", () => finish(null));
            mask.addEventListener("mousedown", (e) => { if (e.target === mask) finish(null); });
            input.addEventListener("keydown", (e) => {
                if (e.key === "Enter") { e.preventDefault(); finish(input.value.trim() || null); }
                else if (e.key === "Escape") finish(null);
            });
            input.focus();
            input.select();
        });
    }

    /* ---------- 富文本 / Markdown 粘贴处理 ---------- */
    function looksLikeMarkdown(text) {
        const t = String(text || "");
        if (/^ {0,3}#{1,6}\s+/m.test(t)) return true;
        if (/^ {0,3}>\s+/m.test(t)) return true;
        if (/^ {0,3}(?:[-*+]|\d+\.)\s+/m.test(t)) return true;
        if (/```/.test(t)) return true;
        if (/!\[[^\]]*\]\([^)]+\)/.test(t) || /\[[^\]]+\]\([^)]+\)/.test(t)) return true;
        if (/(\*\*|__)[^\n]+?\1/.test(t) || /~~[^\n]+~~/.test(t)) return true;
        if (/^\|.*\|/m.test(t)) return true;
        return false;
    }

    function insertPlainTextBlocks(text) {
        const paras = String(text || "").split(/\n\s*\n/).map((chunk) =>
            chunk.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
        if (!paras.length) return;
        const html = paras.map((p) => `<p>${escapeHtmlText(p)}</p>`).join("");
        restoreVisualSelection();
        document.execCommand("insertHTML", false, html);
    }

    function sanitizePastedHtml(rawHtml) {
        let src = String(rawHtml || "");
        const mStart = src.indexOf("<!--StartFragment-->");
        const mEnd = src.indexOf("<!--EndFragment-->");
        if (mStart >= 0 && mEnd > mStart) src = src.slice(mStart + 20, mEnd);

        const tpl = document.createElement("template");
        tpl.innerHTML = src;

        tpl.content.querySelectorAll("script,style,iframe,object,embed,link,meta,noscript,form,button,input,select,textarea,.code-block-header,.mermaid-block-header,.markdown-code-preview").forEach((el) => el.remove());

        const ALLOWED = new Set([
            "P", "DIV", "BR", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI",
            "BLOCKQUOTE", "PRE", "CODE", "STRONG", "B", "EM", "I", "DEL", "S", "STRIKE",
            "MARK", "U", "A", "IMG", "FIGURE", "FIGCAPTION", "TABLE", "THEAD", "TBODY",
            "TFOOT", "TR", "TH", "TD", "HR", "SPAN",
        ]);

        // 解包非标准标签（Vue/组件自定义标签等），保留内部语义元素
        for (let pass = 0; pass < 5; pass++) {
            const els = Array.from(tpl.content.querySelectorAll("*")).filter((el) => !ALLOWED.has(el.tagName));
            if (!els.length) break;
            els.forEach((el) => {
                const parent = el.parentNode;
                if (!parent) return;
                while (el.firstChild) parent.insertBefore(el.firstChild, el);
                parent.removeChild(el);
            });
        }

        tpl.content.querySelectorAll("*").forEach((el) => {
            const tag = el.tagName;
            const keepAttrs = [];
            if (tag === "A") {
                const href = el.getAttribute("href") || "";
                if (href && !/^\s*javascript:/i.test(href)) keepAttrs.push(["href", href]);
            } else if (tag === "IMG") {
                const srcAttr = el.getAttribute("src") || "";
                if (!srcAttr || /^blob:/i.test(srcAttr) || /^\s*javascript:/i.test(srcAttr)) {
                    el.remove();
                    return;
                }
                keepAttrs.push(["src", srcAttr]);
                const alt = el.getAttribute("alt");
                if (alt !== null) keepAttrs.push(["alt", alt]);
            }
            const style = el.getAttribute("style") || "";
            let keepStyle = "";
            if (["P", "DIV", "BLOCKQUOTE", "TH", "TD"].includes(tag)) {
                const ta = (/text-align\s*:\s*(left|center|right|justify)/i.exec(style) || [])[1];
                if (ta) keepStyle = `text-align:${ta}`;
            } else if (tag === "IMG") {
                const w = (/width\s*:\s*([\d.]+)%/.exec(style) || [])[1];
                if (w) keepStyle = `width:${Math.min(100, Math.max(10, Math.round(Number(w))))}%`;
            } else if (tag === "SPAN") {
                const fw = (/font-weight\s*:\s*([^;]+)/i.exec(style) || [])[1];
                const fs = (/font-style\s*:\s*(italic)/i.exec(style) || [])[1];
                const isBold = !!(fw && (fw.includes("bold") || Number(fw) >= 600));
                const isItalic = !!fs;
                if (isBold || isItalic) {
                    let wrap;
                    if (isBold && isItalic) {
                        wrap = document.createElement("strong");
                        const inner = document.createElement("em");
                        wrap.appendChild(inner);
                    } else {
                        wrap = document.createElement(isBold ? "strong" : "em");
                    }
                    const targetNode = wrap.firstChild || wrap;
                    Array.from(el.attributes).forEach((at) => el.removeAttribute(at.name));
                    while (el.firstChild) targetNode.appendChild(el.firstChild);
                    el.replaceWith(wrap);
                    return;
                }
            }
            if (keepStyle) keepAttrs.push(["style", keepStyle]);

            Array.from(el.attributes).forEach((at) => el.removeAttribute(at.name));
            keepAttrs.forEach(([k, v]) => el.setAttribute(k, v));
            if (tag === "IMG") {
                if (!el.style.display) el.style.display = "inline-block";
            }
        });

        return tpl.innerHTML;
    }

    /* ---------- 格式刷 ---------- */
    let painter = { active: false, sticky: false, fmt: null, applying: false };

    function closestTagWithin(node, tagNames) {
        const ve = $("#visualEditor");
        let el = node && (node.nodeType === 3 ? node.parentElement : node);
        const upper = new Set(tagNames.map((t) => t.toUpperCase()));
        while (el && el !== ve) {
            if (upper.has(el.tagName)) return el;
            el = el.parentElement;
        }
        return null;
    }

    function captureInlineFormat() {
        const sel = window.getSelection();
        let node = sel && sel.anchorNode;
        let range = null;
        if (sel && sel.rangeCount && !sel.isCollapsed) {
            range = sel.getRangeAt(0);
            node = range.startContainer;
        }
        if (node && node.nodeType === 1) {
            try {
                const walker = document.createTreeWalker(node, 4, {
                    acceptNode: (t) => (!range || range.intersectsNode(t)) && t.nodeValue && t.nodeValue.trim() ? 1 : 2,
                });
                const firstText = walker.nextNode();
                if (firstText) node = firstText;
            } catch (_) {}
        }
        if (!node || !$("#visualEditor").contains(node)) return null;
        const bold = !!closestTagWithin(node, ["STRONG", "B"]) || /font-weight\s*:\s*(bold|[6-9]00)/i.test((closestTagWithin(node, ["SPAN"]) || {}).getAttribute?.("style") || "");
        const italic = !!closestTagWithin(node, ["EM", "I"]) || /font-style\s*:\s*italic/i.test((closestTagWithin(node, ["SPAN"]) || {}).getAttribute?.("style") || "");
        const strike = !!closestTagWithin(node, ["DEL", "S", "STRIKE"]) || /line-through/i.test((closestTagWithin(node, ["SPAN"]) || {}).getAttribute?.("style") || "");
        const mark = !!closestTagWithin(node, ["MARK"]);
        const codeNode = closestTagWithin(node, ["CODE"]);
        const code = !!codeNode && !(codeNode.parentElement && codeNode.parentElement.tagName === "PRE");
        return { bold, italic, strike, mark, code };
    }

    function unwrapInlineWrappersInFragment(frag) {
        for (let pass = 0; pass < 8; pass++) {
            const list = Array.from(frag.querySelectorAll("strong,b,em,i,del,s,strike,mark,code"));
            if (!list.length) break;
            list.forEach((el) => {
                if (el.tagName === "CODE" && el.closest("pre")) return;
                const parent = el.parentNode;
                if (!parent) return;
                while (el.firstChild) parent.insertBefore(el.firstChild, el);
                parent.removeChild(el);
            });
        }
    }

    function applyFormatToCurrentSelection(fmt) {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
        const range = sel.getRangeAt(0);
        const ve = $("#visualEditor");
        if (!ve.contains(range.commonAncestorContainer)) return false;

        const frag = range.extractContents();
        unwrapInlineWrappersInFragment(frag);

        let content = frag;
        const tags = [];
        if (fmt.bold) tags.push("strong");
        if (fmt.italic) tags.push("em");
        if (fmt.strike) tags.push("del");
        if (fmt.mark) tags.push("mark");
        if (fmt.code) tags.push("code");

        for (let i = tags.length - 1; i >= 0; i--) {
            const wrap = document.createElement(tags[i]);
            wrap.appendChild(content);
            content = wrap;
        }

        range.insertNode(content);
        const newRange = document.createRange();
        newRange.selectNodeContents(content);
        sel.removeAllRanges();
        sel.addRange(newRange);
        afterVisualMutation();
        return true;
    }

    function updatePainterUi() {
        const btn = $("#formatPainterBtn");
        if (btn) {
            btn.classList.toggle("fp-active", painter.active);
            btn.textContent = painter.active ? (painter.sticky ? "格式刷中…" : "刷一处…") : "格式刷";
        }
        const ve = $("#visualEditor");
        if (ve) ve.style.cursor = painter.active ? "copy" : "";
    }

    function startFormatPainter(sticky) {
        const fmt = captureInlineFormat();
        if (!fmt) {
            toast("请先把光标放在带格式的文字上（或直接选中一段文字）再点格式刷");
            return;
        }
        painter = { active: true, sticky: !!sticky, fmt, applying: false };
        updatePainterUi();
        toast(sticky ? "连续格式刷已开启：依次拖选文字套用，按 Esc 结束" : "已复制格式：拖选要刷的文字即可套用");
    }

    function stopFormatPainter() {
        painter.active = false;
        painter.sticky = false;
        updatePainterUi();
    }

    function tryApplyPainterOnSelection() {
        if (!painter.active || painter.applying || sourceMode) return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || sel.isCollapsed) return;
        const r = sel.getRangeAt(0);
        if (!$("#visualEditor").contains(r.commonAncestorContainer)) return;

        painter.applying = true;
        try {
            applyFormatToCurrentSelection(painter.fmt);
            if (!painter.sticky) stopFormatPainter();
        } finally {
            painter.applying = false;
        }
    }

    /* ---------- 笔记模式行首退格式、Markdown 空格快捷规则与块类型同步 ---------- */
    function getCollapsedSelectionRange() {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
        const r = sel.getRangeAt(0);
        return $("#visualEditor").contains(r.startContainer) ? r : null;
    }

    function closestWithin(node, tags) {
        const ve = $("#visualEditor");
        const upper = new Set(tags);
        let el = node && (node.nodeType === 3 ? node.parentElement : node);
        while (el && el !== ve) {
            if (upper.has(el.tagName)) return el;
            el = el.parentElement;
        }
        return null;
    }

    function isCaretAtStartOf(blockEl, r) {
        if (!blockEl || !r || !blockEl.contains(r.startContainer)) return false;
        const pre = document.createRange();
        pre.setStart(blockEl, 0);
        pre.setEnd(r.startContainer, r.startOffset);
        return pre.toString().replace(/\u200b/g, "").length === 0;
    }

    function setCaretAt(container, offset) {
        const r = document.createRange();
        try {
            r.setStart(container, offset);
        } catch (_) {
            r.selectNodeContents(container);
        }
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        lastVisualRange = r.cloneRange();
    }

    function unwrapElementToTag(el, tagName, caretNode, caretOffset) {
        const target = document.createElement(tagName);
        while (el.firstChild) target.appendChild(el.firstChild);
        if (!target.childNodes.length || (target.childNodes.length === 1 && target.firstChild.nodeName === "BR")) {
            target.innerHTML = "<br>";
        }
        el.replaceWith(target);
        if (caretNode === el) {
            setCaretAt(target, Math.min(caretOffset, target.childNodes.length));
        } else if (caretNode && target.contains(caretNode)) {
            setCaretAt(caretNode, caretNode.nodeType === 3 ? Math.min(caretOffset, caretNode.nodeValue.length) : Math.min(caretOffset, caretNode.childNodes.length));
        } else {
            setCaretAt(target, 0);
        }
        return target;
    }

    function ve_contains(n) { return $("#visualEditor").contains(n); }
    function targetContains(rootEl, n) { return rootEl === n || rootEl.contains(n); }

    function handleSmartBackspace() {
        if (sourceMode) return false;
        const r = getCollapsedSelectionRange();
        if (!r) return false;

        const heading = closestWithin(r.startContainer, ["H1", "H2", "H3", "H4", "H5", "H6"]);
        if (heading && isCaretAtStartOf(heading, r)) {
            unwrapElementToTag(heading, "p", r.startContainer, r.startOffset);
            afterVisualMutation();
            return true;
        }

        const pre = closestWithin(r.startContainer, ["PRE"]);
        if (pre && isCaretAtStartOf(pre, r)) {
            const cn = r.startContainer, co = r.startOffset;
            const p = document.createElement("p");
            const txt = (pre.textContent || "").replace(/\n$/, "");
            p.innerHTML = txt ? escapeHtmlText(txt).replace(/\n/g, "<br>") : "<br>";
            pre.replaceWith(p);
            if (cn && targetContains(p, cn) && cn.nodeType === 3) setCaretAt(cn, Math.min(co, cn.nodeValue.length));
            else setCaretAt(p, 0);
            afterVisualMutation();
            return true;
        }

        const bq = closestWithin(r.startContainer, ["BLOCKQUOTE"]);
        if (bq && isCaretAtStartOf(bq, r)) {
            const cn = r.startContainer, co = r.startOffset;
            const frag = document.createDocumentFragment();
            while (bq.firstChild) frag.appendChild(bq.firstChild);
            const firstEl = frag.firstElementChild;
            bq.replaceWith(frag);
            if (cn && ve_contains(cn)) {
                setCaretAt(cn, cn.nodeType === 3 ? Math.min(co, cn.nodeValue.length) : co);
            } else if (firstEl) {
                setCaretAt(firstEl, 0);
            }
            afterVisualMutation();
            return true;
        }
        return false;
    }

    function handleMarkdownSpaceRule(e) {
        if (sourceMode || e.isComposing || e.keyCode === 229) return false;
        const r = getCollapsedSelectionRange();
        if (!r) return false;
        const blk = closestWithin(r.startContainer, ["P", "DIV"]);
        if (!blk || blk.parentElement !== $("#visualEditor")) return false;

        const pre = document.createRange();
        pre.setStart(blk, 0);
        pre.setEnd(r.startContainer, r.startOffset);
        const marker = pre.toString();
        const restAfterCaret = (blk.textContent || "").slice(marker.length);

        let tag = null;
        if (/^#{1,3}$/.test(marker)) tag = "h" + marker.length;
        else if (marker === ">") tag = "blockquote";

        if (!tag) return false;

        if (tag === "blockquote") {
            const bq = document.createElement("blockquote");
            const p = document.createElement("p");
            p.textContent = restAfterCaret;
            if (!restAfterCaret) p.innerHTML = "<br>";
            bq.appendChild(p);
            blk.replaceWith(bq);
            setCaretAt(p, 0);
        } else {
            const h = document.createElement(tag);
            h.textContent = restAfterCaret;
            if (!restAfterCaret) h.innerHTML = "<br>";
            blk.replaceWith(h);
            setCaretAt(h, 0);
        }
        afterVisualMutation();
        return true;
    }

    function syncBlockStyleSelect() {
        const sel = window.getSelection();
        if (!sel || !sel.anchorNode) return;
        const ve = $("#visualEditor");
        if (!ve || !ve.contains(sel.anchorNode)) return;
        const selBlock = $("#blockStyleSel");
        if (!selBlock) return;
        if (closestWithin(sel.anchorNode, ["BLOCKQUOTE"])) selBlock.value = "blockquote";
        else {
            const h = closestWithin(sel.anchorNode, ["H1", "H2", "H3"]);
            selBlock.value = h ? h.tagName.toLowerCase() : "p";
        }
    }

    /* ---------- 飞书风格「/」斜杠命令菜单 ---------- */
    const SLASH_ITEMS = [
        { id: "text", name: "正文文本", icon: "T", key: "text", keywords: ["text", "zw", "zhengwen", "正文", "文本", "p"], desc: "普通段落" },
        { id: "h1", name: "一级标题", icon: "H1", key: "h1", keywords: ["h1", "1", "yiji", "yj", "标题1", "一级标题"], desc: "# 一级标题" },
        { id: "h2", name: "二级标题", icon: "H2", key: "h2", keywords: ["h2", "2", "erji", "ej", "标题2", "二级标题"], desc: "## 二级标题" },
        { id: "h3", name: "三级标题", icon: "H3", key: "h3", keywords: ["h3", "3", "sanji", "sj", "标题3", "三级标题"], desc: "### 三级标题" },
        { id: "h4", name: "四级标题", icon: "H4", key: "h4", keywords: ["h4", "4", "siji", "标题4", "四级标题"], desc: "#### 四级标题" },
        { id: "ul", name: "无序列表", icon: "•≡", key: "ul", keywords: ["ul", "list", "wx", "wuxu", "无序", "无序列表", "列表", "圆点"], desc: "圆点符号列表" },
        { id: "ol", name: "有序列表", icon: "1.", key: "ol", keywords: ["ol", "yx", "youxu", "有序", "有序列表", "编号", "编号列表", "数字"], desc: "自动编号列表" },
        { id: "todo", name: "待办任务", icon: "☑", key: "todo", keywords: ["todo", "task", "rw", "待办", "任务", "任务列表", "待办事项", "勾选"], desc: "可勾选的任务项" },
        { id: "code", name: "代码块", icon: "</>", key: "code", keywords: ["code", "pre", "dm", "daima", "代码", "代码块"], desc: "带语言标识的代码块" },
        { id: "quote", name: "引用块", icon: "“", key: "quote", keywords: ["quote", "bq", "yy", "yinyong", "引用", "引用块"], desc: "竖线引用段落" },
        { id: "table", name: "表格", icon: "田", key: "table", keywords: ["table", "bg", "biaoge", "表格", "格子"], desc: "3 列 Markdown 表格" },
        { id: "hr", name: "分割线", icon: "—", key: "hr", keywords: ["hr", "divider", "fgx", "分割", "分割线", "分隔线", "横线"], desc: "水平分隔线" },
        { id: "image", name: "图片", icon: "图", key: "image", keywords: ["image", "img", "pic", "tp", "tupian", "图片", "插图"], desc: "从本地选择并上传" },
    ];

    const slashState = { active: false, tokenRange: null, topBlock: null, query: "", matches: [], activeIndex: 0, preSnapshot: null, undoDepth: 0, _nextPreSnap: null, _nextUndoDepth: 0 };

    function closeSlashMenu() {
        slashState.active = false;
        slashState.tokenRange = null;
        slashState.topBlock = null;
        slashState.query = "";
        slashState.matches = [];
        slashState.activeIndex = 0;
        slashState.preSnapshot = null;
        slashState.undoDepth = 0;
        const menu = $("#slashMenu");
        if (menu) menu.classList.add("hidden");
    }

    function scoreSlashItem(item, q) {
        if (!q) return 100 - SLASH_ITEMS.indexOf(item);
        q = q.toLowerCase();
        let best = -1;
        item.keywords.forEach((raw) => {
            const k = String(raw).toLowerCase();
            let sc = -1;
            if (k === q) sc = 1200;
            else if (k.startsWith(q)) sc = 900 - (k.length - q.length) * 2;
            else if (k.includes(q)) sc = 600 - k.indexOf(q) * 3;
            if (sc > best) best = sc;
        });
        if (item.key === q) best += 80;
        return best;
    }

    function getTopVisualBlock(node) {
        const ve = $("#visualEditor");
        let el = node && (node.nodeType === 3 ? node.parentElement : node);
        while (el && el.parentElement !== ve) el = el.parentElement;
        return el && el.parentElement === ve ? el : null;
    }

    function detectSlashToken() {
        const r = getCollapsedSelectionRange();
        if (!r || r.startContainer.nodeType !== 3) return null;
        const topBlock = getTopVisualBlock(r.startContainer);
        if (!topBlock || topBlock.tagName === "PRE") return null;
        const nodeVal = r.startContainer.nodeValue || "";
        const localBefore = nodeVal.slice(0, r.startOffset);
        const m = localBefore.match(/\/([^\s/]{0,24})$/);
        if (!m) return null;
        const token = m[0];
        const idx = r.startOffset - token.length;
        if (idx > 0 && !/[\s\u00a0\u3001\u3002\uff0c\uff1a\uff1b\uff01\uff1f\uff08\uff09]/.test(localBefore[idx - 1])) return null;
        if (idx === 0) {
            const pre = document.createRange();
            pre.setStart(topBlock, 0);
            pre.setEnd(r.startContainer, 0);
            const beforeText = pre.toString();
            if (beforeText && !/[\s\u00a0\u3001\u3002\uff0c\uff1a\uff1b\uff01\uff1f\uff08\uff09]\s*$/.test(beforeText)) return null;
        }
        const tokenRange = document.createRange();
        tokenRange.setStart(r.startContainer, idx);
        tokenRange.setEnd(r.startContainer, r.startOffset);
        return { topBlock, tokenRange, query: m[1] || "" };
    }

    function renderSlashMenu() {
        const menu = $("#slashMenu");
        if (!menu) return;
        menu.innerHTML = "";
        const head = document.createElement("div");
        head.className = "st-slash-head";
        head.innerHTML = `<span>${slashState.query ? `筛选：${escapeHtmlText(slashState.query)}` : "关键词（h1 / code / todo）"}</span><span>↑↓ 选择 · ↵ 插入</span>`;
        menu.appendChild(head);

        slashState.matches.forEach((item, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "st-slash-item" + (idx === slashState.activeIndex ? " active" : "");
            btn.setAttribute("role", "option");
            btn.setAttribute("aria-selected", idx === slashState.activeIndex ? "true" : "false");
            btn.tabIndex = -1;
            btn.innerHTML = `
                <span class="st-slash-icon">${escapeHtmlText(item.icon)}</span>
                <span class="st-slash-name">${escapeHtmlText(item.name)}<span class="st-slash-desc">${escapeHtmlText(item.desc)}</span></span>
                <span class="st-slash-key">${escapeHtmlText(item.key)}</span>`;
            btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
            btn.addEventListener("mouseenter", () => {
                if (slashState.activeIndex !== idx) {
                    slashState.activeIndex = idx;
                    updateSlashActiveClass();
                }
            });
            btn.addEventListener("click", (e) => {
                e.preventDefault();
                applySlashCommand(item);
            });
            menu.appendChild(btn);
        });
    }

    function updateSlashActiveClass() {
        const menu = $("#slashMenu");
        if (!menu) return;
        const items = menu.querySelectorAll(".st-slash-item");
        items.forEach((el, i) => {
            el.classList.toggle("active", i === slashState.activeIndex);
            el.setAttribute("aria-selected", i === slashState.activeIndex ? "true" : "false");
        });
        const activeEl = items[slashState.activeIndex];
        if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
    }

    function positionSlashMenu() {
        const menu = $("#slashMenu");
        if (!menu || slashState.active === false || !slashState.tokenRange) return;
        let rect = null;
        try {
            const rects = slashState.tokenRange.getClientRects();
            rect = rects && rects.length ? rects[rects.length - 1] : slashState.tokenRange.getBoundingClientRect();
        } catch (_) {}
        if (!rect || (!rect.width && !rect.height)) {
            const topBlockRect = slashState.topBlock ? slashState.topBlock.getBoundingClientRect() : null;
            rect = topBlockRect || { left: 200, right: 200, top: 200, bottom: 220 };
        }
        const mw = 300;
        const mh = Math.min(menu.offsetHeight || 320, 360);
        let left = rect.left;
        let top = rect.bottom + 6;
        if (top + mh > window.innerHeight - 12) top = Math.max(8, rect.top - mh - 6);
        left = Math.max(12, Math.min(left, window.innerWidth - mw - 12));
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        menu.style.width = `${mw}px`;
    }

    function updateSlashMenu() {
        if (sourceMode || (document.activeElement && document.activeElement.closest && document.activeElement.closest("#slashMenu"))) return;
        const token = detectSlashToken();
        if (!token) { closeSlashMenu(); return; }
        const matches = SLASH_ITEMS
            .map((it) => ({ it, score: scoreSlashItem(it, token.query) }))
            .filter((x) => x.score >= 0)
            .sort((a, b) => b.score - a.score)
            .map((x) => x.it);
        if (!matches.length) { closeSlashMenu(); return; }

        const prevId = slashState.active && slashState.matches[slashState.activeIndex] ? slashState.matches[slashState.activeIndex].id : null;
        const wasActive = slashState.active;
        slashState.active = true;
        if (!wasActive && slashState._nextPreSnap) {
            slashState.preSnapshot = slashState._nextPreSnap;
            slashState.undoDepth = slashState._nextUndoDepth || 0;
        }
        slashState.tokenRange = token.tokenRange;
        slashState.topBlock = token.topBlock;
        slashState.query = token.query;
        slashState.matches = matches;
        const prevIdx = prevId ? matches.findIndex((it) => it.id === prevId) : -1;
        slashState.activeIndex = prevIdx >= 0 ? prevIdx : 0;

        const menu = $("#slashMenu");
        if (menu) menu.classList.remove("hidden");
        renderSlashMenu();
        requestAnimationFrame(positionSlashMenu);
    }

    function placeCaretSmartEnd(el) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let lastText = null, n;
        while ((n = walker.nextNode())) { if (n.nodeValue) lastText = n; }
        if (lastText) setCaretAt(lastText, lastText.nodeValue.length);
        else setCaretAt(el, 0);
    }

    function makeInlineBlockFrom(blk, tagName) {
        const el = document.createElement(tagName);
        let src = blk;
        if (blk && blk.tagName === "BLOCKQUOTE") src = blk.querySelector("p") || blk;
        if (src) {
            while (src.firstChild) {
                const ch = src.firstChild;
                if (ch.nodeType === 1 && ch.tagName === "BR") { src.removeChild(ch); continue; }
                el.appendChild(ch);
            }
        }
        if (!el.textContent.trim() && !el.querySelector("img")) el.innerHTML = "<br>";
        return el;
    }

    function ensureParagraphAfter(el) {
        if (!el.nextElementSibling) {
            const p = document.createElement("p");
            p.innerHTML = "<br>";
            el.after(p);
            return p;
        }
        return el.nextElementSibling;
    }

    function executeSlashBlock(id, blk) {
        const ve = $("#visualEditor");
        const isSimpleBlock = blk && ["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"].includes(blk.tagName);

        if (id === "text" || id === "h1" || id === "h2" || id === "h3" || id === "h4") {
            const tag = id === "text" ? "p" : id;
            if (isSimpleBlock && blk.tagName !== "BLOCKQUOTE") {
                const el = makeInlineBlockFrom(blk, tag);
                blk.replaceWith(el);
                placeCaretSmartEnd(el);
            } else {
                const el = document.createElement(tag);
                el.innerHTML = "<br>";
                if (blk && blk.isConnected) blk.after(el); else ve.appendChild(el);
                setCaretAt(el, 0);
            }
            return false;
        }

        if (id === "quote") {
            const bq = document.createElement("blockquote");
            bq.appendChild(makeInlineBlockFrom(blk, "p"));
            if (isSimpleBlock) blk.replaceWith(bq);
            else if (blk && blk.isConnected) blk.after(bq);
            else ve.appendChild(bq);
            placeCaretSmartEnd(bq.querySelector("p"));
            return false;
        }

        if (id === "ul" || id === "ol" || id === "todo") {
            const list = document.createElement(id === "ol" ? "ol" : "ul");
            const li = document.createElement("li");
            if (id === "todo") {
                const cb = document.createElement("input");
                cb.type = "checkbox";
                li.appendChild(cb);
                const space = document.createTextNode(" ");
                li.appendChild(space);
                list.appendChild(li);
                if (isSimpleBlock && blk.tagName !== "BLOCKQUOTE") blk.replaceWith(list);
                else if (blk && blk.isConnected) blk.after(list);
                else ve.appendChild(list);
                setCaretAt(space, 1);
            } else {
                li.innerHTML = "<br>";
                list.appendChild(li);
                if (blk && blk.tagName === "P" || (blk && blk.tagName === "DIV")) blk.replaceWith(list);
                else if (blk && blk.isConnected) blk.after(list);
                else ve.appendChild(list);
                setCaretAt(li, 0);
            }
            return false;
        }

        if (id === "code") {
            const pre = document.createElement("pre");
            const code = document.createElement("code");
            code.innerHTML = "<br>";
            pre.appendChild(code);
            if (blk && (blk.tagName === "P" || blk.tagName === "DIV")) blk.replaceWith(pre);
            else if (blk && blk.isConnected) blk.after(pre);
            else ve.appendChild(pre);
            ensureParagraphAfter(pre);
            setCaretAt(code, 0);
            return false;
        }

        if (id === "table") {
            const table = document.createElement("table");
            table.innerHTML = "<thead><tr><th><br></th><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody>";
            if (blk && (blk.tagName === "P" || blk.tagName === "DIV")) blk.replaceWith(table);
            else if (blk && blk.isConnected) blk.after(table);
            else ve.appendChild(table);
            ensureParagraphAfter(table);
            setCaretAt(table.querySelector("th"), 0);
            return false;
        }

        if (id === "hr") {
            const hr = document.createElement("hr");
            const p = document.createElement("p");
            p.innerHTML = "<br>";
            if (blk && (blk.tagName === "P" || blk.tagName === "DIV")) {
                blk.replaceWith(hr);
                hr.after(p);
            } else if (blk && blk.isConnected) {
                blk.after(hr);
                hr.after(p);
            } else {
                ve.appendChild(hr);
                ve.appendChild(p);
            }
            setCaretAt(p, 0);
            return false;
        }

        if (id === "image") {
            let anchor = null;
            if (blk && (blk.tagName === "P" || blk.tagName === "DIV")) {
                anchor = blk;
                if (!anchor.textContent.trim() && !anchor.querySelector("img")) anchor.innerHTML = "<br>";
            } else {
                anchor = document.createElement("p");
                anchor.innerHTML = "<br>";
                if (blk && blk.isConnected) blk.after(anchor); else ve.appendChild(anchor);
            }
            setCaretAt(anchor, 0);
            return true;
        }
        return false;
    }

    function applySlashCommand(item) {
        const fresh = detectSlashToken();
        const rangeToDel = fresh ? fresh.tokenRange : (slashState.tokenRange || null);
        const blk = fresh ? fresh.topBlock : slashState.topBlock;
        const preSnap = slashState.preSnapshot;
        const undoDepth = slashState.undoDepth;
        closeSlashMenu();
        if (!rangeToDel) { restoreVisualSelection(); return; }

        if (preSnap) {
            visualHist.undo.length = Math.min(visualHist.undo.length, undoDepth);
            visualHist.last = Object.assign({}, preSnap);
            visualHist.lastCategory = "";
            visualHist.forceBreak = true;
        }

        rangeToDel.deleteContents();
        if (blk && blk.isConnected && !blk.textContent.replace(/\u00a0/g, "").trim() && !blk.querySelector("img,table,pre")) {
            blk.innerHTML = "<br>";
        }
        const openPicker = executeSlashBlock(item.id, blk);
        afterVisualMutation();
        if (openPicker) {
            const picker = $("#imgPicker");
            if (picker) picker.click();
        }
    }

    /* ---------- 图片选择与浮动气泡工具条 ---------- */
    function ensureImageFigure(img) {
        let fig = img.closest("figure");
        if (fig && $("#visualEditor").contains(fig)) return fig;
        fig = document.createElement("figure");
        fig.dataset.align = "center";
        fig.dataset.width = img.dataset.width || "100";
        fig.style.margin = "24px 0";
        fig.style.textAlign = "center";
        const p = img.parentElement;
        if (p && (p.tagName === "P" || p.tagName === "DIV") && !p.textContent.trim() && p.querySelectorAll("img").length === 1) {
            p.replaceWith(fig);
        } else {
            img.replaceWith(fig);
        }
        fig.appendChild(img);
        img.style.width = (fig.dataset.width || "100") + "%";
        img.style.display = "inline-block";
        return fig;
    }

    function selectImage(img) {
        if (selectedImg && selectedImg !== img) selectedImg.classList.remove("img-selected");
        selectedImg = img;
        if (!img) { hideImgBubble(); return; }
        img.classList.add("img-selected");
        renderBubbleState();
        positionImgBubble();
        $("#imgBubble").classList.remove("hidden");
        positionImgBubble();
    }

    function hideImgBubble() {
        if (selectedImg) selectedImg.classList.remove("img-selected");
        selectedImg = null;
        const b = $("#imgBubble");
        if (b) b.classList.add("hidden");
    }

    function renderBubbleState() {
        const b = $("#imgBubble");
        if (!b || !selectedImg) return;
        const fig = selectedImg.closest("figure");
        const align = (fig && (fig.dataset.align || fig.style.textAlign)) || "left";
        const w = Math.round(Number((fig && fig.dataset.width) || parseFloat(selectedImg.style.width)) || 100);
        b.querySelectorAll("[data-img-align]").forEach((btn) => btn.classList.toggle("active", btn.dataset.imgAlign === align));
        b.querySelectorAll("[data-img-w]").forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.imgW) === w));
    }

    function positionImgBubble() {
        const b = $("#imgBubble");
        if (!b || !selectedImg || b.classList.contains("hidden")) return;
        const r = selectedImg.getBoundingClientRect();
        if (!r.width) return hideImgBubble();
        const bw = b.offsetWidth || 420;
        const bh = b.offsetHeight || 40;
        const left = Math.max(12, Math.min(window.innerWidth - bw - 12, r.left + r.width / 2 - bw / 2));
        let top = r.top - bh - 10;
        if (top < 56) top = Math.min(window.innerHeight - bh - 10, r.bottom + 10);
        b.style.left = left + "px";
        b.style.top = top + "px";
    }

    function setSelectedImageAlign(align) {
        if (!selectedImg) return;
        const fig = ensureImageFigure(selectedImg);
        fig.dataset.align = align;
        fig.style.textAlign = align;
        selectedImg.style.display = "inline-block";
        renderBubbleState();
        positionImgBubble();
        afterVisualMutation();
    }

    function setSelectedImageWidth(w) {
        if (!selectedImg) return;
        const fig = ensureImageFigure(selectedImg);
        fig.dataset.width = String(w);
        selectedImg.dataset.width = String(w);
        selectedImg.style.width = w + "%";
        renderBubbleState();
        afterVisualMutation();
    }

    function insertAtCursor(textarea, text) {
        const start = textarea.selectionStart ?? textarea.value.length;
        const end = textarea.selectionEnd ?? start;
        textarea.setRangeText(text, start, end, "end");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.focus();
    }

    function insertImagesIntoEditor(items) {
        if (!sourceMode) {
            const ve = $("#visualEditor");
            const tpl = document.createElement("template");
            items.forEach((it) => {
                tpl.innerHTML += `<figure style="margin:24px 0;text-align:center" data-align="center" data-width="100"><img src="${escapeHtmlText(it.previewUrl)}" data-path="${escapeHtmlText(it.path)}" alt="${escapeHtmlText(it.alt)}" style="width:100%;display:inline-block"></figure>`;
            });
            const tailP = document.createElement("p");
            tailP.innerHTML = "<br>";
            tpl.content.appendChild(tailP);

            let anchorBlock = null;
            if (lastVisualRange && ve.contains(lastVisualRange.commonAncestorContainer)) {
                let node = lastVisualRange.commonAncestorContainer;
                if (node.nodeType === 3) node = node.parentElement;
                while (node && node.parentElement !== ve) node = node.parentElement;
                if (node && node.parentElement === ve && node !== tailP) anchorBlock = node;
            }
            hideImgBubble();
            if (anchorBlock && anchorBlock !== tailP) anchorBlock.after(tpl.content);
            else ve.appendChild(tpl.content);
            ve.focus();
            const sel = window.getSelection();
            const r = document.createRange();
            r.selectNodeContents(tailP);
            r.collapse(false);
            sel.removeAllRanges();
            sel.addRange(r);
            afterVisualMutation();
        } else {
            const ta = $("#fContent");
            const md = items.map((it) => `![${it.alt}](${it.path})`).join("\n") + "\n";
            const start = ta.selectionStart ?? ta.value.length;
            const end = ta.selectionEnd ?? start;
            ta.setRangeText(md, start, end, "end");
            ta.dispatchEvent(new Event("input", { bubbles: true }));
            ta.focus();
        }
    }

    async function addImages(files) {
        if (!state.ed) return;
        const imgs = [...files].filter((f) => f.type.startsWith("image/"));
        if (!imgs.length) return;
        toast(`正在处理 ${imgs.length} 张图片…`);
        const key = state.ed.draftKey;
        const list = state.imageQueues.get(key) || [];
        const inserted = [];
        for (let i = 0; i < imgs.length; i++) {
            try {
                const payload = await processImage(imgs[i]);
                const path = `assets/img/posts/st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}-${i}.${payload.ext}`;
                const alt = (imgs[i].name || "图片").replace(/\.\w+$/, "").replace(/[\[\]]/g, "");
                list.push({ path, ...payload });
                inserted.push({ path, previewUrl: payload.previewUrl, alt });
            } catch (err) {
                toast(err.message || "图片处理失败");
            }
        }
        state.imageQueues.set(key, list);
        updatePendingBadge();
        if (inserted.length) insertImagesIntoEditor(inserted);
        if (previewOn && sourceMode) renderPreview();
    }

    /* ---------- Markdown 源码模式下的预览与小工具 ---------- */
    function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(renderPreview, 220);
    }

    function renderPreview() {
        if (!previewOn || !sourceMode || typeof marked === "undefined") return;
        const box = $("#previewPane");
        const html = marked.parse($("#fContent").value, { breaks: true, gfm: true })
            .replace(/<a href="(https?:[^"]+)"/g, '<a target="_blank" rel="noopener" href="$1"');
        box.innerHTML = html;
        const queue = state.ed ? (state.imageQueues.get(state.ed.draftKey) || []) : [];
        box.querySelectorAll("img").forEach((img) => {
            const raw = img.getAttribute("src");
            const pending = queue.find((q) => q.path === raw);
            if (pending) img.src = pending.previewUrl;
        });
        if (typeof MdPreview !== "undefined") MdPreview.enhance(box);
    }

    function togglePreview() {
        if (!sourceMode) return;
        previewOn = !previewOn;
        updateEditorLayout();
        if (previewOn) renderPreview();
    }

    function wrapSelection(before, after, placeholder) {
        const ta = $("#fContent");
        const s = ta.selectionStart ?? ta.value.length;
        const e = ta.selectionEnd ?? ta.value.length;
        const sel = ta.value.slice(s, e) || placeholder;
        ta.setRangeText(before + sel + after, s, e, "end");
        ta.focus();
        ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function onToolbarMd(kind) {
        if (kind === "bold") wrapSelection("**", "**", "重点");
        else if (kind === "h2") wrapSelection("\n## ", "\n", "小标题");
        else if (kind === "link") wrapSelection("[", "](https://)", "链接文字");
        else if (kind === "code") wrapSelection("\n```\n", "\n```\n", "代码");
    }

    /* ---------- 音乐管理（复用单次原子提交） ---------- */
    async function loadMusic() {
        $("#musicStatus").textContent = "正在从 GitHub 读取歌单…";
        try {
            const list = await getRepoJson("data/music.json", []);
            state.musicTracks = Array.isArray(list) ? list : [];
            state.musicLoaded = true;
            $("#musicStatus").textContent = `共 ${state.musicTracks.length} 首曲目`;
            renderMusicList();
        } catch (err) {
            await handleApiError(err);
            $("#musicStatus").textContent = "歌单加载失败：" + err.message;
        }
    }

    function renderMusicList() {
        const ul = $("#musicList");
        ul.innerHTML = "";
        if (!state.musicTracks.length) {
            ul.innerHTML = `<li class="st-muted">还没有歌曲</li>`;
            return;
        }
        state.musicTracks.forEach((t, i) => {
            const li = document.createElement("li");
            li.innerHTML = `
                <span class="st-muted">${i + 1}</span>
                <span class="st-track-name">${esc(t.name)}</span>
                <audio controls preload="none" src="${esc(t.path)}"></audio>`;
            const del = document.createElement("button");
            del.type = "button";
            del.className = "st-btn st-btn-danger";
            del.textContent = "删除";
            del.addEventListener("click", () => deleteTrack(i));
            li.appendChild(del);
            ul.appendChild(li);
        });
    }

    async function uploadTracks(files) {
        const audioFiles = [...files].filter((f) => f.type.startsWith("audio/") || /\.(mp3|ogg|wav|m4a|flac)$/i.test(f.name));
        if (!audioFiles.length) return;
        const totalBytes = audioFiles.reduce((s, f) => s + f.size, 0);
        if (totalBytes > 45 * 1024 * 1024) {
            toast("单次上传总大小请控制在 45MB 以内，可分批上传");
            return;
        }
        $("#uploadMusicBtn").disabled = true;
        try {
            $("#musicStatus").textContent = `正在读取 ${audioFiles.length} 个音频文件…`;
            const binaryFiles = {};
            const nextTracks = [...state.musicTracks];
            for (let i = 0; i < audioFiles.length; i++) {
                const f = audioFiles[i];
                const ext = (f.name.split(".").pop() || "mp3").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp3";
                const path = `assets/music/s-${Date.now().toString(36)}-${i}.${ext}`;
                binaryFiles[path] = await readFileBase64(f);
                nextTracks.push({ name: f.name.replace(/\.\w+$/, ""), path });
            }
            $("#musicStatus").textContent = "正在一次性提交音频文件与歌单…";
            const sha = await commitChanges({
                binaryFiles,
                textFiles: { "data/music.json": JSON.stringify(nextTracks, null, 2) },
                message: `🎵 上传 ${audioFiles.length} 首歌曲`,
            });
            state.musicTracks = nextTracks;
            $("#musicStatus").textContent = `已提交上传（commit ${sha.slice(0, 7)}），Pages 部署后全站可听`;
            renderMusicList();
            toast("歌曲已提交 GitHub");
        } catch (err) {
            await handleApiError(err);
            $("#musicStatus").textContent = "上传失败：" + err.message;
        } finally {
            $("#uploadMusicBtn").disabled = false;
            $("#musicPicker").value = "";
        }
    }

    async function deleteTrack(index) {
        const t = state.musicTracks[index];
        if (!t || !confirm(`确定删除歌曲「${t.name}」吗？（会同时从仓库删除音频文件）`)) return;
        const nextTracks = state.musicTracks.filter((_, i) => i !== index);
        try {
            $("#musicStatus").textContent = "正在提交删除…";
            const sha = await commitChanges({
                textFiles: { "data/music.json": JSON.stringify(nextTracks, null, 2) },
                deletePaths: [t.path],
                message: `🗑 删除歌曲：${t.name}`,
            });
            state.musicTracks = nextTracks;
            $("#musicStatus").textContent = `已提交删除（commit ${sha.slice(0, 7)}），Pages 部署后全站生效`;
            renderMusicList();
        } catch (err) {
            await handleApiError(err);
            $("#musicStatus").textContent = "删除失败：" + err.message;
        }
    }

    /* ---------- 登录与视图切换 ---------- */
    async function handleApiError(err) {
        if (err && (err.code === "unauthorized" || err.status === 401)) {
            clearTokens();
            state.token = null;
            showLogin("登录已失效（GitHub 401），请点击「用 GitHub 连接登录」重新授权，或重新粘贴有效 token。");
        }
    }

    function normalizeWorkerUrl(raw) {
        const v = String(raw || "").trim().replace(/\/+$/, "");
        if (!v) return "";
        try {
            const u = new URL(v);
            const isLocalHttp = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
            if (u.protocol !== "https:" && !isLocalHttp) return "";
            return (u.origin + u.pathname).replace(/\/+$/, "");
        } catch {
            return "";
        }
    }

    function getWorkerBase() {
        return normalizeWorkerUrl(localStorage.getItem(CFG.workerUrlKey)) || normalizeWorkerUrl(state.authConfig.workerUrl);
    }

    function updateWorkerUi() {
        const base = getWorkerBase();
        const input = $("#workerUrlInput");
        if (input && !input.value) input.value = base;
        $("#ghLoginHint").textContent = base
            ? "一键跳转 GitHub 授权，确认后自动返回后台（不用手贴 token）"
            : "首次使用需在下方展开填写一次 Worker 地址（部署后由 Wrangler 打印）";
        if (!base) $("#workerCfgDetails").open = true;
    }

    async function loadAuthConfig() {
        try {
            const r = await fetch("data/auth.json?t=" + Date.now(), { cache: "no-store" });
            if (r.ok) {
                const cfg = await r.json();
                if (cfg && typeof cfg.workerUrl === "string") state.authConfig.workerUrl = cfg.workerUrl;
            }
        } catch { /* 无配置文件时用本地保存的 Worker 地址 */ }
        updateWorkerUi();
    }

    async function exchangeOAuthSession(session) {
        const base = getWorkerBase();
        if (!base) {
            sessionStorage.removeItem(CFG.oauthSessionKey);
            showLogin("还没有配置 Worker 地址，请展开下方「首次使用」粘贴一次 Worker 地址。");
            return false;
        }
        $("#githubLoginBtn").disabled = true;
        $("#githubLoginBtn").textContent = "正在完成 GitHub 登录…";
        try {
            let resp;
            try {
                resp = await fetch(base + "/api/token", {
                    headers: { Authorization: "Bearer " + session, Accept: "application/json" },
                });
            } catch {
                showLogin("无法连接登录服务（网络异常）。会话已保留，直接再点一次「用 GitHub 连接登录」即可重试。");
                $("#githubLoginBtn").textContent = "重试完成 GitHub 登录";
                return false;
            }
            const body = await resp.json().catch(() => ({}));
            if (resp.status === 401) {
                sessionStorage.removeItem(CFG.oauthSessionKey);
                showLogin("GitHub 登录会话已过期，请重新点击「用 GitHub 连接登录」。");
                return false;
            }
            if (!resp.ok || !body.token) {
                sessionStorage.removeItem(CFG.oauthSessionKey);
                showLogin(body.error || "GitHub 登录交换失败，请重新点击授权按钮。");
                return false;
            }
            const me = await verifyToken(body.token);
            state.token = body.token;
            state.user = me.login;
            saveTokens(body.token);
            sessionStorage.removeItem(CFG.oauthSessionKey);
            enterWorkspace();
            toast("已通过 GitHub 连接登录");
            return true;
        } catch (err) {
            showLogin(err.message || "GitHub 登录校验失败，请重试。");
            return false;
        } finally {
            $("#githubLoginBtn").disabled = false;
            if (!sessionStorage.getItem(CFG.oauthSessionKey)) $("#githubLoginBtn").textContent = "用 GitHub 连接登录";
        }
    }

    async function onGitHubLoginClick() {
        const pending = sessionStorage.getItem(CFG.oauthSessionKey);
        const base = getWorkerBase();
        if (!base) {
            $("#workerCfgDetails").open = true;
            $("#workerUrlInput").focus();
            toast("请粘贴一次 Worker 地址（Wrangler 部署后打印的网址）");
            return;
        }
        if (pending) {
            await exchangeOAuthSession(pending);
            return;
        }
        location.href = base + "/auth/login";
    }

    function showLogin(noticeText) {
        $("#postsView").classList.add("hidden");
        $("#musicView").classList.add("hidden");
        $("#loginView").classList.remove("hidden");
        $("#authBadge").classList.add("hidden");
        $("#logoutBtn").classList.add("hidden");
        const notice = $("#loginNotice");
        if (noticeText) {
            notice.textContent = noticeText;
            notice.classList.remove("hidden");
        } else {
            notice.classList.add("hidden");
        }
        $("#loginHint").textContent = "粘贴 token 后登录，支持在输入框按 Enter。";
    }

    async function tryLoginWithToken(token, { silent = false, persist = true } = {}) {
        $("#loginBtn").disabled = true;
        $("#loginBtn").textContent = "验证中…";
        try {
            const me = await verifyToken(token);
            state.token = token;
            state.user = me.login;
            if (persist) saveTokens(token);
            $("#tokenInput").value = "";
            enterWorkspace();
            toast("登录成功，欢迎回来");
            return true;
        } catch (err) {
            if (!silent) showLogin(err.message);
            else {
                $("#loginHint").textContent = "本机已保存的 token 未通过验证，可重新输入 token 登录。";
                if (err.code === "unauthorized") {
                    // 仅 401 清除对应保存值；网络异常保留
                    if (localStorage.getItem(CFG.tokenKey) === token) localStorage.removeItem(CFG.tokenKey);
                    if (localStorage.getItem(CFG.legacyTokenKey) === token) localStorage.removeItem(CFG.legacyTokenKey);
                    showLogin("本机保存的 token 已过期或失效（401），请重新登录。");
                    $("#tokenInput").value = token;
                } else if (err.code === "network") {
                    $("#tokenInput").value = token;
                    showLogin("本机有 token，但暂时连不上 GitHub。token 已为你保留，网络恢复后直接点「验证并登录」即可。");
                } else {
                    $("#tokenInput").value = token;
                    showLogin(err.message);
                }
            }
            return false;
        } finally {
            $("#loginBtn").disabled = false;
            $("#loginBtn").textContent = "验证并登录";
        }
    }

    function enterWorkspace() {
        $("#loginView").classList.add("hidden");
        $("#authBadge").textContent = "已登录 @" + state.user;
        $("#authBadge").classList.remove("hidden");
        $("#logoutBtn").classList.remove("hidden");
        switchView("posts");
        loadPosts().then(() => {
            const wanted = new URLSearchParams(location.search).get("id");
            const target = wanted && state.posts.find((p) => p.id === wanted);
            if (target) openExistingPost(target.id, true);
            else openNewPost(true);
        }).catch(async (err) => {
            await handleApiError(err);
            if (!$("#loginView").classList.contains("hidden")) return;
            $("#postList").innerHTML = `<div class="st-empty">文章加载失败：${esc(err.message)}<br><br><button type="button" class="st-btn st-btn-ghost" id="retryLoadBtn">重试</button></div>`;
            const r = $("#retryLoadBtn");
            if (r) r.addEventListener("click", () => location.reload());
        });
    }

    function switchView(name) {
        if (state.ed && state.ed.dirty && name !== "posts") writeDraft(false);
        const isPosts = name === "posts";
        $("#postsView").classList.toggle("hidden", !isPosts);
        $("#musicView").classList.toggle("hidden", isPosts);
        $$(".st-nav-btn[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
        if (!isPosts && !state.musicLoaded) loadMusic();
    }

    /* ---------- 事件绑定与启动 ---------- */
    function bindEvents() {
        state.customCates = loadCustomCates();
        renderCateMenu();

        $("#cateToggleBtn").addEventListener("click", (e) => {
            e.stopPropagation();
            $("#cateMenu").classList.contains("hidden") ? openCateMenu() : closeCateMenu();
        });
        $("#fCate").addEventListener("click", () => openCateMenu());
        $("#addCateBtn").addEventListener("click", (e) => {
            e.stopPropagation();
            openCateMenu();
            const ni = $("#cateNewInput");
            if (ni) ni.focus();
        });
        $("#cateMenu").addEventListener("click", (e) => {
            e.stopPropagation();
            const item = e.target.closest("[data-cate]");
            if (item) { pickCategory(item.dataset.cate); return; }
            if (e.target.closest("#cateNewBtn")) createCategoryFromMenu();
        });
        $("#cateMenu").addEventListener("keydown", (e) => {
            if (e.key === "Enter" && e.target.id === "cateNewInput") {
                e.preventDefault();
                createCategoryFromMenu();
            } else if (e.key === "Escape") {
                closeCateMenu();
            }
        });
        document.addEventListener("click", (e) => {
            if (!e.target.closest("#cateWrap") && !e.target.closest("#addCateBtn")) closeCateMenu();
        });

        $("#githubLoginBtn").addEventListener("click", onGitHubLoginClick);
        $("#saveWorkerUrlBtn").addEventListener("click", () => {
            const norm = normalizeWorkerUrl($("#workerUrlInput").value);
            if (!norm) { toast("请输入以 https:// 开头的 Worker 地址"); return; }
            localStorage.setItem(CFG.workerUrlKey, norm);
            updateWorkerUi();
            location.href = norm + "/auth/login";
        });
        $("#workerUrlInput").addEventListener("keydown", (e) => {
            if (e.key === "Enter") $("#saveWorkerUrlBtn").click();
        });
        $("#loginBtn").addEventListener("click", () => {
            const token = $("#tokenInput").value.trim();
            if (!token) { toast("请先粘贴 token"); $("#tokenInput").focus(); return; }
            tryLoginWithToken(token, { silent: false });
        });
        $("#tokenInput").addEventListener("keydown", (e) => {
            if (e.key === "Enter") $("#loginBtn").click();
        });
        $("#logoutBtn").addEventListener("click", () => {
            if (state.ed && state.ed.dirty) writeDraft(false);
            clearTokens();
            sessionStorage.removeItem(CFG.oauthSessionKey);
            state.token = null;
            state.user = null;
            showLogin("已退出登录。本机未发布的文字草稿仍保留在浏览器里。");
        });

        $$(".st-nav-btn[data-view]").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));

        $("#newPostBtn").addEventListener("click", () => openNewPost(false));
        $("#refreshBtn").addEventListener("click", async () => {
            writeDraft(false);
            $("#refreshBtn").disabled = true;
            try {
                await loadPosts();
                toast("已从 GitHub 刷新文章列表");
                if (state.ed && state.ed.isExisting && state.posts.some((p) => p.id === state.ed.id)) {
                    openExistingPost(state.ed.id, true);
                }
            } catch (err) {
                await handleApiError(err);
                toast(err.message);
            } finally {
                $("#refreshBtn").disabled = false;
            }
        });
        $("#postSearch").addEventListener("input", (e) => {
            state.search = e.target.value.trim();
            renderPostList();
        });

        ["#fTitle", "#fCate", "#fTime", "#fContent"].forEach((sel) => $(sel).addEventListener("input", onFieldInput));
        $("#saveDraftBtn").addEventListener("click", () => writeDraft(true));
        $("#publishBtn").addEventListener("click", publishPost);
        $("#deletePostBtn").addEventListener("click", deleteCurrentPost);
        $("#previewToggle").addEventListener("click", togglePreview);

        $("#uploadImgBtn").addEventListener("click", () => $("#imgPicker").click());
        $("#imgPicker").addEventListener("change", (e) => {
            addImages(e.target.files);
            e.target.value = "";
        });
        $("#fContent").addEventListener("paste", (e) => {
            const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
            if (files.length) {
                e.preventDefault();
                addImages(files);
            }
        });

        $$("[data-md]").forEach((btn) => btn.addEventListener("click", () => onToolbarMd(btn.dataset.md)));

        /* 笔记模式绑定 */
        $("#modeVisualBtn").addEventListener("click", () => setSourceMode(false));
        $("#modeSourceBtn").addEventListener("click", () => setSourceMode(true));
        const ve = $("#visualEditor");

        $("#richToolbar").addEventListener("mousedown", (e) => {
            if (e.target.closest("button")) e.preventDefault();
        });
        $$("#richToolbar [data-vcmd]").forEach((btn) => {
            btn.addEventListener("click", () => execVisual(btn.dataset.vcmd));
        });
        $$("#richToolbar [data-vtag]").forEach((btn) => {
            btn.addEventListener("click", () => wrapSelectedInTag(btn.dataset.vtag));
        });
        $("#blockStyleSel").addEventListener("change", (e) => {
            const tag = e.target.value;
            execVisual("formatBlock", tag);
            syncBlockStyleSelect();
        });
        $$("#richToolbar [data-text-align]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const a = btn.dataset.textAlign;
                const map = { left: "justifyLeft", center: "justifyCenter", right: "justifyRight" };
                execVisual(map[a]);
            });
        });
        $("#formatPainterBtn").addEventListener("click", (e) => {
            e.preventDefault();
            if (painter.active && (painter.sticky || e.detail <= 1)) {
                stopFormatPainter();
                return;
            }
            startFormatPainter(e.detail >= 2);
        });
        $("#formatPainterBtn").addEventListener("dblclick", (e) => {
            e.preventDefault();
            if (painter.fmt) { painter.active = true; painter.sticky = true; updatePainterUi(); }
            else startFormatPainter(true);
        });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && painter.active) { e.stopPropagation(); stopFormatPainter(); }
        }, true);
        ve.addEventListener("mouseup", () => { setTimeout(tryApplyPainterOnSelection, 10); });
        ve.addEventListener("keyup", (e) => {
            if (painter.active && !painter.applying) setTimeout(tryApplyPainterOnSelection, 10);
        });
        $("#vCodeBlockBtn").addEventListener("click", insertVisualCodeBlock);
        $("#vLinkBtn").addEventListener("click", async () => {
            saveVisualSelection();
            const selText = window.getSelection() ? window.getSelection().toString() : "";
            const url = await askText("插入链接", "https://example.com", "https://");
            if (!url) return;
            restoreVisualSelection();
            if (window.getSelection().isCollapsed && selText) {
                document.execCommand("insertHTML", false, `<a href="${escapeHtmlText(url)}">${escapeHtmlText(selText)}</a>`);
            } else if (window.getSelection().isCollapsed) {
                document.execCommand("insertHTML", false, `<a href="${escapeHtmlText(url)}">链接文字</a>`);
            } else {
                document.execCommand("createLink", false, url);
            }
            afterVisualMutation();
        });

        ve.addEventListener("input", (e) => {
            const t = e.inputType || "";
            currentNativeInputCat = t.startsWith("insertText") ? "text" : t.startsWith("deleteContent") ? "delete" : "";
            try { if (!syncingVisual) afterVisualMutation(); } finally { currentNativeInputCat = ""; }
            updateSlashMenu();
        });
        ve.addEventListener("beforeinput", (e) => {
            if (e.inputType === "historyUndo") { e.preventDefault(); undoVisualHistory(); }
            else if (e.inputType === "historyRedo") { e.preventDefault(); redoVisualHistory(); }
            else if (e.inputType === "insertText" && e.data === "/" && !slashState.active && !sourceMode) {
                visualHist.forceBreak = true;
                slashState._nextPreSnap = snapshotEditorState();
                slashState._nextUndoDepth = visualHist.undo.length;
            }
        });
        ve.addEventListener("change", (e) => {
            if (e.target && e.target.matches('input[type="checkbox"]')) {
                e.target.toggleAttribute("checked", e.target.checked);
                visualHist.forceBreak = true;
                afterVisualMutation();
            }
        });
        ve.addEventListener("mouseup", () => { saveVisualSelection(); visualHist.forceBreak = true; });
        ve.addEventListener("keyup", saveVisualSelection);
        document.addEventListener("keydown", (e) => {
            if (sourceMode || !(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
            const ae = document.activeElement;
            if (!ae || (ae.tagName !== "SELECT" && !(ae.id && ae.closest("#richToolbar") && ae.tagName === "BUTTON"))) return;
            const key = e.key.toLowerCase();
            if (key === "z" && !e.shiftKey) { e.preventDefault(); closeSlashMenu(); undoVisualHistory(); }
            else if (key === "y" || (key === "z" && e.shiftKey)) { e.preventDefault(); closeSlashMenu(); redoVisualHistory(); }
        });
        document.addEventListener("selectionchange", () => {
            if (!sourceMode) saveVisualSelection();
            if (slashState.active) updateSlashMenu();
        });
        document.addEventListener("mousedown", (e) => {
            if (slashState.active && !e.target.closest("#slashMenu")) closeSlashMenu();
        });
        window.addEventListener("scroll", (e) => {
            if (slashState.active && !(e.target && e.target.closest && e.target.closest("#slashMenu"))) closeSlashMenu();
        }, true);
        ve.addEventListener("click", (e) => {
            if (e.target.tagName === "IMG") selectImage(e.target);
            else if (!e.target.closest("#imgBubble")) hideImgBubble();
        });
        ve.addEventListener("paste", (e) => {
            const cd = e.clipboardData;
            if (!cd) return;
            const files = [...(cd.files || [])].filter((f) => f.type.startsWith("image/"));
            if (files.length) {
                e.preventDefault();
                addImages(files);
                return;
            }

            const htmlData = cd.getData("text/html");
            const plain = cd.getData("text/plain");

            if (htmlData && htmlData.trim()) {
                const cleanHtml = sanitizePastedHtml(htmlData);
                if (cleanHtml && cleanHtml.replace(/<[^>]+>/g, "").trim()) {
                    e.preventDefault();
                    restoreVisualSelection();
                    document.execCommand("insertHTML", false, cleanHtml);
                    afterVisualMutation();
                    return;
                }
            }

            if (plain && plain.trim()) {
                e.preventDefault();
                if (looksLikeMarkdown(plain)) {
                    const mdHtml = marked.parse(plain, { breaks: true, gfm: true });
                    insertHtmlAtVisual(mdHtml);
                } else {
                    insertPlainTextBlocks(plain);
                }
                afterVisualMutation();
            }
        });
        ve.addEventListener("keydown", (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.isComposing) {
                const key = e.key.toLowerCase();
                if (key === "z" && !e.shiftKey) {
                    e.preventDefault();
                    closeSlashMenu();
                    undoVisualHistory();
                    return;
                }
                if (key === "y" || (key === "z" && e.shiftKey)) {
                    e.preventDefault();
                    closeSlashMenu();
                    redoVisualHistory();
                    return;
                }
            }
            if (slashState.active) {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown") {
                    e.preventDefault();
                    slashState.activeIndex = (slashState.activeIndex + 1) % slashState.matches.length;
                    updateSlashActiveClass();
                    return;
                }
                if (e.key === "ArrowUp") {
                    e.preventDefault();
                    slashState.activeIndex = (slashState.activeIndex - 1 + slashState.matches.length) % slashState.matches.length;
                    updateSlashActiveClass();
                    return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                    e.preventDefault();
                    const item = slashState.matches[slashState.activeIndex];
                    if (item) applySlashCommand(item);
                    return;
                }
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeSlashMenu();
                    return;
                }
                if (e.key === " " || e.key === "Escape" || e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                    closeSlashMenu();
                    return;
                }
            }
            if (e.key === "Escape") { hideImgBubble(); return; }
            if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (handleSmartBackspace()) { e.preventDefault(); return; }
            }
            if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (handleMarkdownSpaceRule(e)) { e.preventDefault(); return; }
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); execVisual("bold"); }
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") { e.preventDefault(); execVisual("italic"); }
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); syncVisualToSource(false); writeDraft(true); }
        });

        const bubble = $("#imgBubble");
        bubble.addEventListener("mousedown", (e) => e.preventDefault());
        bubble.querySelectorAll("[data-img-align]").forEach((btn) => {
            btn.addEventListener("click", () => setSelectedImageAlign(btn.dataset.imgAlign));
        });
        bubble.querySelectorAll("[data-img-w]").forEach((btn) => {
            btn.addEventListener("click", () => setSelectedImageWidth(Number(btn.dataset.imgW)));
        });
        $("#imgCaptionBtn").addEventListener("click", () => {
            if (!selectedImg) return;
            const fig = ensureImageFigure(selectedImg);
            let cap = fig.querySelector("figcaption");
            if (cap) {
                cap.remove();
                renderBubbleState();
                afterVisualMutation();
                return;
            }
            cap = document.createElement("figcaption");
            cap.style.marginTop = "8px";
            cap.style.fontSize = "13px";
            cap.style.fontFamily = "inherit";
            cap.style.color = "var(--card-dim)";
            cap.style.textAlign = "inherit";
            fig.appendChild(cap);
            const r = document.createRange();
            r.selectNodeContents(cap);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(r);
            positionImgBubble();
            afterVisualMutation();
        });
        $("#imgRemoveBtn").addEventListener("click", () => {
            if (!selectedImg) return;
            const fig = selectedImg.closest("figure") || selectedImg;
            const next = document.createElement("p");
            next.innerHTML = "<br>";
            fig.replaceWith(next);
            hideImgBubble();
            afterVisualMutation();
        });
        document.addEventListener("click", (e) => {
            if (!e.target.closest("#imgBubble") && e.target.tagName !== "IMG") {
                if (selectedImg && !ve.contains(e.target)) hideImgBubble();
            }
        });
        window.addEventListener("scroll", positionImgBubble, true);
        window.addEventListener("resize", positionImgBubble);

        $("#uploadMusicBtn").addEventListener("click", () => $("#musicPicker").click());
        $("#musicPicker").addEventListener("change", (e) => {
            if (e.target.files.length) uploadTracks(e.target.files);
        });

        const skinSel = $("#studioSkinSelect");
        if (skinSel) {
            skinSel.value = document.documentElement.dataset.theme || "starry";
            skinSel.addEventListener("change", () => {
                document.documentElement.dataset.theme = skinSel.value;
                localStorage.setItem("qqzone-skin", skinSel.value);
            });
        }
        window.addEventListener("storage", (e) => {
            if (e.key === "qqzone-skin" && e.newValue) {
                document.documentElement.dataset.theme = e.newValue;
                if (skinSel) skinSel.value = e.newValue;
            }
        });

        window.addEventListener("beforeunload", (e) => {
            if (state.ed && state.ed.dirty) {
                writeDraft(false);
            }
        });
    }

    async function init() {
        bindEvents();
        renderVisualFromMarkdown("");
        updateEditorLayout();
        let hashParams = null;
        if (location.hash && location.hash.length > 1) {
            const p = new URLSearchParams(location.hash.slice(1));
            const session = p.get("session");
            const authError = p.get("auth_error") || p.get("denied");
            if (session || authError || /^(session|auth_error|denied)=/.test(location.hash.slice(1))) {
                if (typeof history !== "undefined" && history.replaceState) {
                    history.replaceState(null, "", location.pathname + location.search);
                }
                hashParams = { session, authError };
            }
        }

        await loadAuthConfig();

        if (hashParams && hashParams.session) {
            sessionStorage.setItem(CFG.oauthSessionKey, hashParams.session);
            await exchangeOAuthSession(hashParams.session);
            return;
        }
        const pendingSession = sessionStorage.getItem(CFG.oauthSessionKey);
        if (pendingSession && !(localStorage.getItem(CFG.tokenKey) || localStorage.getItem(CFG.legacyTokenKey))) {
            await exchangeOAuthSession(pendingSession);
            return;
        }

        const saved = localStorage.getItem(CFG.tokenKey) || localStorage.getItem(CFG.legacyTokenKey);
        if (saved) {
            $("#loginHint").textContent = "正在自动验证本机保存的 token…";
            await tryLoginWithToken(saved, { silent: true, persist: true });
        }
        if (hashParams && hashParams.authError) {
            showLogin(hashParams.authError);
        }
    }

    init();
})();
