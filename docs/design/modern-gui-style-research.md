# 现代 GUI 风格与交互规范调研（2025–2026）

> 调研时间：2026-08。配套可交互演示：[modern-gui-demo.html](modern-gui-demo.html)（零依赖，双击打开）。
> 范围：桌面/Web 生产力工具（含 DB 客户端、IDE 类）的视觉风格与动效规范。

## 结论速览

- **高级感的构成**：低饱和中性灰阶（偏冷更「科技感」，偏暖更「友好」，本演示取暖灰）+ 三层背景分层 + 1px 半透明边框 + 单一强调色 + 小圆角（≤12px）+ 克制的阴影。
- **丝滑的构成**：操作 100ms 内可见反馈、动画可中断、零布局跳动（CLS）、弹出物从触发点长出来、键盘操作不播动画。
- **两大权威口径**：视觉看 Linear / Vercel Geist / shadcn 一系（事实标准），动效看 Material 3 / Fluent 2 / Apple HIG 的时长与缓动 token。

## 一、视觉风格

### 标杆产品的共同做法

| 产品 | 关键特征 |
|---|---|
| Linear | 近无彩色体系，LCH 色彩空间生成主题；深色底 Void `#08090A` / Carbon `#0F1011` / Nordic Gray `#222326`；全站唯一强调色 lavender `#5E6AD2`；圆角极小（4/6px）；Inter + Berkeley Mono |
| Vercel Geist | 纯黑白 + 100–1000 灰阶；特色是 shadow-as-border（多层阴影代替 1px 边框）；自带 Geist Sans/Mono |
| shadcn/ui（事实标准） | Neutral 基色 + OKLCH 语义变量；`--radius: 0.625rem`（10px）派生整组圆角；暗色底 oklch(0.145 0 0)（深灰非纯黑）、边框 white 10% |
| Raycast | 深色 chrome + macOS 原生阴影/blur，单签名强调色 |

共性：**2–3 层背景色**（canvas → 面板 → 卡片/弹层）、单一强调色、边框 1px 半透明、阴影极克制。

### 官方设计系统要点

- **Apple Liquid Glass**（WWDC25，iOS 26 / macOS Tahoe）：半透明玻璃材质只用于控件与导航层，内容区保持纯净——毛玻璃是功能性分层手段，不是装饰。
- **Material 3 Expressive**（I/O 2025）：35 个新形状、spring 物理动画、shape morphing；shape scale XS=4 / S=8 / M=12 / L=16 / XL=28dp。
- **Fluent 2**：间距 4px 基数；圆角默认 4px、大组件 8/12px。
- **IBM Carbon**：间距 01–13 = 2/4/8/12/16/24/32/40/48/64/80/96/160px；body 14px/20。

### 趋势判断

- **毛玻璃没死**，演变为功能性的「Glassmorphism 2.0」（被 Liquid Glass 推动复兴），但只适合悬浮层/导航，不适合数据密集主界面。
- **暗色模式规范**：深灰（`#0F1011` 一类）而非纯黑（纯黑光晕+阴影不可见）；层级靠表面逐层变亮（叠 5%–16% 白），不靠阴影；文本用 off-white；对比度 WCAG AA 4.5:1。
- **圆角取舍**：生产力工具偏小（Linear 4/6px、Fluent 4px），表达型产品偏大（M3 16/28dp）；桌面工具建议 ≤8–12px。
- **桌面开发者工具惯例**：UI 文本 Inter，数据/代码 JetBrains Mono（高 x-height 保证小字号可读）；表格紧凑行高、悬停整行高亮、数字右对齐；侧栏树形导航。

## 二、交互动效

### 时长与缓动 token

- **时长阶梯**（M3/Fluent 融合）：100ms（悬停/按压）/ 150ms（菜单/提示）/ 200ms（弹窗/通知）/ 300ms（大面板/页面）；M3 权威全表 short1-4=50–200ms、medium=250–400ms、long=450–600ms。
- **默认曲线**：M3 emphasized `cubic-bezier(0.2, 0, 0, 1)`（进场默认）；离场加速 `cubic-bezier(0.3, 0, 0.8, 0.15)`；iOS sheet 曲线 `cubic-bezier(0.32, 0.72, 0, 1)`。
- **Emil Kowalski 的选曲线决策树**：进场/离场 → ease-out 系；屏内移动 → ease-in-out；hover → 短促；默认 → ease-out。禁用裸 `ease`。
- **弹簧**：Motion 默认 stiffness 100 / damping 10 / mass 1；CSS 可用 `linear()` 函数把弹簧采样成纯 CSS 曲线（生成器：linear-easing-generator.netlify.app）。

### 组件配方

| 组件 | 规范 |
|---|---|
| 按钮按压 | `scale(0.96–0.98)` + 100ms；不能只靠 scale 表达状态，配颜色/阴影变化 |
| 下拉/右键菜单 | `transform-origin` 对齐触发点，从 `scale(.95)` + fade 进场 150–200ms；不要从 scale(0) 起 |
| 弹窗 | overlay 淡入(+背景模糊) + 内容 `translateY(8px)` + `scale(.96)` 200ms；**退场更轻更快**（约 130ms，ease-in） |
| 命令面板 | Ctrl/⌘K 唤起；子序列模糊匹配；↑↓ 导航、Enter 执行、Esc 关闭；键盘触发不播进场动画，内部导航高亮零过渡 |
| 通知 | ~4000ms 自动关；底部为默认位；堆叠收纳；悬停暂停计时（WCAG 2.2.1）；滑走/点击关闭 |
| 提示 | 显示延迟 300–500ms；组内后续即时；Esc 可关（WCAG 1.4.13 可关闭/可悬停/持久） |
| 标签页 | 单一共享滑块指示器，FLIP 到新位置，只动 translateX |
| 列表增删 | FLIP（Framer `layout` / 原生 View Transitions API，2025-10 起 Baseline）；可中断 |
| 拖拽 | 跟手 = 指针直接映射无过渡；松手落位/回弹由 spring 从当前位置接管 |
| 滚动 | 锚点 `scroll-behavior: smooth`；弹层内 `overscroll-behavior: contain` 防滚动链 |

### 性能与可访问性（硬性要求）

- 每帧 16ms 预算；**只动 transform / opacity / filter**，绝不动 width/height/top/left。
- `will-change` 是临时提示不是全局开关；GPU 图层 <10 个。
- `prefers-reduced-motion: reduce` 时全部动画近乎归零但保留最终状态。
- **频率门**（Emil Kowalski）：每天几百次的操作不动画；键盘发起的操作永不动画；偶尔用的功能才配 150–300ms 动效；首次上手/引导可以更表达。

## 三、演示页的落地 token

```css
/* 色彩（暗色默认，暖灰/mocha 基调；偏冷更科技感、偏暖更友好，按品牌调性选） */
--bg-canvas:#111010; --bg-panel:#191716; --bg-card:#201E1B;
--border:rgba(255,255,255,.08); --border-strong:rgba(255,255,255,.14);
--text-1:#ECEAE6; --text-2:#A3A09A; --text-3:#6F6B64;
--accent:#5B7CF5;  /* 全站唯一强调色 */
--ok:#3FB68B; --warn:#E0B455; --err:#E5655E;  /* 降饱和语义色 */
/* 亮色：底 #FAF9F7/#FFF（微暖），边框换 shadow-as-border 多层阴影 */

/* 字号阶梯 */  12(caption)/14(body)/16(title)/24(page)；数据列 13px mono
/* 间距 */ 4px 基数：2/4/8/12/16/24/32/48；紧凑行高 32–36px
/* 圆角 */ sm 6 / md 8 / lg 10 / xl 12（弹层）

/* 动效 */
--dur-1:100ms; --dur-2:150ms; --dur-3:200ms; --dur-4:300ms;
--ease-out:cubic-bezier(.2,0,0,1);      /* M3 emphasized */
--ease-in:cubic-bezier(.3,0,.8,.15);
--ease-spring:cubic-bezier(.34,1.56,.64,1); /* 仅小控件旋钮 */
```

## 来源

**视觉**：[Linear 重设计博客](https://linear.app/now/how-we-redesigned-the-linear-ui) · [Linear Brand](https://linear.app/brand) · [Vercel Geist](https://vercel.com/geist/introduction) · [shadcn Theming](https://ui.shadcn.com/docs/theming) · [Apple HIG Materials](https://developer.apple.com/design/human-interface-guidelines/materials) · [Apple Newsroom: Liquid Glass](https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/) · [M3 Expressive](https://m3.material.io/blog/building-with-m3-expressive) · [Fluent 2 Layout/Shapes](https://fluent2.microsoft.design/shapes) · [Carbon Spacing](https://carbondesignsystem.com/elements/spacing/overview/) · [M2 Dark Theme](https://m2.material.io/design/color/dark-theme.html) · [JetBrains Mono](https://www.jetbrains.com/lp/mono/) · [企业数据表 UX](https://www.pencilandpaper.io/articles/ux-pattern-analysis-enterprise-data-tables)

**动效**：[M3 Easing & Duration tokens](https://m3.material.io/styles/motion/easing-and-duration/tokens-specs) · [Fluent 2 Motion](https://fluent2.microsoft.design/motion) · [Apple HIG Motion](https://developer.apple.com/design/human-interface-guidelines/motion) · [WWDC18 流体界面](https://developer.apple.com/videos/play/wwdc2018/803/) · [Emil Kowalski 课程](https://animations.dev/) · [emilkowal.ski 文章](https://emilkowal.ski/ui/building-an-animation-course) · [Sonner](https://sonner.emilkowal.ski) · [Motion (Framer) Springs](https://motion.dev/docs/react-transitions) · [linear() 生成器](https://linear-easing-generator.netlify.app/) · [View Transitions Baseline](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available) · [web.dev RAIL](https://web.dev/articles/rail) · [WCAG 1.4.13](https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html) · [WCAG 2.2.1](https://www.w3.org/WAI/WCAG21/Understanding/timing-adjustable.html)
