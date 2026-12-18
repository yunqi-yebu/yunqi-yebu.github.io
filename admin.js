// 后台：Gitee 私人令牌登录 + 随笔管理 + 可视化图文编辑（纯 Gitee 实现）
const root = document.getElementById("app-root");

// 登录态：令牌保存在 sessionStorage（仅当前浏览器标签页会话内有效）
let TOKEN = sessionStorage.getItem("gitee_token") || "";
let USER = sessionStorage.getItem("gitee_user") || "";
let state = { posts: [], sha: null };

// ---------------- 工具函数 ----------------
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function escapeHtml(s) {
  return (s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function makeExcerpt(md) {
  const text = (md || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<video\b[\s\S]*?<\/video>/gi, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 100);
}
// 生成「作品分类」下拉选项：选项直接取自主页导航派生的分类列表（Cloud.getCategories）。
// 栏目增、删、改、调序后自动随之更新，不再从文章数据或独立配置中维护。
// current 为编辑时的原分类键；若其已不在栏目配置中（栏目被删或历史数据），补入临时项，
// 确保编辑时能正确回显、保存时不会把原分类覆盖丢失。
function buildCategoryOptions(categories, current) {
  const list = (categories || []).filter((c) => c && c.value);
  const value = (current || "").trim();
  const opts = value && !list.some((c) => c.value === value)
    ? [...list, { value, label: value }]
    : list;
  return (
    `<option value="" ${value ? "" : "selected"}>请选择作品分类</option>` +
    opts.map((c) => `<option value="${escapeHtml(c.value)}" ${value === c.value ? "selected" : ""}>${escapeHtml(c.label)}</option>`).join("")
  );
}

// 标签下拉：选项来自现有随笔标签；历史多标签文章提供「保留原标签」，避免编辑时丢失数据
function buildTagOptions(posts, currentTags) {
  const current = Array.isArray(currentTags) ? currentTags.filter(Boolean) : [];
  const values = [...new Set((posts || []).flatMap((p) => Array.isArray(p.tags) ? p.tags : []).filter(Boolean))];
  current.forEach((t) => { if (!values.includes(t)) values.push(t); });
  const keep = current.length > 1;
  return (
    '<option value="" ' + (keep ? "" : (current.length ? "" : "selected")) + '>请选择标签</option>' +
    (keep ? '<option value="__existing__" selected>保留原标签：' + escapeHtml(current.join("、")) + '</option>' : "") +
    values.map((t) => '<option value="' + escapeHtml(t) + '" ' + (!keep && current[0] === t ? "selected" : "") + '>' + escapeHtml(t) + '</option>').join("")
  );
}

// 读取最新站点配置并派生作品分类；后台改动栏目后进入编辑器即可看到更新
async function loadSiteCategories() {
  const site = await Cloud.getSite().catch(() => null);
  return Cloud.getCategories(site || window.DEFAULT_SITE);
}
function setMsg(el, text, kind) {
  el.textContent = text || "";
  el.className = "form-msg" + (kind ? " " + kind : "");
}
// 保存成功后等待服务端同步返回，给出真实状态；Pages 构建约 30 秒，提示预期生效时间
async function syncFeedback(el, okText) {
  if (!Cloud.waitSync) { setMsg(el, okText, "ok"); return; }
  const r = await Cloud.waitSync(9000);
  if (r && r.ok) {
    setMsg(el, okText + " · 已同步到前台数据源，约 30 秒后刷新可见", "ok");
  } else {
    setMsg(el, okText + " · 同步未及时确认，数据已保存，稍后刷新即可", "ok");
  }
}
function genId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// 图片压缩为 Blob（限制宽度 + JPEG 质量），减小仓库体积
function compressImage(file, maxW = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxW) { height = Math.round((height * maxW) / width); width = maxW; }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("图片压缩失败"))),
          "image/jpeg", quality
        );
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
async function uploadImage(file) {
  const blob = await compressImage(file, 1600, 0.82);
  return Cloud.uploadImage(blob, TOKEN);
}

// ---------------- 登录 ----------------
function renderAuth() {
  root.innerHTML = `
    <div class="auth-card">
      <h2>后 台 登 录</h2>
      <div class="hint">输入你的 Gitee 私人令牌即可进入写作后台</div>
      <div class="field">
        <label>Gitee 私人令牌</label>
        <input type="password" id="token-input" placeholder="粘贴你的 Gitee 私人令牌" autocomplete="off" />
      </div>
      <div class="form-msg" id="auth-msg"></div>
      <button class="btn" id="login-btn" style="width:100%">登 录</button>
      <div class="hint" style="margin-top:14px;line-height:1.7">
        令牌获取：Gitee 网页 → 右上角头像 → <b>设置</b> → <b>私人令牌</b> → <b>生成新令牌</b>，
        勾选 <b>projects</b> 权限，提交后复制那串字符。
      </div>
    </div>`

  document.getElementById("login-btn").onclick = async () => {
    const btn = document.getElementById("login-btn");
    const msg = document.getElementById("auth-msg");
    const token = document.getElementById("token-input").value.trim();
    if (!token) { setMsg(msg, "请粘贴令牌", "err"); return; }
    btn.disabled = true; setMsg(msg, "验证中…");
    try {
      const me = await Cloud.verifyToken(token);
      if (!me) throw new Error("令牌无效");
      TOKEN = token;
      USER = me.login || me.name || "我";
      sessionStorage.setItem("gitee_token", TOKEN);
      sessionStorage.setItem("gitee_user", USER);
      renderApp();
    } catch (e) {
      setMsg(msg, "登录失败：" + (e.message || "令牌无效或无 projects 权限"), "err");
      btn.disabled = false;
    }
  };
}

// ---------------- 主界面（管理列表） ----------------
async function renderApp() {
  root.innerHTML = `
    <div class="admin-top">
      <h1>随 笔 后 台</h1>
      <div class="admin-user">
        <span>${escapeHtml(USER)}</span>
        <button class="btn btn-ghost btn-sm" id="logout-btn" style="margin-left:12px">退出</button>
      </div>
    </div>
    <div style="margin-bottom:20px">
      <button class="btn" id="new-btn">＋ 写新随笔</button>
      <a class="btn btn-ghost" href="index.html" target="_blank" style="margin-left:8px">查看前台 →</a>
      <button class="btn btn-ghost" id="site-btn" style="margin-left:8px">⚙ 站点设置</button>
      <button class="btn btn-ghost" id="cmt-btn" style="margin-left:8px">💬 评论管理</button>
    </div>
    <div class="form-msg sync-note" id="sync-note"></div>
    <div class="posts-manage" id="posts-manage"><div class="empty">加载中…</div></div>`;

  // 显示上一次保存的同步状态（文章保存后立即返回列表，状态异步回填）
  try {
    const pending = sessionStorage.getItem("yqyb_sync_note");
    if (pending) {
      sessionStorage.removeItem("yqyb_sync_note");
      const note = document.getElementById("sync-note");
      if (note) { note.textContent = pending; note.className = "form-msg sync-note ok"; }
    }
  } catch (_) {}

  document.getElementById("logout-btn").onclick = () => {
    sessionStorage.removeItem("gitee_token");
    sessionStorage.removeItem("gitee_user");
    TOKEN = ""; USER = "";
    renderAuth();
  };
  document.getElementById("new-btn").onclick = () => renderEditor(null);
  document.getElementById("site-btn").onclick = () => renderSiteSettings();
  document.getElementById("cmt-btn").onclick = () =>
    window.open("https://essay-blog-31967.app.workbuddy.host/?admin=1&sharecode=ZWX7DJVAZU", "_blank");

  await loadMyPosts();
}

async function loadMyPosts() {
  const wrap = document.getElementById("posts-manage");
  try {
    const data = await Cloud.loadForWrite(TOKEN);
    state.posts = data.posts || [];
    state.sha = data.sha || null;
    const posts = state.posts;
    // 列表中的分类显示名同样跟随主页栏目配置
    const catLabels = Object.fromEntries((await loadSiteCategories().catch(() => [])).map((c) => [c.value, c.label]));

    if (!posts.length) {
      wrap.innerHTML = '<div class="empty">还没有随笔，点击上方「写新随笔」开始吧。</div>';
      return;
    }
    wrap.innerHTML = posts
      .slice()
      .sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at))
      .map((p) => {
        const badge = p.status === "published"
          ? '<span class="status-badge status-published">已发布</span>'
          : '<span class="status-badge status-draft">草稿</span>';
        const pubBtn = p.status === "published" ? "取消发布" : "发布";
        return `
          <div class="manage-item" data-id="${p.id}">
            <div>
              <div class="mi-title">${escapeHtml(p.title)}${badge}</div>
              <div class="mi-meta">${fmtDate(p.created_at)} · ${escapeHtml((p.category && (catLabels[p.category] || p.category)) || "未分类")}</div>
            </div>
            <div class="mi-actions">
              <button class="btn btn-ghost btn-sm act-edit">编辑</button>
              <button class="btn btn-ghost btn-sm act-pub">${pubBtn}</button>
              <button class="btn btn-ghost btn-sm act-del">删除</button>
            </div>
          </div>`;
      }).join("");

    wrap.querySelectorAll(".manage-item").forEach((item) => {
      const id = item.dataset.id;
      const post = posts.find((x) => String(x.id) === String(id));
      item.querySelector(".act-edit").onclick = () => renderEditor(post);
      item.querySelector(".act-pub").onclick = async () => {
        post.status = post.status === "published" ? "draft" : "published";
        post.updated_at = new Date().toISOString();
        await persist();
        const note = document.getElementById("sync-note");
        if (note) { note.textContent = "发布状态已更新，正在同步…"; note.className = "form-msg sync-note"; }
        if (Cloud.waitSync) {
          Cloud.waitSync(9000).then((r) => {
            const n = document.getElementById("sync-note");
            if (!n) return;
            n.textContent = (r && r.ok)
              ? "发布状态已同步，约 30 秒后前台刷新可见"
              : "发布状态已保存，同步未及时确认，稍后刷新即可";
            n.className = "form-msg sync-note ok";
          });
        }
        loadMyPosts();
      };
      item.querySelector(".act-del").onclick = async () => {
        if (!confirm(`确定删除《${post.title}》？此操作不可恢复。`)) return;
        state.posts = state.posts.filter((x) => String(x.id) !== String(id));
        await persist();
        loadMyPosts();
      };
    });
  } catch (err) {
    console.error(err);
    wrap.innerHTML = '<div class="empty">加载失败：' + (err.message || "未知错误") + "</div>";
  }
}

// 保存文章列表到仓库（返回最新 sha）
async function persist() {
  const r = await Cloud.savePosts(state.posts, TOKEN, state.sha);
  if (r && r.content && r.content.sha) state.sha = r.content.sha;
  return r;
}

// ---------------- 站点设置（标题/副标题/侧边栏导航/关于我） ----------------
// 数据存于仓库 data/site.json，与文章数据同一套读写方式；前台各页读取后渲染。
function navRowHtml(items) {
  if (!items.length) return '<div class="nav-empty">还没有栏目，点下方「＋ 新增栏目」添加</div>';
  return items.map((it, i) => `
    <div class="nav-row" data-i="${i}">
      <input class="nav-label" value="${escapeHtml(it.label || "")}" placeholder="栏目名称" />
      <input class="nav-href" value="${escapeHtml(it.href || "")}" placeholder="链接，如 index.html?cat=运动" />
      <button type="button" class="mini-btn" data-act="up" title="上移" ${i === 0 ? "disabled" : ""}>↑</button>
      <button type="button" class="mini-btn" data-act="down" title="下移" ${i === items.length - 1 ? "disabled" : ""}>↓</button>
      <button type="button" class="mini-btn danger" data-act="del" title="删除">✕</button>
    </div>`).join("");
}

// 绑定导航编辑器：输入即时写回数组，排序/删除后重绘
function mountNavEditor(container, list, redraw) {
  container.innerHTML = navRowHtml(list);
  container.querySelectorAll(".nav-row").forEach((row) => {
    const i = Number(row.dataset.i);
    row.querySelector(".nav-label").oninput = (e) => { list[i].label = e.target.value; };
    row.querySelector(".nav-href").oninput = (e) => { list[i].href = e.target.value; };
    row.querySelectorAll(".mini-btn").forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset.act;
        if (act === "del") {
          list.splice(i, 1);
        } else if (act === "up" && i > 0) {
          [list[i - 1], list[i]] = [list[i], list[i - 1]];
        } else if (act === "down" && i < list.length - 1) {
          [list[i + 1], list[i]] = [list[i], list[i + 1]];
        }
        redraw();
      };
    });
  });
}

// 界面文案字段：与 cloud.js DEFAULT_SITE.ui 一一对应；多行项用 textarea
const UI_FIELDS = [
  ["filterCat", "首页 · 分类栏标签"],
  ["filterTag", "首页 · 标签栏标签"],
  ["loading", "通用 · 加载中提示"],
  ["listEmpty", "首页 · 分类下无内容提示"],
  ["listEmptyAll", "首页 · 全部无内容提示"],
  ["backHome", "详情页 · 返回首页"],
  ["backList", "详情页 · 返回列表"],
  ["postMissingId", "详情页 · 缺少 ID 提示"],
  ["postNotFound", "详情页 · 文章未发布提示"],
  ["postFail", "详情页 · 加载失败提示"],
  ["stmtChartCap", "关于我 · 图表标题"],
  ["stmtLegendRight", "关于我 · 图例（权利）"],
  ["stmtLegendDuty", "关于我 · 图例（义务）"],
  ["stmtLegendRelief", "关于我 · 图例（救济）"],
  ["stmtHint", "关于我 · 卡片浮层提示"],
  ["stmtBasis", "关于我 · 法律依据", true],
  ["stmtContact", "关于我 · 联系区标题"],
  ["stmtSiteUrl", "关于我 · 网址行标签"],
  ["stmtGuestbookUrl", "关于我 · 留言行标签"],
  ["stmtGuestbookLink", "关于我 · 留言链接文字"],
  ["guestbookTitle", "留言区 · 标题"],
  ["guestbookLead", "留言区 · 引导语", true],
  ["statNames", "关于我 · 统计卡片名称（每行一个，共 6 个）", true],
];
const UI_MULTI = new Set(["stmtBasis", "guestbookLead", "statNames"]);

async function renderSiteSettings() {
  root.innerHTML = `
    <div class="admin-top">
      <h1>站 点 设 置</h1>
      <button class="btn btn-ghost btn-sm" id="back-btn">← 返回列表</button>
    </div>
    <div class="empty">加载中…</div>`;
  document.getElementById("back-btn").onclick = () => renderApp();

  let site, sha;
  try {
    const data = await Cloud.loadSiteForWrite(TOKEN);
    site = data.site;
    sha = data.sha;
  } catch (e) {
    root.querySelector(".empty").textContent = "加载失败：" + (e.message || "未知错误");
    return;
  }

  const nav = (site.nav || []).map((x) => ({ label: x.label || "", href: x.href || "" }));
  const subNav = (site.subNav || []).map((x) => ({ label: x.label || "", href: x.href || "" }));
  const statement = site.about.statement || {};

  root.innerHTML = `
    <div class="admin-top">
      <h1>站 点 设 置</h1>
      <button class="btn btn-ghost btn-sm" id="back-btn">← 返回列表</button>
    </div>

    <div class="site-settings">
      <section class="set-card">
        <h3>站 点 名 称</h3>
        <div class="field full">
          <label>标题</label>
          <input type="text" id="s-title" maxlength="30" value="${escapeHtml(site.title)}" placeholder="如：云栖野步" />
        </div>
        <div class="field full">
          <label>副标题</label>
          <input type="text" id="s-sub" maxlength="60" value="${escapeHtml(site.subtitle)}" placeholder="如：做 知 识 传 递 的 催 化 剂" />
        </div>
        <div class="field full">
          <label>页脚文字</label>
          <input type="text" id="s-footer" maxlength="80" value="${escapeHtml(site.footer)}" />
        </div>
      </section>

      <section class="set-card">
        <h3>侧 边 栏 导 航</h3>
        <div class="set-note">可重命名、修改链接、上下调整顺序；链接支持 index.html?cat=分类 形式。带 ?cat= 的栏目即为作品分类，新增／改名／调序后自动同步到前台分类与编辑器下拉框（栏目名作显示，cat 值作分类键）。</div>
        <div class="nav-editor" id="nav-editor"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="nav-add" style="margin-top:12px">＋ 新增栏目</button>
      </section>

      <section class="set-card">
        <h3>次 级 导 航</h3>
        <div class="set-note">位于主导航下方的灰色小字区域（如「后台写作」入口）。</div>
        <div class="nav-editor" id="subnav-editor"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="subnav-add" style="margin-top:12px">＋ 新增栏目</button>
      </section>

      <section class="set-card">
        <h3>关 于 我</h3>
        <div class="field full">
          <label>页面标题</label>
          <input type="text" id="a-title" maxlength="40" value="${escapeHtml(site.about.title)}" />
        </div>
        <div class="field full">
          <label>一句话说明（可选，显示在标题下方）</label>
          <input type="text" id="a-note" maxlength="100" value="${escapeHtml(site.about.note || "")}" placeholder="如：一个喜欢跑步与阅读的人" />
        </div>
        <div class="field full">
          <label>正文（支持 Markdown：空行分段、# 标题、**加粗**、![图](地址)）</label>
          <textarea id="a-content" class="set-textarea">${escapeHtml(site.about.content || "")}</textarea>
        </div>
        <div class="field full">
          <label>内容声明 · 标题</label>
          <input type="text" id="a-stmt-title" maxlength="30" value="${escapeHtml(statement.title || "内容声明")}" />
        </div>
        <div class="field full">
          <label>内容声明 · 引导语（承接上文的一句话，留空则不显示）</label>
          <textarea id="a-stmt-lead" class="set-textarea" style="min-height:60px">${escapeHtml(statement.lead || "")}</textarea>
        </div>
        <div class="field full">
          <label>内容声明 · 条款正文（空行分条；每条首行按「一、板块名｜图表关键词」书写，次行起为正文。可视化图表由各条首行自动生成，留空则整个声明区隐藏）</label>
          <textarea id="a-stmt-body" class="set-textarea" style="min-height:320px">${escapeHtml(statement.body || "")}</textarea>
        </div>
      </section>

      <section class="set-card">
        <h3>首 页 字 体 与 字 号</h3>
        <div class="set-note">仅影响首页内容区（文章列表、分类与标签），侧边栏保持原有版式；字体均为系统常见字体，无需加载外部资源。</div>
        <div class="typo-row">
          <div class="field">
            <label>字体</label>
            <select id="s-font">
              ${(window.Cloud.HOME_FONTS || []).map((f) => `<option value="${f.key}" ${site.typo.font === f.key ? "selected" : ""}>${escapeHtml(f.label)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>字号</label>
            <select id="s-fontsize">
              ${(window.Cloud.HOME_FONT_SIZES || [15]).map((v) => `<option value="${v}" ${Number(site.typo.fontSize) === v ? "selected" : ""}>${v}px${v === 15 ? "（默认）" : ""}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="typo-preview" id="typo-preview">
          <div class="tp-label">实 时 预 览</div>
          <div class="tp-title">风从脚下起，人向自由去</div>
          <div class="tp-text">把日常里那些细碎的念头随手记下来，跑步与书写，都是与生活认真交谈的方式。</div>
        </div>
      </section>

      <section class="set-card">
        <h3>界 面 文 案</h3>
        <div class="set-note">首页、详情页、关于我页与留言区的固定文字均可在此修改；留空则恢复系统默认文案。保存后前台刷新即可生效。</div>
        <div class="ui-grid">
          ${UI_FIELDS.map(([key, label, multi]) => `
            <div class="field full">
              <label>${escapeHtml(label)}</label>
              ${multi
                ? `<textarea id="ui-${key}" class="set-textarea" style="min-height:70px">${escapeHtml(site.ui && site.ui[key] || "")}</textarea>`
                : `<input type="text" id="ui-${key}" value="${escapeHtml(site.ui && site.ui[key] || "")}" />`}
            </div>`).join("")}
        </div>
      </section>

      <div class="set-actions">
        <button class="btn" id="save-site">保 存 设 置</button>
        <span class="set-note">保存后前台刷新即可生效</span>
      </div>
      <div class="form-msg" id="site-msg"></div>
    </div>`;

  document.getElementById("back-btn").onclick = () => renderApp();

  const drawNav = () => mountNavEditor(document.getElementById("nav-editor"), nav, drawNav);
  const drawSub = () => mountNavEditor(document.getElementById("subnav-editor"), subNav, drawSub);
  drawNav();
  drawSub();

  const addRow = (list, redraw, boxId) => {
    list.push({ label: "", href: "" });
    redraw();
    const rows = document.getElementById(boxId).querySelectorAll(".nav-row");
    const last = rows[rows.length - 1];
    if (last) last.querySelector(".nav-label").focus();
  };
  document.getElementById("nav-add").onclick = () => addRow(nav, drawNav, "nav-editor");
  document.getElementById("subnav-add").onclick = () => addRow(subNav, drawSub, "subnav-editor");

  // 字体与字号：选择时即时预览，保存前所见即所得
  const fontSel = document.getElementById("s-font");
  const sizeSel = document.getElementById("s-fontsize");
  const preview = document.getElementById("typo-preview");
  const homeFonts = window.Cloud.HOME_FONTS || [];
  const updateTypoPreview = () => {
    const f = homeFonts.find((x) => x.key === fontSel.value) || homeFonts[0];
    const size = Number(sizeSel.value) || 15;
    preview.style.fontFamily = f ? f.stack : "inherit";
    preview.style.fontSize = size + "px";
    const title = preview.querySelector(".tp-title");
    if (title) title.style.fontSize = (size * 1.333).toFixed(2) + "px";
  };
  fontSel.onchange = updateTypoPreview;
  sizeSel.onchange = updateTypoPreview;
  updateTypoPreview();

  document.getElementById("save-site").onclick = async () => {
    const msg = document.getElementById("site-msg");
    const btn = document.getElementById("save-site");
    // 直接从 DOM 收集最新输入：避免中文输入法组合、行重绘竞态导致新增栏目内容丢失
    const collect = (boxId, fallback) => {
      const box = document.getElementById(boxId);
      if (!box) return fallback;
      return [...box.querySelectorAll(".nav-row")].map((row) => ({
        label: row.querySelector(".nav-label").value,
        href: row.querySelector(".nav-href").value,
      }));
    };
    // 过滤空行：名称与链接都为空的行不保存
    const clean = (arr) => arr
      .filter((x) => (x.label || "").trim() || (x.href || "").trim())
      .map((x) => ({ label: (x.label || "").trim() || "未命名", href: (x.href || "").trim() || "index.html" }));
    const navFinal = collect("nav-editor", nav);
    const subFinal = collect("subnav-editor", subNav);
    const payload = {
      ...site,
      updated_at: new Date().toISOString(),
      title: document.getElementById("s-title").value.trim() || "云栖野步",
      subtitle: document.getElementById("s-sub").value,
      footer: document.getElementById("s-footer").value,
      nav: clean(navFinal),
      subNav: clean(subFinal),
      typo: {
        font: document.getElementById("s-font").value,
        fontSize: Number(document.getElementById("s-fontsize").value) || 15,
      },
      about: {
        title: document.getElementById("a-title").value.trim() || "关于我",
        note: document.getElementById("a-note").value,
        content: document.getElementById("a-content").value,
        statement: {
          title: document.getElementById("a-stmt-title").value.trim() || "内容声明",
          lead: document.getElementById("a-stmt-lead").value.trim(),
          body: document.getElementById("a-stmt-body").value.trim(),
        },
      },
      ui: (() => {
        const out = {};
        UI_FIELDS.forEach(([key]) => {
          const el = document.getElementById("ui-" + key);
          if (el) out[key] = el.value.trim();
        });
        return out;
      })(),
    };
    btn.disabled = true;
    setMsg(msg, "保存中…");
    try {
      const r = await Cloud.saveSite(payload, TOKEN, sha);
      if (r && r.content && r.content.sha) sha = r.content.sha;
      try { localStorage.setItem("yqyb_site_cache", JSON.stringify(payload)); } catch (_) {}
      setMsg(msg, "已保存，正在同步…");
      await syncFeedback(msg, "站点设置已保存");
    } catch (e) {
      setMsg(msg, "保存失败：" + (e.message || "未知错误"), "err");
    } finally {
      btn.disabled = false;
    }
  };
}

// ---------------- 编辑器 ----------------
async function renderEditor(post) {
  const isEdit = !!post;
  const form = {
    title: post?.title || "",
    category: post?.category || "",
    cover_image: post?.cover_image || "",
    content: post?.content || "",
    status: post?.status || "draft",
    typography: post?.typography || { fontSize: 17, lineHeight: 1.95, indent: 2 },
  };

  // 作品分类直接取自主页导航配置，编辑时按原分类键选中
  const categoryOptions = buildCategoryOptions(await loadSiteCategories().catch(() => []), form.category);
  const tagOptions = buildTagOptions(state.posts, post?.tags || []);

  root.innerHTML = `
    <div class="admin-top">
      <h1>${isEdit ? "编 辑 随 笔" : "写 新 随 笔"}</h1>
      <button class="btn btn-ghost btn-sm" id="back-btn">← 返回列表</button>
    </div>

    <div class="editor-meta">
      <div class="field full">
        <label>标题</label>
        <input type="text" id="f-title" value="${escapeHtml(form.title)}" placeholder="给这篇随笔起个名字" />
      </div>
      <div class="field">
        <label>作品分类</label>
        <select id="f-category">${categoryOptions}</select>
      </div>
      <div class="field">
        <label>标签</label>
        <select id="f-tags">${tagOptions}</select>
      </div>
      <div class="field">
        <label>正文字号</label>
        <select id="f-fontsize">
          ${[16, 17, 18, 19, 20].map((v) => `<option value="${v}" ${form.typography.fontSize === v ? "selected" : ""}>${v === 17 ? v + "px（默认）" : v + "px"}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>正文行距</label>
        <select id="f-lineheight">
          ${[1.7, 1.85, 1.95, 2.1].map((v) => `<option value="${v}" ${Number(form.typography.lineHeight) === v ? "selected" : ""}>${v === 1.95 ? v + "（默认）" : String(v)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>首行缩进</label>
        <select id="f-indent">
          <option value="2" ${Number(form.typography.indent) !== 0 ? "selected" : ""}>缩进 2 字符（默认）</option>
          <option value="0" ${Number(form.typography.indent) === 0 ? "selected" : ""}>不缩进</option>
        </select>
      </div>
    </div>

    <div class="field">
      <label>封面图（可选）</label>
      <input type="file" id="f-cover" accept="image/*" />
      <div class="cover-preview" id="cover-preview"></div>
    </div>

    <div class="editor-toolbar">
      <span class="tb-note">在下方正文区添加文字块 / 图片块 / 视频块，虚线框内可直接编辑，拖 ⠿ 调整顺序</span>
      <div class="spacer"></div>
      <select id="f-status" class="btn btn-ghost btn-sm" style="padding:6px 10px">
        <option value="draft" ${form.status === "draft" ? "selected" : ""}>存为草稿</option>
        <option value="published" ${form.status === "published" ? "selected" : ""}>直接发布</option>
      </select>
      <button class="btn" id="save-btn">保 存</button>
    </div>

    <div class="editor-grid">
      <div class="editor-pane">
        <h3>正 文（块编辑：文字、图片与视频自由穿插）</h3>
        <div class="blocks-editor" id="blocks-editor"></div>
      </div>
      <div class="preview-pane">
        <h3>实 时 预 览</h3>
        <div id="preview"></div>
      </div>
    </div>
    <div class="form-msg" id="editor-msg" style="margin-top:16px"></div>`;

  document.getElementById("back-btn").onclick = () => renderApp();

  const titleEl = document.getElementById("f-title");
  const catEl = document.getElementById("f-category");
  const tagsEl = document.getElementById("f-tags");
  const previewEl = document.getElementById("preview");
  const statusEl = document.getElementById("f-status");
  const coverInput = document.getElementById("f-cover");
  const coverPreview = document.getElementById("cover-preview");
  const msg = document.getElementById("editor-msg");
  const fsEl = document.getElementById("f-fontsize");
  const lhEl = document.getElementById("f-lineheight");
  const indEl = document.getElementById("f-indent");

  // 分类下拉选项已在模板中由 buildCategoryOptions() 一次性生成，无需后置填充

  // 封面预览
  function refreshCover() {
    coverPreview.innerHTML = form.cover_image ? `<img src="${form.cover_image}" alt="封面预览" referrerpolicy="no-referrer" />` : "";
  }
  refreshCover();
  coverInput.onchange = async () => {
    const file = coverInput.files[0];
    if (!file) return;
    try {
      setMsg(msg, "封面上传中…");
      form.cover_image = await uploadImage(file);
      refreshCover();
      setMsg(msg, "");
    } catch (e) { setMsg(msg, "封面上传失败：" + (e.message || "请重试"), "err"); }
  };

  // 实时预览（由块编辑器的 onChange 驱动）
  let previewTimer = null;
  function applyTypoToPreview() {
    // 让预览区按当前排版设置显示，所见即所得
    previewEl.style.fontSize = fsEl.value + "px";
    previewEl.style.lineHeight = String(lhEl.value);
    previewEl.classList.toggle("no-indent", Number(indEl.value) === 0);
  }
  function refreshPreview() {
    const md = blockEditor.getMarkdown();
    const raw = window.normalizeParagraphs ? window.normalizeParagraphs(md) : md;
    const html = (typeof marked !== "undefined" && marked.parse)
      ? marked.parse(raw)
      : raw.replace(/</g, "&lt;").replace(/\n/g, "<br>");
    previewEl.innerHTML = window.protectImageHtml(html);
    if (window.markImageParagraphs) window.markImageParagraphs(previewEl);
    applyTypoToPreview();
  }
  [fsEl, lhEl, indEl].forEach((el) => { el.onchange = applyTypoToPreview; });

  // 挂载块编辑器（文字块/图片块/视频块，拖拽排序；保存时序列化回 Markdown）
  const blockEditor = BlockEditor.mount(document.getElementById("blocks-editor"), {
    markdown: form.content,
    upload: (blob) => Cloud.uploadImage(blob, TOKEN),
    uploadVideo: (file) => Cloud.uploadVideo(file, TOKEN),
    token: TOKEN,
    onChange: () => {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(refreshPreview, 300);
    },
  });
  refreshPreview();

  // 保存
  document.getElementById("save-btn").onclick = async () => {
    const btn = document.getElementById("save-btn");
    const title = titleEl.value.trim();
    const content = blockEditor.getMarkdown();
    if (!title) { setMsg(msg, "请填写标题", "err"); return; }
    if (!content.trim()) { setMsg(msg, "正文不能为空", "err"); return; }

    const now = new Date().toISOString();
    const payload = {
      title,
      excerpt: makeExcerpt(content),
      content,
      cover_image: form.cover_image || null,
      category: catEl.value.trim() || "未分类",
      tags: tagsEl.value === "__existing__" ? (post?.tags || []).filter(Boolean) : (tagsEl.value ? [tagsEl.value] : []),
      status: statusEl.value,
      typography: {
        fontSize: Number(fsEl.value) || 17,
        lineHeight: Number(lhEl.value) || 1.95,
        indent: Number(indEl.value) === 0 ? 0 : 2,
      },
      updated_at: now,
    };

    btn.disabled = true; setMsg(msg, "保存中…");
    try {
      if (isEdit) {
        const idx = state.posts.findIndex((x) => String(x.id) === String(post.id));
        state.posts[idx] = { ...state.posts[idx], ...payload };
      } else {
        state.posts.push({ id: genId(), created_at: now, ...payload });
      }
      await persist();
      renderApp();
      // 同步状态异步回填到列表顶部提示条，不阻塞返回列表
      const note = document.getElementById("sync-note");
      if (note) { note.textContent = "随笔已保存，正在同步…"; note.className = "form-msg sync-note"; }
      if (Cloud.waitSync) {
        Cloud.waitSync(9000).then((r) => {
          const n = document.getElementById("sync-note");
          if (!n) return;
          const pre = "随笔已保存";
          if (r && r.ok) {
            n.textContent = pre + " · 已同步到前台数据源，约 30 秒后刷新可见";
            n.className = "form-msg sync-note ok";
          } else {
            n.textContent = pre + " · 同步未及时确认，数据已保存，稍后刷新即可";
            n.className = "form-msg sync-note ok";
          }
        });
      }
    } catch (e) {
      setMsg(msg, "保存失败：" + (e.message || "未知错误"), "err");
      btn.disabled = false;
    }
  };
}

// ---------------- 启动 ----------------
async function boot() {
  if (TOKEN) {
    try {
      const me = await Cloud.verifyToken(TOKEN);
      if (me) { USER = me.login || USER; renderApp(); return; }
    } catch (_) {}
    sessionStorage.removeItem("gitee_token");
    TOKEN = "";
  }
  renderAuth();
}
boot();
