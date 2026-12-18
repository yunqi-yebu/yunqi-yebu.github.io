// ===== Gitee 数据层（浏览器端直接调用 Gitee 接口）=====
// 文章以 JSON 文件形式存于仓库 data/posts.json；图片存于 data/images/，视频存于 data/videos/。
// 重要：公开读取无需令牌；写入（发布文章/上传图片或视频）需要仓库的私人令牌（projects 权限）。

function utf8ToB64(str) {
  return btoa(unescape(encodeURIComponent(str)));
}
function b64ToUtf8(b64) {
  return decodeURIComponent(escape(atob(b64.replace(/\s/g, ""))));
}

// 通用 Gitee 接口请求
async function giteeFetch(path, { method = "GET", token, body } = {}) {
  const url = new URL(window.GITEE_API + path);
  if (token) url.searchParams.set("access_token", token);
  const res = await fetch(url.toString(), {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && (json.message || json.msg)) || `请求失败(${res.status})`;
    throw new Error(msg);
  }
  return json;
}

// 首选：与站点同源的 data/*.json（发布通道会把 Gitee 数据镜像到 Pages 仓库，同源读取无跨域/限流问题）
async function fetchSameOrigin(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`同源读取失败(${res.status})`);
  let text = await res.text();
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // 去 BOM
  return text;
}

// 匿名读取仓库文本文件：先走 contents API，被 Gitee 限流(403)时回退 raw 直链。
// 注意：两者均无 CORS 头，仅供无跨域限制的场景使用；浏览器端读取请走 fetchSameOrigin。
async function fetchPublicFile(path) {
  try {
    const json = await giteeFetch(
      `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${path}`
    );
    if (json && json.content) return b64ToUtf8(json.content);
  } catch (e) {
    console.warn("contents API 读取失败，尝试 raw 直链：", e && e.message);
  }
  const rawUrl = `https://gitee.com/${window.SITE.owner}/${window.SITE.repo}/raw/${window.SITE.branch}/${path}?t=${Date.now()}`;
  const res = await fetch(rawUrl, { referrerPolicy: "no-referrer" });
  if (!res.ok) throw new Error(`raw 直链读取失败(${res.status})`);
  return await res.text();
}

// 公开读取文章列表（无需令牌）：返回数组；彻底失败时抛错（调用方展示"加载失败"而非误报"没有文章"）
async function getPosts() {
  try {
    const text = await fetchSameOrigin(window.SITE.dataPath);
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data;
  } catch (e) {
    console.warn("同源文章数据不可用，回退 Gitee：", e && e.message);
  }
  const text = await fetchPublicFile(window.SITE.dataPath);
  const data = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!Array.isArray(data)) throw new Error("文章数据格式异常");
  return data;
}

// 按 id 取单篇
async function getPost(id) {
  const posts = await getPosts();
  return posts.find((p) => String(p.id) === String(id)) || null;
}

// 校验私人令牌是否有效
async function verifyToken(token) {
  const json = await giteeFetch("/user", { token });
  return json && json.login ? json : null;
}

// 读取文章（含 sha，用于写入）
async function loadForWrite(token) {
  try {
    const json = await giteeFetch(
      `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${window.SITE.dataPath}`,
      { token }
    );
    const content = json.content ? b64ToUtf8(json.content) : "[]";
    return { posts: JSON.parse(content) || [], sha: json.sha || null };
  } catch (e) {
    return { posts: [], sha: null }; // 文件不存在则从头创建
  }
}

// ===== 服务端 Webhook 即时同步（发布即上线）=====
// 后台每次保存/发布/站点设置成功后立即触发事件；服务端收到后把 Gitee 数据
// 镜像到 GitHub Pages 仓库。事件驱动，无定时器、无轮询、无 1 小时等待。
// fire-and-forget：同步服务不可用时静默降级，绝不阻塞或中断原有保存流程。
let lastSyncPromise = null;

function notifySync() {
  const url = window.SYNC && window.SYNC.endpoint;
  if (!url) {
    lastSyncPromise = Promise.resolve({ ok: false, reason: "no-endpoint" });
    return lastSyncPromise;
  }
  const task = (async () => {
    try {
      const res = await fetch(url, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain" }, // 简单请求，避开 CORS 预检
        body: "sync",
        keepalive: true,                          // 页面跳转/关闭也能发出
        cache: "no-store",
      });
      let data = null;
      try { data = await res.json(); } catch (_) {}
      return { ok: res.ok && !!(data && data.ok), data, reason: res.ok ? "" : ("HTTP " + res.status) };
    } catch (e) {
      return { ok: false, reason: (e && e.message) || "network" };
    }
  })();
  lastSyncPromise = task;
  return task;
}

// 后台保存后等待最近一次同步完成；带超时，避免同步服务不可达时长时间挂起
function waitSync(timeoutMs) {
  if (!lastSyncPromise) return Promise.resolve({ ok: false, reason: "no-sync" });
  const timeout = new Promise((r) => setTimeout(() => r({ ok: false, reason: "timeout" }), timeoutMs || 8000));
  return Promise.race([lastSyncPromise, timeout]);
}

// 保存文章列表（覆盖写入）
async function savePosts(posts, token, sha) {
  const body = {
    message: "更新随笔 · 云栖野步",
    content: utf8ToB64(JSON.stringify(posts, null, 2)),
    branch: window.SITE.branch,
  };
  if (sha) body.sha = sha;
  const res = await giteeFetch(
    `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${window.SITE.dataPath}`,
    { method: "PUT", token, body }
  );
  notifySync(); // 发布/保存成功后立即触发服务端同步
  return res;
}

// 上传图片，返回可公开访问的直链
async function uploadImage(file, token) {
  // file 可能是压缩后的 Blob（无 name 属性），需兜底；后台压缩输出为 JPEG，默认用 jpg
  const rawName = file.name || "image.jpg";
  const ext = (rawName.split(".").pop() || "jpg").toLowerCase();
  const safeExt = ["jpg", "jpeg", "png", "webp", "gif", "svg"].includes(ext) ? ext : "jpg";
  const fname = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
  const path = `${window.SITE.imageDir}/${fname}`;
  const b64 = await fileToBase64(file);
  const body = {
    message: "上传图片 · 云栖野步",
    content: b64,
    branch: window.SITE.branch,
  };
  const apiPath = `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${path}`;
  // Gitee API：新建文件必须用 POST；更新已存在文件用 PUT 且必须带 sha。
  // 图片文件名含时间戳几乎不会重复，但为稳妥先探测是否存在，再决定方法。
  let sha = null;
  try {
    const existing = await giteeFetch(apiPath, { token });
    if (existing && existing.sha) sha = existing.sha;
  } catch (_) { /* 404 表示文件不存在，按新建处理 */ }
  if (sha) {
    body.sha = sha;
    await giteeFetch(apiPath, { method: "PUT", token, body });
  } else {
    await giteeFetch(apiPath, { method: "POST", token, body });
  }
  return `${window.RAW_BASE}/${path}`;
}

// 上传视频：不压缩、不设前端大小限制；实际容量由文件托管接口与浏览器内存决定
async function uploadVideo(file, token) {
  const rawName = file.name || "video.mp4";
  const ext = (rawName.split(".").pop() || "mp4").toLowerCase();
  const safeExt = ["mp4", "webm", "ogg", "ogv", "mov", "m4v"].includes(ext) ? ext : "mp4";
  const fname = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
  const path = `${window.SITE.videoDir || "data/videos"}/${fname}`;
  const body = {
    message: "上传视频 · 云栖野步",
    content: await fileToBase64(file),
    branch: window.SITE.branch,
  };
  const apiPath = `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${path}`;
  await giteeFetch(apiPath, { method: "POST", token, body });
  return `${window.RAW_BASE}/${path}`;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(",")[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// ===== 图片防盗链处理 =====
// Gitee raw 直链对外站 Referer 有防盗链：从 GitHub Pages 加载图片时会被替换成 favicon。
// 解决方案：给 HTML 中所有 <img> 补 referrerpolicy="no-referrer"，浏览器请求时不带 Referer。
function protectImageHtml(html) {
  return (html || "")
    .replace(/<img\b([^>]*)>/gi, (full, attrs) => {
      if (/\breferrerpolicy\s*=/i.test(attrs)) return full; // 已有则跳过
      return `<img${attrs} referrerpolicy="no-referrer">`;
    })
    .replace(/<video\b([^>]*)>/gi, (full, attrs) => {
      if (/\breferrerpolicy\s*=/i.test(attrs)) return full;
      return `<video${attrs} referrerpolicy="no-referrer">`;
    })
    .replace(/<source\b([^>]*)>/gi, (full, attrs) => {
      if (/\breferrerpolicy\s*=/i.test(attrs)) return full;
      return `<source${attrs} referrerpolicy="no-referrer">`;
    });
}

// ===== 段落规范化 =====
// 随笔按中文习惯"一行一段"书写，但 Markdown 默认把单换行合并进同一段，
// 导致首行缩进无法逐段生效。渲染前把普通文字行的单换行补成段落分隔，
// 同时保留代码块、列表、引用、表格等块结构不被拆散。
function normalizeParagraphs(md) {
  const lines = String(md || "").split(/\r?\n/);
  const out = [];
  let inFence = false;
  const isBlock = (s) => /^\s*(#{1,6}\s|>|[-*+]\s|\d+\.\s|\|)/.test(s);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^\s*```/.test(trimmed)) { inFence = !inFence; out.push(line); continue; }
    out.push(line);
    if (inFence) continue;
    const next = lines[i + 1];
    if (next === undefined) continue;
    const nt = next.trim();
    if (!trimmed || !nt) continue;                 // 已有空行，保持原样
    if (/^!\[/.test(trimmed)) { out.push(""); continue; } // 图片独立成段
    if (/^<video\b/i.test(trimmed) || /^<source\b/i.test(trimmed)) { out.push(""); continue; } // 视频独立成段
    if (isBlock(trimmed) && isBlock(nt)) continue;  // 列表/表格连续行不拆
    if (!isBlock(trimmed) && !isBlock(nt)) out.push(""); // 普通文字：一行一段
  }
  return out.join("\n");
}

// 暴露到全局，供各页面调用
window.Cloud = {
  getPosts,
  getPost,
  verifyToken,
  loadForWrite,
  savePosts,
  uploadImage,
  uploadVideo,
};
window.protectImageHtml = protectImageHtml;
window.normalizeParagraphs = normalizeParagraphs;

// ===== 本机访问量 =====
// 纯静态站没有后端，访问量用浏览器 localStorage 按文章在本机计数：
// 每打开一次文章详情 +1；30 秒内重复打开同一篇不重复计数（避免刷新刷量）。
const VIEWS_KEY = "yqyb_view_counts";
const VIEWS_GAP_MS = 30 * 1000;

function loadViewStore() {
  try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || "{}"); } catch (_) { return {}; }
}
function saveViewStore(s) {
  try { localStorage.setItem(VIEWS_KEY, JSON.stringify(s)); } catch (_) {}
}
function getViewCount(id) {
  if (!id) return 0;
  const s = loadViewStore();
  return (s[id] && s[id].count) || 0;
}
function bumpViewCount(id) {
  if (!id) return 0;
  const s = loadViewStore();
  const now = Date.now();
  const rec = s[id] || { count: 0, last: 0 };
  if (now - (rec.last || 0) > VIEWS_GAP_MS) rec.count += 1;
  rec.last = now;
  s[id] = rec;
  saveViewStore(s);
  return rec.count;
}

// 给"含图片的段落"打标记，作为 CSS :has() 在旧浏览器不支持时的兜底
function markImageParagraphs(container) {
  if (!container) return;
  container.querySelectorAll("p").forEach((p) => {
    if (p.querySelector("img")) p.classList.add("has-img");
  });
}
window.markImageParagraphs = markImageParagraphs;
window.getViewCount = getViewCount;
window.bumpViewCount = bumpViewCount;

// ===== 站点设置（标题/副标题/侧边栏导航/关于我）=====
// 存于仓库 data/site.json，与文章数据同一套读写方式；后台可编辑，前台读取后渲染。
// 文件不存在时用 DEFAULT_SITE（与页面内置的默认文案一致），保证站点始终可用。
// 首页可选字体：全部为系统常见字体栈，不加载外部字体资源，离线与移动端均可用
const HOME_FONTS = [
  { key: "default", label: "系统默认（无衬线）", stack: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif' },
  { key: "serif",   label: "宋体 / 思源宋体",   stack: '"Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif' },
  { key: "sans",    label: "黑体 / 微软雅黑",   stack: '"PingFang SC", "Microsoft YaHei", "Heiti SC", "Noto Sans SC", sans-serif' },
  { key: "kai",     label: "楷体",              stack: '"Kaiti SC", "STKaiti", "KaiTi", "楷体", serif' },
  { key: "round",   label: "圆体 / 幼圆",       stack: '"Yuanti SC", "YouYuan", "幼圆", "PingFang SC", sans-serif' },
  { key: "mono",    label: "等宽字体",          stack: '"SFMono-Regular", Consolas, "Courier New", monospace' },
];
const HOME_FONT_SIZES = [14, 15, 16, 17, 18, 19, 20];

const DEFAULT_SITE = {
  title: "云栖野步",
  subtitle: "风是自由的味道",
  footer: "© 云栖野步 · 由 Gitee 免费托管",
  nav: [
    { label: "首页", href: "index.html" },
    { label: "步履之间", href: "index.html?cat=运动" },
    { label: "闲窗随笔", href: "index.html?cat=随笔" },
    { label: "山野光影", href: "index.html?cat=风景" },
    { label: "关于我", href: "about.html" },
  ],
  subNav: [{ label: "后台写作", href: "admin.html" }],
  // 界面文案：页面内固定文字，后台「站点设置 → 界面文案」可改；缺省用下列默认值
  ui: {
    filterCat: "分 类",
    filterTag: "标 签",
    loading: "正在加载…",
    listEmpty: "这里还没有内容。",
    listEmptyAll: "这里还没有发布任何随笔，去后台写第一篇吧。",
    backHome: "← 返回首页",
    postMissingId: "缺少文章 ID。",
    postNotFound: "文章不存在或未发布。",
    postFail: "加载失败，请稍后重试。",
    backList: "返回列表",
    stmtChartCap: "条款一览",
    stmtLegendRight: "权利与授权",
    stmtLegendDuty: "义务与规范",
    stmtLegendRelief: "责任与救济",
    stmtHint: "再次点击卡片或按 Esc 关闭",
    stmtBasis: "依据《中华人民共和国民法典》《中华人民共和国个人信息保护法》《中华人民共和国著作权法》\n《中华人民共和国网络安全法》《网络信息内容生态治理规定》等现行法律法规 · 内容许可 CC BY-NC-ND 4.0",
    stmtContact: "侵权通知与争议联系：",
    stmtSiteUrl: "本网页网址：",
    stmtGuestbookUrl: "本网页留言：",
    stmtGuestbookLink: "点击前往本页留言区",
    guestbookTitle: "留 言",
    guestbookLead: "路过就留一句吧。填写邮箱、QQ 号、主页网址或头像图片链接，系统会自动识别并匹配你的头像；填写微信号也可留下标识。",
    statNames: "文章总数\n累计字数\n图片总数\n标签总数\n运营天数\n本机访问",
  },
  // 首页排版：字体枚举 + 基准字号（px），后台「站点设置」可改并持久保存
  typo: { font: "default", fontSize: 15 },
  about: {
    title: "关于我",
    note: "",
    content: "这里写一段关于你的介绍……\n\n可以介绍你的兴趣、写作方向，或者任何想对读者说的话。",
    // 统一内容声明：关于我页的条款正文与可视化图表由同一份数据驱动，后台「站点设置 → 关于我」可编辑
    statement: {
      title: "内容声明",
      lead: "以下内容适用于本站全部页面，以及访客在本站浏览、评论与转载的一切行为。访问或使用本站，即表示您已阅读并理解本声明；如不同意，请停止使用。",
      body: [
        "一、隐私保护｜最小必要\n本站不要求注册或登录，不收集姓名、电话号码、住址、身份证件号码等可识别特定自然人的身份信息。发表评论同样无需登录，仅保存评论者主动填写的昵称与评论正文，用于展示与人工审核；本站不设置第三方统计、广告投放或用户画像脚本。托管服务提供者依其自身策略留存的访问日志，本站不主动读取，亦不与其他信息关联。除法律法规另有规定或司法机关依法要求外，本站不会出售、出租或向第三方提供上述信息。请评论者勿在昵称或正文中填写本人及他人的个人信息；因主动公开个人信息产生的风险，由发布者自行承担。",
        "二、发布规范｜原创合规\n本站文字、图片及版面编排由本人独立创作，或已取得合法授权；文中引用第三方素材的，尽可能标注来源，其权利归原权利人所有。凡在本站评论区、留言或投稿中发布内容者，均应保证所发布内容真实、合法合规，不违反《中华人民共和国民法典》《中华人民共和国网络安全法》《中华人民共和国广告法》《网络信息内容生态治理规定》等规定，并应保证对该内容享有合法权利或已取得必要授权，不侵犯任何第三方的名誉权、肖像权、隐私权、个人信息权益、商标权、著作权及其他合法权益。因发布内容违法违规或侵权而引发的全部责任与纠纷，由发布者自行承担；本站有权依法采取删除、屏蔽、断开链接等措施，并配合有权机关依法处理。",
        "三、知识产权｜署名非商业\n本站原创内容的著作权归本人所有。除另有声明外，全站内容依知识共享「署名—非商业性使用—禁止演绎 4.0 国际」（CC BY-NC-ND 4.0）许可协议提供：允许以原样复制、分享、转载全文的方式作非商业性使用，可用于个人学习及公益性质的课堂、读书分享，但须保留作者署名「云栖野步」、原文链接与本许可标识；不得用于商业公众号、付费课程、宣传物料、有偿出版等任何商业目的，不得修改、摘编、翻译、拼接或据以创作衍生作品，也不得以任何方式暗示本人为您的使用行为背书。本许可不转移著作权，亦不授予商标、肖像及第三方素材的相关权利，未明确授予的权利一律保留。商业使用、改编、翻译及转载合作等超出授权范围的情形，须事先取得书面同意；是否属于「商业目的」依具体使用情境判断，边界不明时请先来信确认。",
        "四、评论管理｜先审后发\n评论区免登录开放，实行人工先审后发：评论提交后须经审核方予显示，本站有权对不符合本声明的评论不予展示、删除或屏蔽，并可依管理需要调整审核规则。谢绝广告推广、导流链接、非法网址、重复刷屏、人身攻击、引战及任何违法违规内容；评论仅代表发布者本人观点，不代表本站立场，本站不对评论内容的真实性、完整性作担保。如发现评论涉嫌违法或侵害他人权益，任何人均可通过下方邮箱提出，本站核实后依法及时处理。",
        "五、内容红线｜禁止违法\n本站禁止制作、复制、发布、传播含有下列内容的信息：反对宪法所确定的基本原则的；危害国家安全、泄露国家秘密、颠覆国家政权、破坏国家统一的；损害国家荣誉和利益的；歪曲、丑化、亵渎、否定英雄烈士事迹和精神，侵害英雄烈士姓名、肖像、名誉、荣誉的；宣扬恐怖主义、极端主义或煽动实施相关活动的；煽动民族仇恨、民族歧视，破坏民族团结的；散布淫秽、色情、赌博、暴力、凶杀、恐怖或者教唆犯罪的；散布谣言，扰乱经济秩序和社会秩序的；侮辱或者诽谤他人，侵害他人名誉、隐私、肖像、个人信息等合法权益的；未经授权使用他人作品、商标、标识等侵犯知识产权的；以及法律、行政法规禁止的其他内容。违反者，本站将依法删除或屏蔽相关内容、保存有关记录，并向有关主管部门报告。",
        "六、责任边界｜依法协商\n本站为个人性质的生活与学习记录，所载内容仅供参考，不构成教育、医疗、法律、投资等领域的专业意见，据以作出的决定及由此产生的后果由使用者自行判断并承担。评论内容及外部链接的可用性、真实性与合法性由发布者或第三方自行负责，本站不作担保。因不可抗力、网络故障、托管服务中断或第三方原因导致的服务不可用或数据损失，本站在法律允许范围内、且已尽合理注意义务仍不能避免的部分，不承担赔偿责任；依法应由本站承担的责任，不因本条而免除。如认为本站内容或评论侵害您的合法权益或涉嫌侵权，请通过 157347353@qq.com 联系，提供具体链接、权属或权益证明及有效联系方式，本站核实后将依法及时采取删除、屏蔽、断开链接等必要措施。因本声明产生的争议，双方应先友好协商解决；协商不成的，适用中华人民共和国法律，并提交本站运营者所在地有管辖权的人民法院依法处理。本站可依法律法规变化或运营需要修订本声明，修订后自公布之日起生效。",
      ].join("\n\n"),
    },
  },
};
const SITE_CACHE_KEY = "yqyb_site_cache";

function normalizeSite(raw) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SITE));
  const s = Object.assign(base, raw || {});
  s.nav = Array.isArray(s.nav) ? s.nav : base.nav;
  s.subNav = Array.isArray(s.subNav) ? s.subNav : base.subNav;
  s.about = Object.assign({}, DEFAULT_SITE.about, s.about || {});
  // 界面文案：逐项与默认值合并，缺项或损坏项回退默认，保证旧数据兼容
  const uiRaw = (s.ui && typeof s.ui === "object") ? s.ui : {};
  s.ui = {};
  Object.keys(DEFAULT_SITE.ui).forEach((k) => {
    const v = uiRaw[k];
    s.ui[k] = (typeof v === "string" && v.trim()) ? v : DEFAULT_SITE.ui[k];
  });
  // 首页排版：字体枚举与字号白名单校验，脏数据一律回退默认值
  const t = Object.assign({}, DEFAULT_SITE.typo, s.typo || {});
  s.typo = {
    font: HOME_FONTS.some((f) => f.key === t.font) ? t.font : DEFAULT_SITE.typo.font,
    fontSize: HOME_FONT_SIZES.indexOf(Number(t.fontSize)) >= 0
      ? Number(t.fontSize) : DEFAULT_SITE.typo.fontSize,
  };
  // 统一内容声明：兼容缺字段与纯字符串旧格式；正文留空时前台整块隐藏
  const st = s.about.statement;
  const def = DEFAULT_SITE.about.statement;
  s.about.statement = {
    title: String((st && typeof st === "object" && st.title) || def.title).trim(),
    lead: String((st && typeof st === "object" && st.lead) || "").trim(),
    body: String(typeof st === "string" ? st : ((st && st.body) || "")).trim(),
  };
  s.nav = s.nav.filter((it) => it && (it.label || it.href));
  s.subNav = s.subNav.filter((it) => it && (it.label || it.href));
  return s;
}

// 公开读取站点设置（无需令牌）；失败时退回本机缓存，再退回默认值
// 镜像与本机缓存按 updated_at 取较新者：后台刚保存、镜像尚未同步完成的几秒内，
// 前台刷新也能立刻显示新增栏目，不会被旧镜像反向覆盖。
function pickNewerSite(remote, cached) {
  const ts = (s) => (s && Date.parse(s.updated_at)) || 0;
  return ts(cached) > ts(remote) ? cached : remote;
}
async function getSite() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(SITE_CACHE_KEY) || "null"); } catch (_) {}
  // 同源镜像优先（发布通道保持同步），失败再走 Gitee，最后回退缓存/默认
  try {
    const text = await fetchSameOrigin(window.SITE.sitePath);
    const data = text ? JSON.parse(text.replace(/^\uFEFF/, "")) : null;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const chosen = pickNewerSite(data, cached);
      try { localStorage.setItem(SITE_CACHE_KEY, JSON.stringify(chosen)); } catch (_) {}
      return normalizeSite(chosen);
    }
  } catch (_) {}
  try {
    const text = await fetchPublicFile(window.SITE.sitePath);
    const data = text ? JSON.parse(text.replace(/^\uFEFF/, "")) : null;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const chosen = pickNewerSite(data, cached);
      try { localStorage.setItem(SITE_CACHE_KEY, JSON.stringify(chosen)); } catch (_) {}
      return normalizeSite(chosen);
    }
  } catch (_) { /* 文件不存在属正常情况 */ }
  return normalizeSite(cached || DEFAULT_SITE);
}

// 作品分类的唯一数据源：首页侧边栏导航中带 ?cat= 的栏目项。
// label（栏目名）用于界面显示，cat 参数值作为分类键用于文章 category 存储与 URL 筛选。
// 栏目新增、删除、改名、调序后，下拉框、前台分类与筛选自动随之变化，
// 无需另建分类配置，也不硬编码任何标签。
function getCategories(site) {
  const nav = (site && Array.isArray(site.nav)) ? site.nav : [];
  const out = [];
  const seen = new Set();
  nav.forEach((it) => {
    if (!it) return;
    const m = String(it.href || "").match(/[?&]cat=([^&#]*)/);
    if (!m) return; // 只有带 cat 参数的栏目才是作品分类
    let value;
    try { value = decodeURIComponent(m[1]); } catch (_) { value = m[1]; }
    value = String(value).trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    const label = String(it.label || "").trim() || value;
    out.push({ value, label });
  });
  return out;
}

// 分类键 → 显示名；栏目已删除或历史数据时回退显示原值，避免文章分类消失
function categoryLabel(site, value) {
  if (!value) return "";
  const hit = getCategories(site).find((c) => c.value === value);
  return hit ? hit.label : String(value);
}

// 读取站点设置（含 sha，用于写入）
async function loadSiteForWrite(token) {
  try {
    const json = await giteeFetch(
      `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${window.SITE.sitePath}`,
      { token }
    );
    const content = json.content ? b64ToUtf8(json.content) : "{}";
    return { site: normalizeSite(JSON.parse(content) || {}), sha: json.sha || null };
  } catch (e) {
    return { site: normalizeSite({}), sha: null }; // 文件不存在则新建
  }
}

// 保存站点设置（已存在则 PUT+sha，不存在则 POST 新建）
async function saveSite(site, token, sha) {
  const path = `/repos/${window.SITE.owner}/${window.SITE.repo}/contents/${window.SITE.sitePath}`;
  const body = {
    message: "更新站点设置 · 云栖野步",
    content: utf8ToB64(JSON.stringify(site, null, 2)),
    branch: window.SITE.branch,
  };
  let useSha = sha;
  if (!useSha) {
    try {
      const existing = await giteeFetch(path, { token });
      if (existing && existing.sha) useSha = existing.sha;
    } catch (_) {}
  }
  if (useSha) {
    body.sha = useSha;
    const res = await giteeFetch(path, { method: "PUT", token, body });
    notifySync();
    return res;
  }
  const res = await giteeFetch(path, { method: "POST", token, body });
  notifySync();
  return res;
}

function siteEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
// 判断导航项是否当前页（用于高亮），支持 index.html?cat=xxx 这类带参数的链接
function navIsActive(href) {
  const [path, qs] = String(href || "").split("?");
  const curPath = location.pathname.split("/").pop() || "index.html";
  const p = path || "index.html";
  if (p !== curPath) return false;
  const target = new URLSearchParams(qs || "");
  const cur = new URLSearchParams(location.search);
  if (![...target.keys()].length) return cur.toString() === "";
  for (const [k, v] of target) if (cur.get(k) !== v) return false;
  return true;
}
// 侧边栏统一图标：线性 SVG（24×24 网格、1.7 描边、currentColor 继承文字色）。
// 图标按 href 的分类参数与 label 关键词自动匹配，因此后台重命名或新增栏目不会丢失图标。
const NAV_ICONS = {
  home: '<path d="M3 10.6 12 3.2l9 7.4"/><path d="M5.6 9.2V20.5h12.8V9.2"/><path d="M9.7 20.5v-6h4.6v6"/>',
  activity: '<path d="M3 12h3.5l2.5-6 4 12 2.5-6H21"/>',
  feather: '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><path d="M16 8 2 22"/><path d="M17.5 15H9"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  dot: '<path d="m9 6 6 6-6 6"/>',
};
function navIconKey(href, label) {
  const h = String(href || "");
  const l = String(label || "");
  if (/admin\.html/i.test(h) || /后台|写作|管理/.test(l)) return "pen";
  if (/about\.html/i.test(h) || /关于/.test(l)) return "user";
  if (/cat=风景/.test(h) || /风景|光影|山野|摄影|途中/.test(l)) return "image";
  if (/cat=随笔/.test(h) || /随笔|闲笔|杂记|手记/.test(l)) return "feather";
  if (/cat=运动/.test(h) || /运动|跑|步履|行脚|足迹/.test(l)) return "activity";
  if (/首页|全部/.test(l) || (/^index\.html$/i.test(h) && h.indexOf("?") < 0)) return "home";
  return "dot";
}
function navIconSvg(href, label) {
  const key = navIconKey(href, label);
  return `<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICONS[key] || NAV_ICONS.dot}</svg>`;
}
function renderNavList(container, items) {
  if (!container || !Array.isArray(items)) return;
  container.innerHTML = items.map((it) => {
    const active = navIsActive(it.href) ? ' class="active"' : "";
    return `<a href="${siteEsc(it.href || "#")}"${active}>${navIconSvg(it.href, it.label)}<span>${siteEsc(it.label || "")}</span></a>`;
  }).join("");
}

// 首页字体/字号：注入 :root 的 CSS 变量，仅首页 body 带 page-home 时生效
function applyHomeTypo(site) {
  if (!document.body || !document.body.classList.contains("page-home")) return;
  const s = normalizeSite(site);
  const f = HOME_FONTS.find((x) => x.key === s.typo.font) || HOME_FONTS[0];
  document.documentElement.style.setProperty("--home-font", f.stack);
  document.documentElement.style.setProperty("--home-fs", s.typo.fontSize + "px");
}

// 界面文案：取单个文案值（site 缺省时用内置默认），供各页面读取
function uiText(site, key, fallback) {
  const ui = (site && site.ui) || DEFAULT_SITE.ui;
  const v = ui[key];
  return (typeof v === "string" && v.trim()) ? v : (fallback != null ? fallback : (DEFAULT_SITE.ui[key] || ""));
}

// 把界面文案应用到页面：元素加 data-ui="键名" 即可自动填入对应文案（纯文本，避免注入）
function applyUiLabels(site) {
  if (!document) return;
  document.querySelectorAll("[data-ui]").forEach((el) => {
    const key = el.getAttribute("data-ui");
    if (key) el.textContent = uiText(site, key, el.textContent);
  });
}

// 把站点设置应用到当前页面：标题、副标题、侧边栏导航、页脚、浏览器标题
function applySiteChrome(site) {
  const s = normalizeSite(site);
  document.querySelectorAll(".site-title").forEach((el) => { el.textContent = s.title; });
  document.querySelectorAll(".site-sub").forEach((el) => { el.textContent = s.subtitle; });
  document.querySelectorAll("[data-site-footer]").forEach((el) => { el.textContent = s.footer; });
  renderNavList(document.querySelector(".site-nav:not(.site-nav-sub)"), s.nav);
  renderNavList(document.querySelector(".site-nav-sub"), s.subNav);
  if (document.title && document.title.indexOf("云栖野步") >= 0) {
    document.title = document.title.split("云栖野步").join(s.title);
  }
  applyHomeTypo(s);
  applyUiLabels(s);
  window.__site = s;
  return s;
}

// 各页面启动时调用：先套用本机缓存（无闪烁），再拉取最新设置
function initChrome() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(SITE_CACHE_KEY) || "null"); } catch (_) {}
  if (cached) applySiteChrome(cached);
  return getSite().then((s) => {
    applySiteChrome(s);
    if (typeof window.onSiteLoaded === "function") window.onSiteLoaded(s);
    return s;
  });
}

Object.assign(window.Cloud, {
  getSite, loadSiteForWrite, saveSite, applySiteChrome, initChrome,
  getCategories, categoryLabel,
  HOME_FONTS, HOME_FONT_SIZES, applyHomeTypo,
  uiText, waitSync, applyUiLabels,
});
window.DEFAULT_SITE = DEFAULT_SITE;
