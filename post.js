// 文章详情页：按 ?id= 读取已发布文章并渲染 Markdown（数据来自 Gitee 仓库）
const postEl = document.getElementById("post");

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function escapeHtml(s) {
  return (s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// ---------- 图片灯箱：点击封面或正文图片放大查看，点击遮罩或按 Esc 关闭 ----------
function setupLightbox() {
  let box = document.querySelector(".lightbox");
  if (!box) {
    box = document.createElement("div");
    box.className = "lightbox";
    box.innerHTML = '<img alt="" referrerpolicy="no-referrer" />';
    document.body.appendChild(box);
    box.addEventListener("click", () => box.classList.remove("open"));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") box.classList.remove("open");
    });
  }
  const bigImg = box.querySelector("img");
  postEl.addEventListener("click", (e) => {
    if (e.target.closest("a")) return; // 不拦截链接
    const img = e.target.closest("img.post-cover, .post-body img");
    if (!img || !img.src) return;
    bigImg.src = img.src;
    box.classList.add("open");
  });
}

// ---------- 评论区 iframe 高度自适应 ----------
window.addEventListener("message", (e) => {
  if (!e.data || e.data.type !== "yqyb-comments-height") return;
  const frame = document.querySelector(".comments-frame");
  if (frame && Number(e.data.height) > 100) frame.style.height = Number(e.data.height) + "px";
});

async function load() {
  const site = await Cloud.initChrome().catch(() => null); // 应用站点标题/副标题/页脚等设置
  const ui = (key, fallback) => (window.Cloud && Cloud.uiText) ? Cloud.uiText(site, key, fallback) : fallback;
  const esc = (s) => escapeHtml(s);
  const id = new URLSearchParams(location.search).get("id");
  if (!id) {
    postEl.innerHTML = `<div class="empty">${esc(ui("postMissingId", "缺少文章 ID。"))}<a href="index.html">${esc(ui("backList", "返回列表"))}</a></div>`;
    return;
  }

  try {
    const p = await Cloud.getPost(id);
    if (!p || p.status !== "published") {
      postEl.innerHTML = `<div class="empty">${esc(ui("postNotFound", "文章不存在或未发布。"))}<a href="index.html">${esc(ui("backList", "返回列表"))}</a></div>`;
      return;
    }

    const tags = (p.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join(" ");
    const cover = p.cover_image ? `<img class="post-cover" src="${p.cover_image}" alt="" referrerpolicy="no-referrer" />` : "";
    // 分类显示名跟随主页栏目配置（栏目改名后自动同步）
    const catLabel = p.category
      ? (Cloud.categoryLabel ? Cloud.categoryLabel(site, p.category) : p.category)
      : "";
    const meta = [fmtDate(p.created_at), catLabel ? escapeHtml(catLabel) : ""].filter(Boolean).join(" · ");
    // 本机访问量：进入详情页 +1（30 秒内刷新不重复计数）
    const views = window.bumpViewCount ? window.bumpViewCount(p.id) : 0;
    const viewBadge = `<span class="view-count" title="本机访问次数">
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7.5 11-7.5 11 7.5 11 7.5-4 7.5-11 7.5-11-7.5-11-7.5z"/><circle cx="12" cy="12" r="3"/></svg>${views}</span>`;

    const rawContent = window.normalizeParagraphs
      ? window.normalizeParagraphs(p.content || "") : (p.content || "");
    const bodyHtml = window.protectImageHtml(
      typeof marked !== "undefined" && marked.parse
        ? marked.parse(rawContent)
        : `<p>${rawContent.replace(/</g, "&lt;")}</p>`
    );

    const backHome = esc(ui("backHome", "← 返回首页"));
    postEl.innerHTML = `
      <a class="post-back" href="index.html">${backHome}</a>
      <h1 class="post-title">${escapeHtml(p.title)}</h1>
      <div class="post-meta">${meta}${tags ? " &nbsp; " + tags : ""}<span class="meta-right">${viewBadge}</span></div>
      ${cover}
      <div class="post-body">${bodyHtml}</div>
      <section class="comments-section" id="comments-section">
        <iframe class="comments-frame" title="评论区" scrolling="no"
          src="https://essay-blog-31967.app.workbuddy.host/?post=${encodeURIComponent(p.id)}&title=${encodeURIComponent(p.title)}&url=${encodeURIComponent(location.href.split("#")[0])}&sharecode=ZWX7DJVAZU"></iframe>
      </section>
      <div class="post-end-nav">
        <a class="post-home-btn" href="index.html">${backHome}</a>
      </div>
    `;
    // 应用本篇的排版参数（字号/行距/首行缩进），无设置时保持默认
    const typo = p.typography || {};
    const bodyEl = postEl.querySelector(".post-body");
    if (bodyEl) {
      if (typo.fontSize) bodyEl.style.fontSize = String(typo.fontSize) + "px";
      if (typo.lineHeight) bodyEl.style.lineHeight = String(typo.lineHeight);
      if (Number(typo.indent) === 0) bodyEl.classList.add("no-indent");
    }
    if (window.markImageParagraphs) window.markImageParagraphs(postEl);
    setupLightbox();
    const siteTitle = (site && site.title) || "云栖野步";
    document.title = `${p.title} · ${siteTitle}`;
  } catch (err) {
    console.error(err);
    const ui = (window.Cloud && Cloud.uiText) ? Cloud.uiText((window.__site || null), "postFail", "加载失败，请稍后重试。") : "加载失败，请稍后重试。";
    postEl.innerHTML = `<div class="empty">${escapeHtml(ui)}</div>`;
  }
}

load();
