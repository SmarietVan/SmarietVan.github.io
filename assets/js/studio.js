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

        const queue = state.imageQueues.get(ed.draftKey) || [];
        const binaryFiles = {};
        queue.forEach((img) => { binaryFiles[img.path] = img.base64; });
        const textFiles = {
            [path]: buildMarkdown({ title, cate, time, content }),
            "posts/index.json": JSON.stringify(nextIndex, null, 2),
        };

        state.publishing = true;
        setBusy(true, "正在提交…");
        try {
            const sha = await commitChanges({
                textFiles,
                binaryFiles,
                deletePaths: [],
                message: `📝 ${ed.isExisting ? "更新" : "发布"}日志：${title}`,
            });

            localStorage.removeItem(draftKeyFor(ed.draftKey));
            state.imageQueues.delete(ed.draftKey);
            state.indexFiles = nextIndex;

            const entry = { id, filename, path, title, cate, time, content: content.trim() };
            if (ed.isExisting) {
                const idx = state.posts.findIndex((p) => p.id === id);
                if (idx >= 0) state.posts[idx] = entry;
                else state.posts.unshift(entry);
            } else {
                state.posts.unshift(entry);
            }
            state.posts.sort((a, b) => b.time.localeCompare(a.time));

            state.ed = { draftKey: id, id, filename, path, isExisting: true, dirty: false };
            state.ed.cleanSnapshot = snapshotNow();
            $("#edModeLabel").textContent = "编辑已发布文章";
            $("#deletePostBtn").classList.remove("hidden");
            $("#fileHint").textContent = path + "（文件名保持不变）";
            $("#draftStatus").textContent = `已发布 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
            updatePendingBadge();
            renderCateMenu();
            renderPostList();

            const viewUrl = `post.html?id=${encodeURIComponent(id)}`;
            showPublishBanner(`
                <span>已提交到 GitHub（commit <code>${esc(sha.slice(0, 7))}</code>，单次提交）。Pages 部署约 20–60 秒后生效；已打开的主页标签切回时会自动拉新。</span>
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
        state.publishing = true;
        setBusy(true, "正在删除…");
        try {
            const sha = await commitChanges({
                textFiles: { "posts/index.json": JSON.stringify(nextIndex, null, 2) },
                deletePaths: [ed.path],
                message: `🗑 删除日志：${ed.filename}`,
            });
            localStorage.removeItem(draftKeyFor(ed.id));
            state.imageQueues.delete(ed.draftKey);
            state.indexFiles = nextIndex;
            state.posts = state.posts.filter((p) => p.id !== ed.id);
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

    function insertAtCursor(textarea, text) {
        const start = textarea.selectionStart ?? textarea.value.length;
        const end = textarea.selectionEnd ?? start;
        textarea.setRangeText(text, start, end, "end");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.focus();
    }

    async function addImages(files) {
        if (!state.ed) return;
        const imgs = [...files].filter((f) => f.type.startsWith("image/"));
        if (!imgs.length) return;
        toast(`正在处理 ${imgs.length} 张图片…`);
        const key = state.ed.draftKey;
        const list = state.imageQueues.get(key) || [];
        for (let i = 0; i < imgs.length; i++) {
            try {
                const payload = await processImage(imgs[i]);
                const path = `assets/img/posts/st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}-${i}.${payload.ext}`;
                const alt = (imgs[i].name || "图片").replace(/\.\w+$/, "").replace(/[\[\]]/g, "");
                list.push({ path, ...payload });
                insertAtCursor($("#fContent"), `![${alt}](${path})\n`);
            } catch (err) {
                toast(err.message || "图片处理失败");
            }
        }
        state.imageQueues.set(key, list);
        updatePendingBadge();
        if (previewOn) renderPreview();
    }

    /* ---------- Markdown 预览与小工具 ---------- */
    let previewOn = false;
    let previewTimer = null;

    function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(renderPreview, 220);
    }

    function renderPreview() {
        if (!previewOn || typeof marked === "undefined") return;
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
    }

    function togglePreview() {
        previewOn = !previewOn;
        $("#previewToggle").textContent = previewOn ? "关闭预览" : "分栏预览";
        $("#previewPane").classList.toggle("hidden", !previewOn);
        $("#editorSplit").classList.toggle("preview-on", previewOn);
        if (previewOn) renderPreview();
    }

    function wrapSelection(before, after, placeholder) {
        const ta = $("#fContent");
        const s = ta.selectionStart ?? ta.value.length;
        const e = ta.selectionEnd ?? s;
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
