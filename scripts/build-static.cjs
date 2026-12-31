#!/usr/bin/env node
/* 本地手动重建所有静态 SEO 页面、Sitemap、robots.txt 和首页/日志页静态列表
   用法：node scripts/build-static.cjs（正常后台发布/删除时会自动完成同样更新，无需手跑） */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const T = require(path.join(root, 'assets/js/page-templates.js'));
const markedMod = require(path.join(root, 'assets/js/marked.min.js'));
const parseMd = markedMod.parse || (markedMod.marked && markedMod.marked.parse);

function parsePost(filename, text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const fm = {};
    if (m) {
        m[1].split(/\r?\n/).forEach((line) => {
            const i = line.indexOf(':');
            if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
        });
    }
    const id = filename.replace(/\.md$/, '');
    return {
        id, filename,
        title: fm.title || id,
        cate: fm.cate || '个人日记',
        time: fm.time || '',
        content: (m ? m[2] : text).trim(),
    };
}

function renderBody(md) {
    return parseMd(md || '', { breaks: true, gfm: true })
        .replace(/<li>([^<：，。；\n]{2,24})：/g, '<li><strong class="md-lead">$1：</strong>');
}

const indexFiles = JSON.parse(fs.readFileSync(path.join(root, 'posts/index.json'), 'utf8'))
    .filter((f) => typeof f === 'string' && f.endsWith('.md'));

const posts = indexFiles.map((f) => {
    const p = path.join(root, 'posts', f);
    return fs.existsSync(p) ? parsePost(f, fs.readFileSync(p, 'utf8')) : null;
}).filter(Boolean).sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));

const pDir = path.join(root, 'p');
fs.mkdirSync(pDir, { recursive: true });
const validIds = new Set(posts.map((p) => p.id));

for (const name of fs.readdirSync(pDir)) {
    if (name.endsWith('.html') && !validIds.has(name.slice(0, -5))) {
        fs.unlinkSync(path.join(pDir, name));
    }
}

for (const p of posts) {
    const html = T.renderArticlePage({
        id: p.id, title: p.title, cate: p.cate, time: p.time, content: p.content, bodyHtml: renderBody(p.content),
    });
    fs.writeFileSync(path.join(pDir, p.id + '.html'), html, 'utf8');
}

fs.writeFileSync(path.join(root, 'sitemap.xml'), T.buildSitemap(posts), 'utf8');
fs.writeFileSync(path.join(root, 'robots.txt'), T.robotsTxt(), 'utf8');

const idxPath = path.join(root, 'index.html');
const blogPath = path.join(root, 'blog.html');
const inj = T.injectStaticLists(fs.readFileSync(idxPath, 'utf8'), fs.readFileSync(blogPath, 'utf8'), posts);
fs.writeFileSync(idxPath, inj.indexHtml, 'utf8');
fs.writeFileSync(blogPath, inj.blogHtml, 'utf8');

console.log(`Generated ${posts.length} static article pages, sitemap.xml, robots.txt and static lists.`);
