# 需求
开发一套db管理GUI工具，优先支持mysql sqlite数据库的管理
1、添加数据库
2、数据库遍历
3、表管理
4、支持sql以及界面快捷操作
5、支持ai协助，引入ai能力实现两种模式：1、生成直接可用的sql语句；2、ai直接操作数据库
6、库与用户管理（mysql）：一个表单完成建库、创建用户并授权（支持只读/读写等有限权限模板），替代手写多条 sql 的操作方式

# 可参考的开源项目

项目目录：D:\projects\Chat2DB
不是复刻该项目也不能复刻该项目，而是有些功能可参考它的
1、UI风格
2、数据库、表的操作

# 技术架构
- 后端：Go，轻量
- 桌面框架：Wails v2，前端渲染使用各系统自带 WebView（Windows: WebView2，macOS: WKWebView，Linux: webkit2gtk），不打包浏览器内核（规避 Electron 体积 150MB+、内存 300MB+ 的问题），各平台产物轻量（约 10MB 量级：Windows 单 exe、macOS dmg、Linux 二进制）
- 前端：React + Ant Design，UI 风格参考 Chat2DB
- Go 后端逻辑通过 wails Bind 直接暴露给前端调用，无需本地 HTTP 服务
- 跨平台（开源前提）：目标平台 Windows / macOS / Linux，三平台从第一天起保证可构建。Go 侧不引入平台特定依赖，SQLite 用纯 Go 驱动（免 CGO）便于交叉编译，配置/数据目录使用各系统标准位置；开源后通过 CI 出三平台产物
- 端口策略：产品形态不启任何本地端口服务（前后端通过 wails Bind 直连）；开发调试期的 dev server 固定绑定冷门端口且只监听 127.0.0.1（前端 Vite 用 37173），未来如需本地辅助服务一律从 30000–40000 段选取，并在本 readme 登记，避免与本地其他服务冲突
