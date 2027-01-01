/* ============================================================
   Kimi 风格 Markdown 预览增强：代码块语言栏/复制按钮、轻量语法高亮、表格横向滚动
   UMD：浏览器挂 MdPreview，Node 可 require 做测试
   ============================================================ */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.MdPreview = factory();
})(typeof self !== "undefined" ? self : this, function () {
    const LANG_NAMES = {
        js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript",
        py: "Python", python: "Python", c: "C", cpp: "C++", "c++": "C++", h: "C/C++",
        cs: "C#", java: "Java", go: "Go", rs: "Rust", rust: "Rust", sh: "Shell", bash: "Shell",
        zsh: "Shell", ps1: "PowerShell", sql: "SQL", json: "JSON", html: "HTML", css: "CSS",
        md: "Markdown", yaml: "YAML", yml: "YAML", toml: "TOML", txt: "Text", text: "Text",
    };

    function escapeHtml(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function getLang(pre) {
        const code = pre.querySelector("code");
        const cls = (code && code.className) || pre.className || "";
        const m = /language-([\w+#-]+)/i.exec(cls) || /lang-([\w+#-]+)/i.exec(cls);
        return m ? m[1].toLowerCase() : "";
    }

    /* 单趟正则分词，不产生嵌套标签重叠 */
    function highlightText(src, lang) {
        const isScriptHash = /^(py|python|sh|bash|zsh|yaml|yml|ruby|rb|r|toml)$/.test(lang);
        const comBody = (isScriptHash ? "#[^\\n]*|" : "") + "\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*";
        const parts = [
            "(?<com>" + comBody + ")",
            '(?<str>"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`)',
            "(?<kw>\\b(?:const|let|var|function|return|if|else|elif|for|while|do|switch|case|default|break|continue|new|class|extends|import|from|export|as|try|catch|except|finally|throw|raise|async|await|yield|typeof|instanceof|in|of|and|or|not|is|None|True|False|null|undefined|true|false|struct|enum|trait|impl|pub|fn|mut|use|mod|package|func|go|defer|int|float|double|char|void|bool|static|public|private|protected|virtual|override|namespace|using|template|typename|sizeof|self|this)\\b)",
            "(?<num>\\b\\d+(?:\\.\\d+)?\\b)",
        ];
        const re = new RegExp(parts.join("|"), "g");
        let out = "";
        let last = 0;
        let m;
        while ((m = re.exec(src)) !== null) {
            out += escapeHtml(src.slice(last, m.index));
            const g = m.groups || {};
            const cls = g.com !== undefined ? "tok-com" : g.str !== undefined ? "tok-str" : g.kw !== undefined ? "tok-kw" : "tok-num";
            out += `<span class="${cls}">${escapeHtml(m[0])}</span>`;
            last = m.index + m[0].length;
            if (m[0].length === 0) re.lastIndex++;
        }
        out += escapeHtml(src.slice(last));
        return out;
    }

    function enhance(container, opts = {}) {
        if (!container || !opts || typeof opts !== "object") opts = { editable: !!(opts === true) };
        if (!container) return;
        const editable = !!opts.editable || !!container.closest("[contenteditable='true']");

        /* 表格横向滚动外框 */
        if (!editable) {
            container.querySelectorAll("table").forEach((t) => {
                if (t.parentElement && t.parentElement.classList.contains("md-table-scroll")) return;
                const wrap = document.createElement("div");
                wrap.className = "md-table-scroll";
                t.parentNode.insertBefore(wrap, t);
                wrap.appendChild(t);
            });
        }

        /* 代码块：语言栏 + 复制按钮 + 语法配色（编辑区内保持纯 pre 方便改代码） */
        container.querySelectorAll("pre").forEach((pre) => {
            if (editable || pre.closest("[contenteditable='true']")) return;
            if (pre.parentElement && pre.parentElement.classList.contains("md-code-card")) {
                const existingCode = pre.querySelector("code");
                if (existingCode && !existingCode.dataset.hl) {
                    existingCode.innerHTML = highlightText(existingCode.textContent, getLang(pre));
                    existingCode.dataset.hl = "1";
                }
                return;
            }
            const lang = getLang(pre);
            const card = document.createElement("div");
            card.className = "md-code-card";
            pre.parentNode.insertBefore(card, pre);
            card.appendChild(pre);

            const head = document.createElement("div");
            head.className = "md-code-head";
            const label = document.createElement("span");
            label.className = "md-code-lang";
            label.textContent = LANG_NAMES[lang] || (lang ? lang.toUpperCase() : "Code");
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "md-code-copy";
            btn.textContent = "复制";
            head.appendChild(label);
            head.appendChild(btn);
            card.insertBefore(head, pre);

            const code = pre.querySelector("code");
            if (code) {
                code.innerHTML = highlightText(code.textContent, lang);
                code.dataset.hl = "1";
            }
        });
    }

    async function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
        }
        if (typeof document === "undefined") return false;
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (_) {}
        ta.remove();
        return ok;
    }

    if (typeof document !== "undefined" && !document.__mdPreviewCopyBound) {
        document.__mdPreviewCopyBound = true;
        document.addEventListener("click", (e) => {
            const btn = e.target.closest && e.target.closest(".md-code-copy");
            if (!btn) return;
            const card = btn.closest(".md-code-card");
            const code = card && card.querySelector("pre");
            if (!code) return;
            copyText(code.textContent).then(() => {
                btn.textContent = "已复制";
                btn.classList.add("copied");
                setTimeout(() => { btn.textContent = "复制"; btn.classList.remove("copied"); }, 1600);
            });
        });
    }

    return { enhance, highlightText, getLang };
});
