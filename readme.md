<h1><img src="assets/logo.png" width="30" align="middle" alt="EchoPenDB"/> EchoPenDB</h1>

**开源跨平台数据库管理工具 —— MySQL / PostgreSQL / SQLite，内置 AI 助手。**

**仓库地址**：https://github.com/mooremok/echopendb

EchoPenDB 是一个轻量级桌面 GUI 数据库客户端：左侧对象树浏览库表，中间 SQL 工作台与表数据编辑，右侧 AI 助手把表结构作为上下文、用自然语言直接生成和执行 SQL。使用系统自带 WebView 渲染（不打包浏览器内核），Windows 产物为约 17MB 的单个 exe。

[![version](https://img.shields.io/badge/version-0.12-8957e5)](https://github.com/mooremok/echopendb) ![Wails](https://img.shields.io/badge/Wails-v2.15-00b4d6) ![Go](https://img.shields.io/badge/Go-1.25-43853d) ![React](https://img.shields.io/badge/React-19-149eca) ![Ant_Design](https://img.shields.io/badge/Ant_Design-6-1677ff) ![SQLite](https://img.shields.io/badge/SQLite-纯Go驱动免CGO-044a64) [![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)

![主界面](assets/index.png)

## 功能特性

### 连接管理

- 新建 **MySQL** / **PostgreSQL** / **SQLite** 数据源：MySQL/PostgreSQL 填主机、端口、账号、默认库；SQLite 直接选本地 `.db` / `.sqlite` 文件或新建空库
- 保存前一键**测试连接**，失败给出明确原因
- 编辑 / 删除数据源（删除二次确认）
- 连接密码**加密落盘**，不保存明文

### 数据库浏览

- 左侧对象树：数据源 → 库 → 表 / 视图 → 列，懒加载展开，不全量拉取
- 树顶搜索框实时过滤表名
- 库 / 表 / 视图右键菜单：新建表、打开、设计、重命名、清空、删除、刷新等
- 列节点标注主键（PK）、类型与注释

### 表管理与数据编辑

- **表结构查看**：列（类型 / 可空 / 默认 / 键 / 注释）、索引、外键、建表 DDL
- **可视化建表 / 改表**：表单定义列与索引，自动生成并执行 DDL，兼容三方数据库的能力差异
- **数据网格**：分页浏览，列宽拖拽记忆
- **行内编辑**：双击单元格改值，底层自动生成 `UPDATE` 并确认执行；支持新增行、删除行；结果集来自单表查询且含主键时可直接改值，否则自动只读
- 删表 / 重命名 / 清空数据等危险操作均有二次确认

### SQL 工作台

- **CodeMirror 6 编辑器**：语法高亮、SQL 自动补全（表名、列名、关键字、库限定名）
- `Ctrl+Enter` 执行选中语句，未选中执行全部；多语句结果按语句分页签展示，含影响行数与耗时，错误定位到对应页签
- **右键生成 SQL 模板**：对表右键生成 SELECT / INSERT / UPDATE / DELETE 骨架填入编辑器（除 SELECT 外留占位待补全，不预填假值）
- **SQL 收藏**：编辑器内选中语句右键收藏，收藏项记录方言 / 库 / 表引用；导入时自动改写——MySQL/PostgreSQL 把库名前缀换成当前库（PG 为 schema）、SQLite 去掉库名前缀，表名按映射替换；支持搜索
- **工作台状态自动恢复**：SQL 文本、执行目标、结果页签自动保存到用户目录，重启后原样恢复
- 从聊天记录一键执行 AI 生成的 SQL：自动识别语句中的 `` `库`.`表` `` 限定名并对齐工作台目标库，写操作带红色警示确认

### AI 助手

右侧常驻对话面板，把数据库真实结构作为上下文，用自然语言完成查询与操作。

- **多供应商**：预置 DeepSeek、Kimi（月之暗面）、智谱 GLM、MiniMax、阿里百炼、OpenAI、Claude（Anthropic），也支持任意 OpenAI 兼容接口（自定义 Base URL + Key + 模型）；多供应商各存各的 Key 与模型，面板内即时切换
- **API Key 本地加密存储**（与数据源密码共用本机密钥），不出机器
- **流式输出**：逐字上屏，DeepSeek 类思考模型展示思考过程（收起态滚动摘要、可展开看全文）
- **多会话**：会话列表头部下拉切换 / 新建 / 删除，标题自动取首条提问，重启自动回到最近活跃的会话；流式输出中切换会话不中断
- **上下文 chip（add to context）**：
  - 对象树右键库 / 表 / 视图 →「添加到对话」，以 chip 形式固定在输入框上方，可删除、可去重
  - **表级 chip 注入完整 DDL**（含列注释、索引、外键）；**库级 chip 注入表清单摘要**（表名 + 注释 + 视图标记），大库不会撑爆上下文窗口
  - 支持**跨库**：chip 携带数据源与库信息，可同时引用不同数据源 / 不同库的表，系统提示自动声明方言差异
- **技能**：自定义提示词片段（如团队 SQL 规范），对话时自动注入系统提示，设置页统一管理
- **AI 生成 SQL 一键执行**：回答中的 SQL 代码块带「执行」按钮，先弹窗展示完整语句与目标库表，写操作（INSERT / UPDATE / DELETE / DDL）红色警示、确认后落到 SQL 工作台执行——**AI 生成的语句全部由人确认后才执行**
- 回答为 Markdown 渲染，代码块一键复制

### 库与用户管理（仅 MySQL）

- **一键建库 + 建用户 + 授权**：一个表单完成 `CREATE DATABASE` / `CREATE USER` / `GRANT`，支持只读、读写等权限模板与自定义授权项、字符集与排序规则选择；提交前可预览将执行的语句；用户部分留空则仅建库
- SQLite 无用户权限体系，该模块自动隐藏

### 界面与体验

- 三栏布局（对象树 / 工作区 / AI 面板），左右分栏宽度拖拽调整并记忆
- 亮 / 暗双主题，全量 CSS 令牌驱动，跟随切换
- AI 聊天记录、SQL 收藏、技能、工作台状态全部本地持久化，重启即恢复

![系统设置](assets/settings.png)

## 快速开始

### 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Go | ≥ 1.25 | 后端与构建 |
| Node.js | ≥ 20 | 前端构建 |
| Wails CLI | v2.15+ | `go install github.com/wailsapp/wails/v2/cmd/wails@latest` |
| WebView2 | — | Windows 10/11 系统自带；macOS 用 WKWebView、Linux 用 webkit2gtk，无需额外安装 |

### 从源码运行

```bash
git clone https://github.com/mooremok/echopendb.git
cd echopendb
wails doctor   # 检查环境
wails dev      # 开发模式（前端热更新）
wails build    # 出产物：build/bin/echopendb.exe（Windows 单文件，约 17MB）
```

### 首次使用

1. 左侧新建数据源（MySQL 连接信息或 SQLite 文件路径），测试连接后保存
2. （可选，用 AI 的前置条件）标题栏齿轮 → 系统设置 → AI 设置，任选一家供应商填入 API Key、选模型
3. 展开对象树浏览，双击表打开数据页签；在工作台写 SQL 执行；右键库 / 表「添加到对话」把结构交给 AI

## 数据存储与隐私

所有数据保存在本机，不联网上报任何信息。AI 对话仅在配置了供应商后直连对应 API。

| 位置 | 内容 | 说明 |
|---|---|---|
| `%APPDATA%\echopendb`（macOS/Linux：`~/.config/echopendb`） | `datasources.json` 数据源配置 | 密码加密存储 |
| 同上 | `secret.key` | 本机加解密密钥 |
| 同上 | `ai.json` | AI 供应商配置（API Key 加密） |
| 同上 | `chat.json` | AI 会话记录（多会话 + 上下文引用） |
| 同上 | `skills.json` | AI 技能提示词 |
| 同上 | `sqlfavs.json` | SQL 收藏 |
| 同上 | `workbench.json` | SQL 工作台状态 |
| 同上 | `client.log` | 前端异常日志（排查用） |
| WebView2 用户数据目录 | 主题、面板宽度等 UI 偏好（localStorage） | 丢弃无损失 |

程序**不向自身工作目录写入任何文件**，可绿色便携运行。配置写入均为「临时文件 + 原子替换」，断电不产生半截文件。

## 技术架构

- **Wails v2**：Go 方法直接绑定为前端可调用的 API，**不启动任何本地 HTTP 端口**（产品形态零监听；开发期 Vite dev server 固定用 37173 端口且只监听 127.0.0.1，未来新增本地服务一律从 30000–40000 段选取并在此登记）
- **SQLite 纯 Go 驱动**（`modernc.org/sqlite`，免 CGO）：Windows / macOS / Linux 三平台直接编译、可交叉编译，产物轻量
- MySQL 走 `go-sql-driver/mysql`、PostgreSQL 走 `jackc/pgx`；三方数据库在元数据层适配各自的系统表（MySQL `information_schema`、PG `pg_catalog`、SQLite `sqlite_master` 与 `PRAGMA`）
- **后端权威校验**：数据合法性（如消息角色、会话 ID、上下文引用）在后端保存时校验，前端只做防呆
- 前端 React 19 + antd v6，双主题由 CSS 令牌统一驱动；SQL 编辑器为 CodeMirror 6
- 配置目录遵循各系统标准位置（`os.UserConfigDir`），路径处理全部 `filepath`，无平台特定 API

### 目录结构

```
echopendb/
├── main.go / app.go          # Wails 入口与绑定层（前端可见的全部 API）
├── internal/
│   ├── datasource/           # 数据源配置、加密、连接
│   ├── meta/                 # 库/表/列/索引/外键元数据与 DDL 提取
│   ├── ddl/                  # 表设计器与建库建用户的 DDL 生成
│   ├── sqlrun/               # 多语句切分与执行
│   ├── sqlfav/               # SQL 收藏与库表引用解析/改写
│   └── ai/                   # AI 供应商、流式对话、技能、聊天与工作台状态存储
├── frontend/
│   └── src/
│       ├── App.tsx           # 三栏主布局
│       └── components/       # 对象树、工作台、AI 面板、表设计器等
├── assets/                   # README 用 logo 与截图
└── LICENSE                   # MIT
```

## 开发

```bash
go test ./...                    # 后端测试（存储迁移、DDL 生成、引用解析等）
cd frontend && npx tsc --noEmit  # 前端类型检查
```

**发版**：推送 `v*` 标签（如 `git tag v0.2.0 && git push origin v0.2.0`）即自动触发三平台构建并把产物发布到 [Releases](https://github.com/mooremok/echopendb/releases)（见 `.github/workflows/release.yml`）。

## Roadmap

- 更多数据库：MariaDB 等（按驱动接口抽象逐步接入）
- ER 图：外键关系可视化
- SQL 格式化、执行历史
- 数据导出（CSV / INSERT 语句）
- 多 SQL 标签页、连接池参数设置

## 许可证

[MIT](LICENSE) © 2026 mooremok
