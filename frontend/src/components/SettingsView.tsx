import {useState} from 'react'
import {Button, Typography} from 'antd'
import {GithubOutlined} from '@ant-design/icons'
import {BrowserOpenURL} from '../api'
import AiSettingsView from './AiSettingsView'
import FavSqlView from './FavSqlView'

export const APP_VERSION = '0.12'
export const REPO_URL = 'https://github.com/mooremok/echopendb'

// 系统设置（中心页签）：左侧分区导航，右侧是该分区内容。目前有 AI 设置、
// SQL 收藏和关于，后续新增分区在 SECTIONS 里加一行（内容组件自带的左侧列表就嵌在分区内容里）。
const SECTIONS = [
    {key: 'ai', label: 'AI 设置', render: () => <AiSettingsView/>},
    {key: 'sqlfav', label: 'SQL 收藏', render: () => <FavSqlView/>},
    {key: 'about', label: '关于 EchoPenDB', render: () => <AboutView/>},
]

// 关于页：logo + 版本 + 仓库链接（点击用系统默认浏览器打开）
function AboutView() {
    const openRepo = () => {
        try {
            BrowserOpenURL(REPO_URL)
        } catch {
            window.open(REPO_URL, '_blank') // 浏览器直开无 wails 桥时的兜底
        }
    }
    return (
        <div style={{height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24}}>
            <img src="/echopendb-logo.svg" alt="EchoPenDB" style={{width: 320, maxWidth: '80%'}}/>
            <Typography.Text type="secondary">开源跨平台数据库管理工具 —— MySQL / PostgreSQL / SQLite，内置 AI 助手</Typography.Text>
            <Typography.Text type="secondary">版本 v{APP_VERSION}</Typography.Text>
            <Button type="text" icon={<GithubOutlined/>} onClick={openRepo}
                    style={{fontSize: 14}}>
                {REPO_URL}
            </Button>
        </div>
    )
}

export default function SettingsView() {
    const [sec, setSec] = useState('ai')
    return (
        <div style={{height: '100%', display: 'flex', overflow: 'hidden'}}>
            <aside className="ai-prv-list">
                <Typography.Text type="secondary" style={{fontSize: 12, padding: '4px 10px 8px'}}>设置</Typography.Text>
                {SECTIONS.map(s => (
                    <button key={s.key} type="button"
                            className={'ai-prv' + (s.key === sec ? ' ai-prv-on' : '')}
                            onClick={() => setSec(s.key)}>
                        <span className="ai-prv-name">{s.label}</span>
                    </button>
                ))}
            </aside>
            <div style={{flex: 1, minWidth: 0, overflow: 'hidden'}}>
                {SECTIONS.find(s => s.key === sec)?.render()}
            </div>
        </div>
    )
}
