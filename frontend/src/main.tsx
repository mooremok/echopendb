import React from 'react'
import {createRoot} from 'react-dom/client'
import {App as AntApp, ConfigProvider} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import '@ant-design/v5-patch-for-react-19'
import 'antd/dist/reset.css'
import './style.css'
import App from './App'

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
