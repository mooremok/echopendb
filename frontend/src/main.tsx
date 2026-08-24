import React from 'react'
import {createRoot} from 'react-dom/client'
import {ConfigProvider} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './style.css'
import App from './App'

const container = document.getElementById('root')!

const root = createRoot(container)

root.render(
    <React.StrictMode>
        <ConfigProvider locale={zhCN}>
            <App/>
        </ConfigProvider>
    </React.StrictMode>
)
