import {useState} from 'react'
import {Typography} from 'antd'
import AiSettingsView from './AiSettingsView'
import FavSqlView from './FavSqlView'

// 系统设置（中心页签）：左侧分区导航，右侧是该分区内容。目前有 AI 设置和
// SQL 收藏，后续新增分区在 SECTIONS 里加一行（内容组件自带的左侧列表就嵌在分区内容里）。
const SECTIONS = [
    {key: 'ai', label: 'AI 设置', render: () => <AiSettingsView/>},
    {key: 'sqlfav', label: 'SQL 收藏', render: () => <FavSqlView/>},
]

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
