import React from 'react'
import {createRoot} from 'react-dom/client'
import {App as AntApp, ConfigProvider} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import '@ant-design/v5-patch-for-react-19'
import 'antd/dist/reset.css'
import './style.css'
import App from './App'
import {writeClientLog} from './api'

// 未捕获异常落盘到 client.log，桌面端「无反应」类问题靠它排查
window.addEventListener('error', e => {
    void writeClientLog(`未捕获异常 ${e.message} @${e.filename}:${e.lineno}:${e.colno}`)
})
window.addEventListener('unhandledrejection', e => {
    void writeClientLog(`未处理的 Promise 拒绝 ${String(e.reason)}`)
})

const container = document.getElementById('root')!

const root = createRoot(container)

root.render(
    <React.StrictMode>
        <ConfigProvider locale={zhCN}>
            <AntApp>
                <App/>
            </AntApp>
        </ConfigProvider>
    </React.StrictMode>
)
