import React from 'react'
import {createRoot} from 'react-dom/client'
import {App as AntApp, ConfigProvider, Empty} from 'antd'
import type {ThemeConfig} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './style.css'
import App from './App'
import {writeClientLog} from './api'

// 未捕获异常落盘到 client.log，桌面端「无反应/白屏」类问题靠它排查
window.addEventListener('error', e => {
    void writeClientLog(`未捕获异常 ${e.message} @${e.filename}:${e.lineno}:${e.colno} stack=${e.error?.stack ?? ''}`)
})
window.addEventListener('unhandledrejection', e => {
    void writeClientLog(`未处理的 Promise 拒绝 ${String(e.reason)}`)
})

// 桌面应用主题：13px 密度、克制的靛蓝主色、发丝线边框、无彩色按钮阴影、快动效。
// 取值与 style.css 里的 CSS 变量（--primary / --hairline 等）同源，改一处记得同步另一处。
const deskTheme: ThemeConfig = {
    token: {
        colorPrimary: '#3574f0',
        colorInfo: '#3574f0',
        colorLink: '#3574f0',
        colorText: '#24292e',
        colorTextSecondary: '#5a6068',
        colorBorder: '#d4d7dd',
        colorBorderSecondary: '#e8eaee',
        colorBgLayout: '#f6f7f9',
        fontSize: 13,
        borderRadius: 5,
        fontFamily: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
        controlOutline: 'rgba(53, 116, 240, 0.10)',
        // 弹层阴影收轻 + 一圈发丝线描边，替代网页感的大阴影
        boxShadowSecondary: '0 6px 16px rgba(31, 35, 41, 0.08), 0 0 0 1px rgba(31, 35, 41, 0.06)',
        motionDurationMid: '0.15s',
        motionDurationSlow: '0.2s',
    },
    components: {
        Layout: {siderBg: '#f6f7f9', headerBg: '#f6f7f9', bodyBg: '#f6f7f9'},
        Menu: {
            itemHeight: 30,
            itemMarginInline: 6,
            itemBorderRadius: 5,
            itemSelectedBg: 'rgba(53, 116, 240, 0.10)',
            itemSelectedColor: '#24292e',
        },
        Table: {
            headerBg: '#f7f8fa',
            headerColor: '#5a6068',
            headerSplitColor: 'transparent',
            borderColor: '#ececf0',
            rowHoverBg: '#f5f7fb',
            cellPaddingBlockSM: 5,
            cellPaddingInlineSM: 10,
        },
        Tree: {
            titleHeight: 24,
            nodeHoverBg: 'rgba(31, 35, 41, 0.05)',
            nodeSelectedBg: 'rgba(53, 116, 240, 0.12)',
            directoryNodeSelectedBg: 'rgba(53, 116, 240, 0.12)',
            directoryNodeSelectedColor: '#24292e',
        },
        Button: {fontWeight: 500, primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none'},
        Modal: {titleFontSize: 14},
    },
}

const container = document.getElementById('root')!

const root = createRoot(container)

root.render(
    <React.StrictMode>
        <ConfigProvider
            locale={zhCN}
            theme={deskTheme}
            // 空状态一律用简笔样式，去掉默认的大插画（网页感重）
            renderEmpty={() => <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
        >
            <AntApp>
                <App/>
            </AntApp>
        </ConfigProvider>
    </React.StrictMode>
)
