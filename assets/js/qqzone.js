/* ============================================================
   QQ空间仿真风格 · 交互脚本
   ============================================================ */

function applySkin(skin) {
    document.documentElement.dataset.theme = skin;
    localStorage.setItem("qqzone-skin", skin);
    document.querySelectorAll("[data-skin]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.skin === skin);
    });
}

(function initTheme() {
    const saved = localStorage.getItem("qqzone-skin") || "starry";
    applySkin(saved);

    const btn = document.getElementById("dressBtn");
    const panel = document.getElementById("skinPanel");
    if (!btn || !panel) return;

    const togglePanel = (open) => {
        const willOpen = typeof open === "boolean" ? open : panel.classList.contains("hidden");
        panel.classList.toggle("hidden", !willOpen);
        btn.setAttribute("aria-expanded", String(willOpen));
    };

    btn.addEventListener("click", (e) => {
        if (e.target.closest(".skin-option")) return;
        togglePanel();
    });

    btn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            togglePanel();
        } else if (e.key === "Escape") {
            togglePanel(false);
        }
    });

    panel.querySelectorAll(".skin-option").forEach((opt) => {
        opt.addEventListener("click", () => {
            applySkin(opt.dataset.skin);
            togglePanel(false);
        });
    });

    document.addEventListener("click", (e) => {
        if (!e.target.closest(".dress")) togglePanel(false);
    });
})();

/* ---------- 顶栏导航高亮 ---------- */
(function initNav() {
    const items = document.querySelectorAll(".topnav a.topnav-item");
    items.forEach((item) => {
        item.addEventListener("click", () => {
            items.forEach((i) => i.classList.remove("active"));
            item.classList.add("active");
        });
    });
})();

/* ---------- 手机汉堡菜单 ---------- */
(function initMobileNav() {
    const inner = document.querySelector(".topbar-inner");
    if (!inner || inner.querySelector(".nav-toggle")) return;

    const btn = document.createElement("button");
    btn.className = "nav-toggle";
    btn.type = "button";
    btn.textContent = "☰";
    btn.setAttribute("aria-label", "菜单");
    btn.setAttribute("aria-expanded", "false");
    inner.insertBefore(btn, inner.firstChild);

    const menu = document.createElement("div");
    menu.className = "mobile-menu hidden";
    menu.innerHTML = `
        <a href="index.html">我的主页</a>
        <a href="blog.html">日志</a>
        <a href="album.html">相册</a>
        <a href="music.html">音乐盒</a>
        <div class="mm-skins">
            <span>皮肤</span>
            <button type="button" data-skin="starry">星空蓝</button>
            <button type="button" data-skin="pink">樱花粉</button>
            <button type="button" data-skin="cool">炫酷黑</button>
            <button type="button" data-skin="green">清新绿</button>
        </div>`;
    document.body.appendChild(menu);

    const closeMenu = () => {
        menu.classList.add("hidden");
        btn.setAttribute("aria-expanded", "false");
    };

    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = menu.classList.toggle("hidden") === false;
        btn.setAttribute("aria-expanded", String(open));
    });
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".mobile-menu") && !e.target.closest(".nav-toggle")) closeMenu();
    });
    menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", closeMenu));
    menu.querySelectorAll("[data-skin]").forEach((opt) => {
        opt.addEventListener("click", () => applySkin(opt.dataset.skin));
    });

    applySkin(document.documentElement.dataset.theme || "starry");
})();

/* ---------- 返回顶部 ---------- */
(function initBackTop() {
    const btn = document.getElementById("backTop");
    if (!btn) return;
    window.addEventListener("scroll", () => {
        btn.classList.toggle("hidden", window.scrollY < 400);
    }, { passive: true });
    btn.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
})();

/* ---------- 轻量鼠标星光（触屏或减少动态效果时跳过） ---------- */
(function initTrail() {
    if (matchMedia("(hover: none)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const CHARS = ["✦", "✧", "·"];
    let last = 0;

    document.addEventListener("mousemove", (e) => {
        const now = Date.now();
        if (now - last < 130) return;
        last = now;

        const el = document.createElement("span");
        el.className = "trail";
        el.textContent = CHARS[Math.floor(Math.random() * CHARS.length)];
        el.style.left = e.clientX + (Math.random() * 10 - 5) + "px";
        el.style.top = e.clientY + (Math.random() * 10 - 5) + "px";
        document.body.appendChild(el);
        el.addEventListener("animationend", () => el.remove());
    });
})();
