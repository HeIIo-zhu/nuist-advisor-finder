# 南信大科研导师硬指标筛查器

面向**保研选导师**场景：从南京信息工程大学教师主页平台（VSB）抓取全校教师数据，
自动提取「可量化、可核验」的科研硬指标，排序筛选出值得联系的导师。

## 在线版（推荐，无需安装）

仓库已配置为可直接部署的**纯静态站点**：`public/` 就是站点根目录，
数据在 `public/data/teachers.json`。部署到 Cloudflare Pages 或 GitHub Pages 后，

- 页面每 **60 秒**自动检查 `data/meta.json`，发现新数据会自动重载，无需手动刷新
- 也可随时点右上角「**刷新数据**」立即拉取最新数据
- GitHub Actions 每天自动重抓官网数据，校验通过才更新，页面随之自动更新

部署方式见文末「[在线部署](#在线部署与实时刷新)」。

## 本地快速开始

```bash
cd nuist-advisor-finder
node src/server.js
```

浏览器打开 http://127.0.0.1:5173（Windows 也可双击 `start.bat`）。

仓库已附带全校数据快照，启动即可用，不会触发耗时抓取。
数据超过 24 小时会尝试重新抓取；离线或抓取失败时沿用已有数据。

## 命令

```bash
# 启动界面（默认 5173 端口）
node src/server.js --port=8080

# 强制重新抓取
node src/server.js --rescrape

# 只抓某个学院（1109 = 自动化学院）
node src/scrape.js --college=1109 --detail --out=.tmp/auto.json

# 只抓名录，不抓详情（快，约 30 秒）
node src/scrape.js --out=.tmp/list.json

# 限制数量（测试用）
node src/scrape.js --limit=20 --detail --out=.tmp/test.json

# 更新线上数据：抓取 → 校验 → 生成 meta（三步缺一不可）
npm run update
```

## 筛选维度

| 维度 | 说明 |
|---|---|
| 导师身份 | 硕导 / 博导 / 明确写招生名额 |
| 职称 | 教授、副教授、讲师（带各职称人数） |
| 学院 | 40 个教学单位多选 |
| 综合分 | 0–100，滑块过滤 |
| 国家级项目数 | 滑块过滤 |
| 论文总数 | 滑块过滤 |
| 最高论文层级 | 顶刊/一区/二区/核心/一般 |
| 论文关键词 | 如 `CVPR` `Nature` `遥感` |

支持按综合分、姓名、国家级项目数、论文数、高水平论文数、招生名额排序，
点击任意一行可展开详情抽屉（含项目清单、论文清单、招生原文、个人简介）。

「导出 CSV」输出当前筛选结果，可直接用 Excel 打开做进一步筛选。

## 硬指标定义

### 科研项目层级（level 1–10）

| level | 层级 | 权重 |
|---|---|---|
| 10 | 国家重点研发计划 | 40 |
| 9 | 国家自然科学基金重大项目 | 40 |
| 8 | 国家自然科学基金重点项目 | 30 |
| 7 | 国家自然科学基金面上项目 | 25 |
| 6 | 国家自然科学基金青年/优青 | 20 |
| 5 | 国家自然科学基金联合/区域/重点支持 | 18 |
| 4 | 国家级其它（基金委/社科/863/973） | 12 |
| 3 | 省部级重点项目 | 9 |
| 2 | 省部级一般项目 | 5 |
| 1 | 厅局级/校级/横向 | 3 |

### 论文层级（tier 1–5）

- **5** 顶刊/顶会：Nature Communications、IEEE TPAMI/TIP/TIFS/TNNLS、RSE、ISPRS JPRS
- **4** 一区/CCF-A：IEEE Trans 系列、IEEE TGRS/JSTARS、GRL、Springer 期刊
- **3** 二区/CCF-B：Remote Sensing、EAAI、Information Fusion、Pattern Recognition、气候水文主流二区刊
- **2** 中文核心/三区：电子与信息学报、计算机学报、软件学报等
- **1** 一般期刊/会议

期刊层级依据南信大所在的遥感、气象、水文、计算机领域通行分区给出，
可按需在 `src/scoring.js` 的 `JOURNAL_TIERS` 中增删。

### 综合分构成（满分 100）

| 维度 | 满分 | 计算方式 |
|---|---|---|
| 科研项目 | 35 | 最高层级 × 2.2 + 国家级数量 × 1.6（上限 5）+ 主持加成 + 项目总量 |
| 论文质量 | 25 | 最高层级 × 3.4 + 高水平论文数 × 1.1（上限 8）+ 论文总数 |
| 招生信号 | 20 | 明确写招生 +12，名额明确额外加分 |
| 导师身份 | 12 | 博导 +7 / 硕导 +4.5，叠加职称分 |
| 团队影响 | 8 | 学生数 + 人才称号 + 主页访问量（对数） |

## 数据来源与可靠性

**权威来源**：南京信息工程大学教师主页平台 <https://faculty.nuist.edu.cn>

- 列表数据来自平台检索接口 `advancesearch.jsp`，共 3355 位教师，含职称、硕导/博导资格、所属单位
- 详情数据来自每位教师主页的「论文成果 / 科研项目 / 招生信息 / 学生信息」栏目，含全部分页
- 简介里的自述数据（如"主持国家自然科学基金青年基金等项目4项"、"2027预计招收保研5名"）作为补充信号

**已处理的模板差异**：学校主页存在多种版式，解析器兼容
`r_list`（右栏列表）、`main-public-wrap-left liebiao`（部分学院）、
`r_content` 三种容器；论文题录兼容 `[J].期刊, 年份`、
`标题.期刊.年份,卷(期):页`、`标题 期刊, 卷(期):页` 三种写法。

**注意事项**：
- 主页信息由教师自行维护，**存在更新滞后**，少数教师主页长期为空
- 项目「参与」与「主持」严格区分，`role` 字段如实记录
- 部分老师只写"先后主持和参与国家、省部级科研项目16项"这类汇总表述，
  此时只能得到数量与最高层级，无法拆分具体项目——工具已如实标注层级来源
- 论文层级为按刊名的合理推断，最终以学校/学院认定为准

## 文件结构

```
nuist-advisor-finder/
├── .github/workflows/
│   ├── update-data.yml   每天自动重抓数据 + 校验 + 提交
│   └── deploy-pages.yml  GitHub Pages 部署（备选）
├── scripts/
│   ├── verify-data.js   抓取结果完整性校验
│   └── write-meta.js    生成供前端轮询的 meta.json
├── src/
│   ├── fetcher.js     抓取 + HTML 解析（三种模板兼容）
│   ├── scoring.js     硬指标判定与评分引擎
│   ├── scrape.js      抓取主程序
│   ├── rescore.js     不重抓、仅重算分数
│   └── server.js      本地 Web 服务（可选）
├── public/            ← 静态站点根目录，直接部署此目录
│   ├── index.html     界面结构
│   ├── styles.css     样式
│   ├── app.js         筛选/排序/导出/自动刷新逻辑
│   ├── _headers       Cloudflare Pages 禁缓存规则
│   └── data/
│       ├── teachers.json  全校导师数据
│       └── meta.json      轻量元信息（前端轮询用）
└── package.json
```

## 后续怎么用

1. 先在界面里按**学院 + 方向关键词**缩小范围
2. 用「明确招生」筛出今年真在招人的
3. 按综合分排序，看 top 名单
4. 点开详情，逐条核对项目层级是否与你的方向相关
5. 导出 CSV，挑 5–8 位写套磁邮件

## 在线部署与实时刷新

站点是**纯静态**的，无需数据库、无需 Node 服务，`public/` 目录即全部内容。

### 方案 A：Cloudflare Pages（推荐）

1. 打开 <https://dash.cloudflare.com> → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**
2. 授权并选择本仓库，构建设置填：
   - **Framework preset**：None
   - **Build command**：留空
   - **Build output directory**：`public`
   - **Root directory**：留空（仓库根）
3. 点 **Save and Deploy**，几十秒后拿到 `https://xxx.pages.dev` 链接

之后每次 `git push`（包括自动数据更新）都会自动重新部署。
`public/_headers` 已把 `data/*` 设为禁缓存，保证刷新能拿到最新数据。

### 方案 B：GitHub Pages（零第三方账号）

仓库 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**，
然后手动运行一次 `部署静态网页（GitHub Pages 备选）` 工作流即可。
地址为 `https://<用户名>.github.io/<仓库名>/`。

### 数据如何自动更新

`.github/workflows/update-data.yml` 每天（北京时间凌晨 2 点）自动执行：

```
预检官网连通性 → 抓取到临时文件 → 完整性校验 → 通过才替换正式数据 → 提交 → 触发页面重新部署
```

- **安全兜底**：GitHub 托管节点在境外，可能连不上校内网站。此时会跳过抓取并保留线上原数据，页面不受影响。
- **校验门槛**：教师数 < 3000、官方链接比例异常、分数越界等都会被拒绝，不会用残缺数据覆盖线上。
- **手动触发**：仓库 **Actions → 自动更新导师数据 → Run workflow**；本地也可执行 `npm run update && git push`。
- 可选：在仓库 Secrets 里配置 `CF_DEPLOY_HOOK`（Cloudflare Deploy Hook URL），数据更新后会主动触发一次构建。

### 前端的实时刷新机制

- 打开页面 / 点「刷新数据」：`fetch('./data/teachers.json', {cache:'no-store'})` 拉取最新数据
- 页面保持打开时：每 60 秒轮询一次轻量的 `data/meta.json`（约 200 字节），
  发现 `generatedAt` 变化即自动重载数据，并**保留当前筛选条件**
- 标签页重新可见时立即检查一次
- 本地 Node 服务模式下若静态文件不可用，自动回退到 `/api/teachers`

## 在线地址

| 平台 | 地址 | 说明 |
|---|---|---|
| **网页（主用）** | https://nuist-advisor.pages.dev | Cloudflare Pages，浏览器实测平均 0.7 秒 |
| 实时 API | https://nuist-advisor-roster.zym18905144512.workers.dev | Worker 现抓官网名录 |

> 已停用 GitHub Pages：同一页面在 GitHub Pages 上浏览器实测平均 9.3 秒（国内访问 github.io 慢），
> 与 Cloudflare Pages 相差 12 倍以上。

数据加载策略：首屏读 `data/teachers.slim.json`（约 280KB gzip，秒开），
点开某位导师时才按需加载 `data/details.json` 里的论文与项目详情。

## Cloudflare Worker 实时名录（已部署）

Worker 地址：`https://nuist-advisor-roster.zym18905144512.workers.dev`

- 被访问时现抓 faculty.nuist.edu.cn 全校名录（34 页 / 约 3367 人），返回实时字段
- 每 30 分钟由 Cloudflare cron 自动预热缓存，用户访问时秒回
- 前端在 `public/config.js` 里读取该地址；Worker 不可达时 4 秒内回退静态快照，不影响使用
- 源码在 `worker/index.js`，部署命令：`cd worker && npx wrangler deploy`
- 自检：`GET /api/health`；数据：`GET /api/teachers`
- 注意：Worker 只抓名录（姓名/导师资格/单位/访问量），论文与项目详情仍用 GitHub 每日快照
