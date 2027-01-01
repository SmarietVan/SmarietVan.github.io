/* ============================================================
   静态 SEO 页面模板（浏览器 studio.js 与 Node scripts 共用）
   ============================================================ */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.PageTemplates = factory();
})(typeof self !== "undefined" ? self : this, function () {
    const SITE_ORIGIN = "https://smarietvan.github.io";
    const SITE_NAME = "Terminus";
    const OWNER_NICK = "老贝";
    const OWNER_URL = "https://github.com/SmarietVan";
    const DEFAULT_OG_IMAGE = SITE_ORIGIN + "/assets/img/bg/banner-mu85jc6o.png";

    function esc(s) {
        return String(s ?? "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        }[c]));
    }

    function xmlEsc(s) {
        return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
    }

    function stripMd(s) {
        return String(s || "")
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, " ")
            .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
            .replace(/<[^>]+>/g, " ")
            .replace(/^#{1,6}\s+/gm, "")
            .replace(/(\*\*|__)(.*?)\1/g, "$2")
            .replace(/(\*|_)(.*?)\1/g, "$2")
            .replace(/~~(.*?)~~/g, "$1")
            .replace(/`{1,3}([^`]+)`{1,3}/g, "$1")
            .replace(/^>\s?/gm, "")
            .replace(/^[-*+]\s+/gm, "")
            .replace(/^\d+\.\s+/gm, "")
            .replace(/\|/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    function summaryOf(content, max = 120) {
        const plain = stripMd(content);
        if (!plain) return "";
        return plain.length > max ? plain.slice(0, max) + "…" : plain;
    }

    function toRootRel(url) {
        const u = String(url || "").trim();
        if (!u || /^(https?:|data:|blob:|mailto:|tel:|#|\/)/i.test(u)) return u;
        return "/" + u.replace(/^\.\//, "").replace(/^\/+/, "");
    }

    function absUrl(url, fallback = DEFAULT_OG_IMAGE) {
        const u = toRootRel(url);
        if (!u || u.startsWith("data:") || u.startsWith("blob:")) return fallback;
        try { return new URL(u, SITE_ORIGIN).href; } catch { return fallback; }
    }

    function staticBodyHtml(renderedHtml) {
        let html = String(renderedHtml || "");
        html = html.replace(/<img\b([^>]*?)\bsrc="([^"]+)"([^>]*?)>/gi, (m, a, src, b) => {
            const norm = toRootRel(src);
            const rest = (a + b).includes("loading=") ? (a + b) : a + ' loading="lazy"' + b;
            return `<img${rest} src="${esc(norm)}">`;
        });
        html = html.replace(/<a\b([^>]*?)\bhref="([^"]+)"([^>]*?)>/gi, (m, a, href, b) => {
            const norm = toRootRel(href);
            let attrs = (a + b);
            if (/^https?:/i.test(href) && !/target=/i.test(attrs)) attrs += ' target="_blank" rel="noopener"';
            return `<a${attrs} href="${esc(norm)}">`;
        });
        return html;
    }

    function toIsoTime(timeStr) {
        const m = /(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(timeStr || ""));
        if (!m) return new Date().toISOString();
        return `${m[1]}-${m[2]}-${m[3]}T${m[4] || "00"}:${m[5] || "00"}:00+08:00`;
    }

    function dateOnly(iso) {
        const m = /(\d{4}-\d{2}-\d{2})/.exec(String(iso || ""));
        return m ? m[1] : new Date().toISOString().slice(0, 10);
    }

    function postUrl(id) {
        return SITE_ORIGIN + "/p/" + encodeURIComponent(id) + ".html";
    }

    function postPath(id) {
        return "p/" + id + ".html";
    }

    function commentUrl(postId, postTitle) {
        const t = encodeURIComponent(`[${postId}] ${String(postTitle || "").slice(0, 20)}`);
        const b = encodeURIComponent("在这里写下你的评论……\n\n（提交后需站长审核通过才会展示）");
        return `https://github.com/SmarietVan/guestbook-comments/issues/new?title=${t}&body=${b}`;
    }

    function staticTopbar() {
        return `<header class="topbar">
    <div class="topbar-inner">
        <a class="logo" href="/index.html"><span class="logo-star">★</span> Terminus</a>
        <nav class="topnav">
            <a href="/index.html" class="topnav-item">我的主页</a>
            <a href="/blog.html" class="topnav-item active">日志</a>
            <a href="/album.html" class="topnav-item">相册</a>
            <a href="/music.html" class="topnav-item">音乐盒</a>
            <div class="topnav-item dress" id="dressBtn" role="button" tabindex="0" aria-haspopup="true" aria-expanded="false">装扮 ▾
                <div class="skin-panel hidden" id="skinPanel">
                    <button type="button" data-skin="starry" class="skin-option">星空蓝</button>
                    <button type="button" data-skin="pink" class="skin-option">樱花粉</button>
                    <button type="button" data-skin="cool" class="skin-option">炫酷黑</button>
                    <button type="button" data-skin="green" class="skin-option">清新绿</button>
                </div>
            </div>
        </nav>
        <div class="topbar-right">
            <div class="music" id="musicPlayer" title="背景音乐">
                <button type="button" class="music-play" id="playBtn">▶</button>
                <span class="eq" id="eq"><i></i><i></i><i></i><i></i></span>
                <span class="music-name" id="musicName">背景音乐</span>
                <audio id="bgm" loop></audio>
            </div>
            <a class="topbar-avatar-link" href="${OWNER_URL}" target="_blank" rel="noopener" title="GitHub"><img class="topbar-avatar" src="https://github.com/SmarietVan.png" alt="avatar"></a>
            <span class="topbar-nick">${OWNER_NICK}</span>
        </div>
    </div>
</header>`;
    }

    // 完整文章页构建（bodyHtml 传入由 marked 渲染后的 HTML）
    function renderArticlePage({ id, title, cate, time, content, bodyHtml }) {
        const canonical = postUrl(id);
        const iso = toIsoTime(time);
        const desc = (summaryOf(content || "", 130) || String(title || "")).trim();
        const body = staticBodyHtml(bodyHtml);
        const firstImgMatch = /<img[^>]*\bsrc="([^"]+)"/i.exec(body);
        const ogImg = firstImgMatch ? absUrl(firstImgMatch[1]) : DEFAULT_OG_IMAGE;
        const ld = JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": String(title || ""),
            "description": desc,
            "datePublished": iso,
            "dateModified": iso,
            "author": { "@type": "Person", "name": OWNER_NICK, "url": OWNER_URL },
            "publisher": { "@type": "Person", "name": OWNER_NICK, "url": OWNER_URL },
            "mainEntityOfPage": { "@type": "WebPage", "@id": canonical },
            "image": [ogImg],
            "articleSection": cate || "",
            "inLanguage": "zh-CN",
        }).replace(/</g, "\\u003c");

        return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="starry">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="color-scheme" content="dark">
    <script>try{var s=localStorage.getItem("qqzone-skin");if(s)document.documentElement.dataset.theme=s;}catch(e){}</script>
    <title>${esc(title)} - ${SITE_NAME}</title>
    <meta name="description" content="${esc(desc)}">
    <meta name="robots" content="index,follow">
    <link rel="canonical" href="${esc(canonical)}">
    <meta property="og:type" content="article">
    <meta property="og:site_name" content="${SITE_NAME}">
    <meta property="og:title" content="${esc(title)}">
    <meta property="og:description" content="${esc(desc)}">
    <meta property="og:url" content="${esc(canonical)}">
    <meta property="og:image" content="${esc(ogImg)}">
    <meta property="article:published_time" content="${esc(iso)}">
    <meta property="article:section" content="${esc(cate || "")}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${esc(title)}">
    <meta name="twitter:description" content="${esc(desc)}">
    <meta name="twitter:image" content="${esc(ogImg)}">
    <script type="application/ld+json">${ld}</script>
    <link rel="stylesheet" href="/assets/css/qqzone.css?v=40">
    <link rel="stylesheet" href="/assets/css/md-preview.css?v=1">
</head>
<body data-page="post">
${staticTopbar()}

<div class="container subpage">
    <article class="card post-detail" id="postDetail" data-post-id="${esc(id)}" data-static="1">
        <h1 class="pd-title">${esc(title)}</h1>
        <div class="pd-meta">
            <span><time datetime="${esc(iso)}">${esc(time)}</time></span>
            <span>分类：${esc(cate || "个人日记")}</span>
            <span>阅读 <span id="busuanzi_value_page_pv">--</span></span>
        </div>
        <div class="pd-content md-body" id="pdContent">${body}</div>
        <div class="pd-tools">
            <a href="/blog.html">« 返回日志列表</a>
            <a href="/index.html" style="margin-left:16px">返回主页</a>
        </div>
        <div class="pd-comments" id="comments">
            <div class="pd-comments-title">评论</div>
            <div id="commentList"><div class="comment-hint" style="padding:6px 0">评论在浏览器中自动加载，也可以直接点击下方按钮前往 GitHub 查看与评论。</div></div>
            <div class="comment-form">
                <a class="btn-blue" style="text-decoration:none;align-self:flex-start" target="_blank" rel="noopener"
                   href="${esc(commentUrl(id, title))}">💬 用 GitHub 账号评论</a>
                <p class="comment-hint">评论会以你的 GitHub 用户名提交，站长审核通过后展示在这里</p>
            </div>
        </div>
    </article>
</div>

<footer class="footer">© 2025–2026 Terminus · Powered by GitHub Pages</footer>
<button type="button" class="back-top hidden" id="backTop">︿</button>

<script src="/assets/js/store.js?v=35"></script>
<script src="/assets/js/qqzone.js?v=35"></script>
<script src="/assets/js/md-preview.js?v=1"></script>
<script src="/assets/js/app.js?v=39"></script>
</body>
</html>
`;
    }

    function buildSitemap(posts) {
        const sorted = [...(posts || [])].sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
        const latest = sorted[0] ? dateOnly(toIsoTime(sorted[0].time)) : dateOnly(new Date().toISOString());
        const urls = [
            `<url><loc>${xmlEsc(SITE_ORIGIN)}/</loc><lastmod>${latest}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`,
            `<url><loc>${xmlEsc(SITE_ORIGIN)}/blog.html</loc><lastmod>${latest}</lastmod><changefreq>daily</changefreq><priority>0.7</priority></url>`,
            ...sorted.map((p) => `<url><loc>${xmlEsc(postUrl(p.id))}</loc><lastmod>${dateOnly(toIsoTime(p.time))}</lastmod><changefreq>monthly</changefreq><priority>0.8</priority></url>`),
        ];
        return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  ${urls.join("\n  ")}\n</urlset>\n`;
    }

    function robotsTxt() {
        return [
            "User-agent: *",
            "Allow: /",
            "Disallow: /studio.html",
            "Disallow: /editor.html",
            "Disallow: /admin.html",
            "Disallow: /settings.html",
            "Disallow: /worker/",
            "",
            "Sitemap: " + SITE_ORIGIN + "/sitemap.xml",
            "",
        ].join("\n");
    }

    function buildStaticCards(posts) {
        const sorted = [...(posts || [])].sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
        if (!sorted.length) return `<div class="feed-empty">暂时还没有公开日志</div>`;
        return sorted.map((p) => {
            const plain = stripMd(p.content || "");
            const excerpt = plain.length > 180 ? plain.slice(0, 180) : plain;
            const readMin = Math.max(1, Math.ceil(plain.length / 420));
            const href = "p/" + encodeURIComponent(p.id) + ".html";
            return `<article class="card post-card" data-id="${esc(p.id)}">
            <div class="post-card-meta"><span class="post-cate">${esc(p.cate || "个人日记")}</span><time>${esc(p.time || "")}</time><span>约 ${readMin} 分钟</span></div>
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
        }).join("\n");
    }

    function buildStaticBlogItems(posts) {
        const sorted = [...(posts || [])].sort((a, b) => String(b.time || "").localeCompare(String(a.time || "")));
        if (!sorted.length) return `<li class="empty-state">这里暂时还没有公开日志</li>`;
        return sorted.map((p) => {
            const plain = stripMd(p.content || "");
            const excerpt = plain.length > 120 ? plain.slice(0, 120) : plain;
            const href = "p/" + encodeURIComponent(p.id) + ".html";
            return `<li class="blog-entry">
                    <a class="blog-entry-title" href="${href}">${esc(p.title)}</a>
                    <p class="blog-entry-summary">${esc(excerpt)}</p>
                    <div class="blog-entry-meta"><span>${esc(p.time || "")}</span><span>分类：${esc(p.cate || "个人日记")}</span></div>
                </li>`;
        }).join("\n");
    }

    function injectStaticLists(indexHtml, blogHtml, posts) {
        let nextIndex = String(indexHtml || "");
        let nextBlog = String(blogHtml || "");
        const cards = buildStaticCards(posts);
        const items = buildStaticBlogItems(posts);

        if (/<main\b[^>]*\bid="feed"[^>]*>[\s\S]*?<\/main>/.test(nextIndex)) {
            nextIndex = nextIndex.replace(/(<main\b[^>]*\bid="feed"[^>]*>)[\s\S]*?(<\/main>)/, (m, a, b) => a + "\n" + cards + "\n" + b);
            nextIndex = nextIndex.replace(/(<b\s+id="statPosts">)[^<]*(<\/b>)/, (m, a, b) => a + String((posts || []).length) + b);
        }
        if (/<ul\b[^>]*\bid="blogList"[^>]*>[\s\S]*?<\/ul>/.test(nextBlog)) {
            nextBlog = nextBlog.replace(/(<ul\b[^>]*\bid="blogList"[^>]*>)[\s\S]*?(<\/ul>)/, (m, a, b) => a + "\n" + items + "\n" + b);
        }
        return { indexHtml: nextIndex, blogHtml: nextBlog };
    }

    return {
        SITE_ORIGIN, SITE_NAME, OWNER_NICK,
        esc, stripMd, summaryOf, toRootRel, toIsoTime, postUrl, postPath, commentUrl,
        renderArticlePage, buildSitemap, robotsTxt, buildStaticCards, buildStaticBlogItems, injectStaticLists,
    };
});
