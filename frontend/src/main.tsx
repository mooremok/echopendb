import React from 'react'
import {createRoot} from 'react-dom/client'
import {App as AntApp, ConfigProvider, Empty, theme} from 'antd'
import type {ThemeConfig} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './style.css'
import App from './App'
import {ThemeProvider, useTheme} from './theme'
import {writeClientLog} from './api'

// 未捕获异常落盘到 client.log，桌面端「无反应/白屏」类问题靠它排查
window.addEventListener('error', e => {
    void writeClientLog(`未捕获异常 ${e.message} @${e.filename}:${e.lineno}:${e.colno} stack=${e.error?.stack ?? ''}`)
})
window.addEventListener('unhandledrejection', e => {
    void writeClientLog(`未处理的 Promise 拒绝 ${String(e.reason)}`)
})
// 启动标记：日志里出现这行 = 窗口加载的是本构建；排查「窗口跑旧代码」一锤定音（发布时随版本改）
void writeClientLog('[app] 前端已加载 build=2026-08-25-1')

// 桌面应用主题：13px 密度、发丝线边框、无彩色按钮阴影、快动效。
// 色板与 style.css 的设计令牌同源，改一处记得同步另一处。
// 暗色强调色为纯白（不同透明度分层，见 style.css），antd 主色随之纯白，
// 主按钮/选中日历格等实底部件的文字换墨色（colorTextLightSolid）。
// 暗色用 darkAlgorithm 派生，关键表面色显式覆盖为令牌值，保证与 CSS 变量严格一致。
const FONT_UI = "'Inter', 'Segoe UI Variable Text', -apple-system, 'Segoe UI', BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif"

const surface = {
    dark: {
        accent: '#FFFFFF',
        textOnAccent: '#161616',
        text: '#FFFFFF', text2: '#A3A09A', text3: '#6F6B64',
        border: 'rgba(255, 255, 255, 0.14)', border2: 'rgba(255, 255, 255, 0.08)',
        layout: '#161616', container: '#201E1B', elevated: '#2b2b2b',
        controlOutline: 'rgba(255, 255, 255, 0.20)',
        boxShadowSecondary: '0 0 0 1px rgba(255, 255, 255, 0.08), 0 8px 28px rgba(0, 0, 0, 0.45)',
        tableHeaderBg: '#171513', tableHeaderColor: '#A3A09A', tableBorder: 'rgba(255, 255, 255, 0.06)',
        rowHoverBg: 'rgba(255, 255, 255, 0.05)',
        treeHoverBg: 'rgba(255, 255, 255, 0.05)', treeSelectedBg: '#414141',
        menuSelectedBg: 'rgba(255, 255, 255, 0.14)',
        // Tooltip 是反色部件：不能用白色主色派生（会变成白底墨字的浅泡），
        // 选中面档位的深灰底 + 白字，比弹层再亮一档、浮在最上层
        tipBg: '#414141', tipText: '#FFFFFF',
    },
    light: {
        accent: '#5B7CF5',
        textOnAccent: '#FFFFFF',
        text: '#1B1A17', text2: '#5A5751', text3: '#8E8A83',
        border: 'rgba(0, 0, 0, 0.16)', border2: 'rgba(0, 0, 0, 0.09)',
        layout: '#FAF9F7', container: '#FFFFFF', elevated: '#FFFFFF',
        controlOutline: 'rgba(91, 124, 245, 0.10)',
        boxShadowSecondary: '0 0 0 1px rgba(0, 0, 0, 0.07), 0 10px 32px rgba(0, 0, 0, 0.14)',
        tableHeaderBg: '#F5F3EF', tableHeaderColor: '#5A5751', tableBorder: 'rgba(0, 0, 0, 0.06)',
        rowHoverBg: 'rgba(0, 0, 0, 0.035)',
        treeHoverBg: 'rgba(0, 0, 0, 0.045)', treeSelectedBg: 'rgba(91, 124, 245, 0.12)',
        menuSelectedBg: 'rgba(91, 124, 245, 0.10)',
        // 亮色 Tooltip 维持 antd 默认（深底白字），显式写出来与暗色对称
        tipBg: 'rgba(0, 0, 0, 0.85)', tipText: '#FFFFFF',
    },
}

function deskTheme(mode: 'dark' | 'light'): ThemeConfig {
    const s = surface[mode]
    return {
        algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
            colorPrimary: s.accent,
            colorInfo: s.accent,
            colorLink: s.accent,
            colorTextLightSolid: s.textOnAccent, // 实底部件文字：白主色上必须用墨色
            colorSuccess: '#3FB68B',
            colorWarning: '#E0B455',
            colorError: '#E5655E',
            colorText: s.text,
            colorTextSecondary: s.text2,
            colorTextTertiary: s.text3,
            colorBorder: s.border,
            colorBorderSecondary: s.border2,
            colorBgLayout: s.layout,
            colorBgContainer: s.container,
            // 弹层（下拉/日期面板/Tooltip）暗色下比模态窗亮一档：同色会贴在一起分不出层次
            colorBgElevated: s.elevated,
            fontSize: 13,
            borderRadius: 6,
            fontFamily: FONT_UI,
            controlOutline: s.controlOutline,
            // 弹层阴影收轻 + 一圈发丝线描边，替代网页感的大阴影
            boxShadowSecondary: s.boxShadowSecondary,
            // 动效四档里的快两档：菜单 150ms、弹窗 200ms（规范时长阶梯）
            motionDurationMid: '0.15s',
            motionDurationSlow: '0.2s',
        },
        components: {
            Layout: {headerBg: s.layout, bodyBg: s.layout},
            Menu: {
                itemHeight: 30,
                itemMarginInline: 6,
                itemBorderRadius: 6,
                itemSelectedBg: s.menuSelectedBg,
                itemSelectedColor: s.text,
            },
            Table: {
                headerBg: s.tableHeaderBg,
                headerColor: s.tableHeaderColor,
                headerSplitColor: 'transparent',
                borderColor: s.tableBorder,
                rowHoverBg: s.rowHoverBg,
                cellPaddingBlockSM: 5,
                cellPaddingInlineSM: 10,
            },
            Tree: {
                titleHeight: 24,
                nodeHoverBg: s.treeHoverBg,
                nodeSelectedBg: s.treeSelectedBg,
                directoryNodeSelectedBg: s.treeSelectedBg,
                directoryNodeSelectedColor: s.text,
            },
            Button: {fontWeight: 500, primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none'},
            Modal: {titleFontSize: 14, contentBg: s.container}, // 模态窗钉在容器色，弹层（elevated）在其上才分得出层次
            // Tooltip 底色/文字默认从主色派生（暗色=白主色 → 白底墨字浅泡），组件级钉死
            Tooltip: {colorBgSpotlight: s.tipBg, colorTextLightSolid: s.tipText},
        },
    }
}

// ConfigProvider 主题跟随 ThemeProvider 的模式切换；通知 4 秒自动关（规范时长）+ 最多 4 条
function ThemedApp() {
    const {mode} = useTheme()
    return (
        <ConfigProvider
            locale={zhCN}
            theme={deskTheme(mode)}
            // 空状态一律用简笔样式，去掉默认的大插画（网页感重）
            renderEmpty={() => <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
        >
            <AntApp message={{duration: 4, maxCount: 4}}>
                <App/>
            </AntApp>
        </ConfigProvider>
    )
}

const container = document.getElementById('root')!

const root = createRoot(container)

root.render(
    <React.StrictMode>
        <ThemeProvider>
            <ThemedApp/>
        </ThemeProvider>
    </React.StrictMode>
)
