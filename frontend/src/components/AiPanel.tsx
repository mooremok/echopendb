import {useEffect, useRef, useState} from 'react'
import type {ReactNode} from 'react'
import {Alert, App as AntApp, Button, Empty, Input, Select, Spin, Tooltip, Typography} from 'antd'
import {ClearOutlined, RobotOutlined, SendOutlined, SettingOutlined, StopOutlined} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {api, errMsg, ai, EventsOn, AiSettings, AiSkill} from '../api'
import AiSettingsModal from './AiSettingsModal'

// AI 面板的表上下文：跟随当前活跃页签（表页签带表名，SQL 工作台只带数据源/库）
export interface AiTarget {
    dsId: string
    dbName: string
    tableName: string | null
    mysql: boolean
}

interface ChatMsg {
    id: string
    role: 'user' | 'assistant'
    content: string
    reasoning?: string
    error?: string
}

// Go 侧 ai:chunk 事件的负载
interface AiChunk {
    cid: string
    reasoning?: string
    delta?: string
    done: boolean
    error?: string
}

export default function AiPanel({target}: {target: AiTarget | null}) {
    const {message} = AntApp.useApp()
    const [settings, setSettings] = useState<AiSettings | null>(null)
    const [skills, setSkills] = useState<AiSkill[]>([])
    const [settingsOpen, setSettingsOpen] = useState(false)
    const [selected, setSelected] = useState<string[]>([])
    const [tableOpts, setTableOpts] = useState<{value: string, label: string}[]>([])
    const [msgs, setMsgs] = useState<ChatMsg[]>([])
    const [input, setInput] = useState('')
    const [streaming, setStreaming] = useState(false)
    const cidRef = useRef('')
    const assistantIdRef = useRef('')
    const ddlCache = useRef(new Map<string, string>())
    const listRef = useRef<HTMLDivElement>(null)

    const refresh = () => {
        api.getAiSettings().then(setSettings).catch(e => message.error(errMsg(e)))
        api.listSkills().then(setSkills).catch(e => message.error(errMsg(e)))
    }

    // 流式增量按 cid 路由到本轮的助手消息
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        return EventsOn('ai:chunk', (ch: AiChunk) => {
            if (ch.cid !== cidRef.current) return
            setMsgs(prev => prev.map(m => m.id !== assistantIdRef.current ? m : {
                ...m,
                content: m.content + (ch.delta ?? ''),
                reasoning: (m.reasoning ?? '') + (ch.reasoning ?? ''),
                error: ch.error ?? m.error,
            }))
            if (ch.done) setStreaming(false)
        })
    }, [])

    // 表候选跟随数据源/库；切走后选中项里不在新库的自动清掉
    useEffect(() => {
        if (!target) return
        let alive = true
        api.listTables(target.dsId, target.dbName).then(ts => {
            if (!alive) return
            setTableOpts(ts.map(t => ({
                value: t.name,
                label: t.name + (t.type === 'view' ? '（视图）' : ''),
            })))
            setSelected(prev => prev.filter(n => ts.some(t => t.name === n)))
        }).catch(() => {
            if (alive) setTableOpts([])
        })
        return () => {
            alive = false
        }
    }, [target?.dsId, target?.dbName])

    // 当前活跃的表自动加入上下文（已在选择里则不动，保留用户手选的其他表）
    useEffect(() => {
        if (target?.tableName) {
            setSelected(prev => prev.includes(target.tableName!) ? prev : [target.tableName!, ...prev])
        }
    }, [target?.tableName])

    // 新内容贴底
    useEffect(() => {
        const el = listRef.current
        if (el) el.scrollTop = el.scrollHeight
    }, [msgs])

    async function send() {
        const text = input.trim()
        if (!text || streaming) return
        if (!settings?.hasKey || !settings.model) {
            message.warning('先在 AI 设置里配置 API Key 和模型')
            setSettingsOpen(true)
            return
        }
        const aid = crypto.randomUUID()
        setMsgs(prev => [...prev,
            {id: crypto.randomUUID(), role: 'user', content: text},
            {id: aid, role: 'assistant', content: ''},
        ])
        setInput('')

        // 系统提示：角色 + 方言 + 选中表的 DDL + 技能
        const parts: string[] = [
            '你是 EchoOpenDB（数据库管理工具）内置的 AI 助手。',
            target ? `用户正在管理 ${target.mysql ? 'MySQL' : 'SQLite'} 数据库，写 SQL 必须符合该方言。` : '',
            '用简体中文回答，输出 Markdown；SQL 语句放在 ```sql 代码块里。',
        ]
        if (target && selected.length > 0) {
            const ddls: string[] = []
            for (const t of selected) {
                const key = `${target.dsId}/${target.dbName}/${t}`
                let d = ddlCache.current.get(key)
                if (d === undefined) {
                    try {
                        d = await api.getTableDDL(target.dsId, target.dbName, t)
                        ddlCache.current.set(key, d)
                    } catch {
                        d = '' // 单表 DDL 拿不到就跳过，不阻塞对话
                    }
                }
                if (d) ddls.push(`-- 表 ${target.dbName}.${t}\n${d}`)
            }
            if (ddls.length) parts.push('## 参考表结构（用户选中）\n```sql\n' + ddls.join('\n\n') + '\n```')
        }
        if (skills.length > 0) {
            parts.push('## 技能（用户自定义提示词）\n' + skills.map(s => `### ${s.name}\n${s.content}`).join('\n\n'))
        }
        const history = msgs.filter(m => !m.error && m.content !== '')
            .map(m => new ai.Message({role: m.role, content: m.content}))
        const payload = [
            new ai.Message({role: 'system', content: parts.filter(Boolean).join('\n\n')}),
            ...history,
            new ai.Message({role: 'user', content: text}),
        ]

        const cid = crypto.randomUUID()
        cidRef.current = cid
        assistantIdRef.current = aid
        setStreaming(true)
        try {
            await api.aiChat(cid, payload)
        } catch (e) {
            setMsgs(prev => prev.map(m => m.id === aid ? {...m, error: errMsg(e)} : m))
            setStreaming(false)
        }
    }

    function stop() {
        const cid = cidRef.current
        setStreaming(false)
        if (cid) void api.aiStop(cid).catch(() => {
        })
    }

    function clearChat() {
        if (streaming) stop()
        setMsgs([])
        ddlCache.current.clear()
    }

    const ready = settings !== null && settings.hasKey && settings.model !== ''

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden'}}>
            <div style={{padding: '12px 12px 8px', display: 'flex', alignItems: 'center', gap: 8}}>
                <RobotOutlined style={{color: 'var(--primary)'}}/>
                <Typography.Text strong style={{flex: 1}}>AI 助手</Typography.Text>
                <Tooltip title="清空对话">
                    <Button size="small" type="text" icon={<ClearOutlined/>} onClick={clearChat}
                            disabled={msgs.length === 0 && !streaming}/>
                </Tooltip>
                <Tooltip title="AI 设置与技能">
                    <Button size="small" type="text" icon={<SettingOutlined/>} onClick={() => setSettingsOpen(true)}/>
                </Tooltip>
            </div>
            <div style={{padding: '0 12px 8px'}}>
                <Select
                    mode="multiple"
                    showSearch
                    style={{width: '100%'}}
                    placeholder={target ? '选择表，DDL 将自动注入' : '暂无数据源'}
                    value={selected}
                    onChange={setSelected}
                    options={tableOpts}
                    optionFilterProp="label"
                    maxTagCount="responsive"
                    disabled={!target}
                />
                {target && (
                    <Typography.Text type="secondary" style={{fontSize: 12}}>
                        上下文：{target.dbName || '（未选库）'} · {target.mysql ? 'MySQL' : 'SQLite'}
                    </Typography.Text>
                )}
            </div>
            <div ref={listRef} style={{flex: 1, overflowY: 'auto', padding: '0 12px', minHeight: 0}}>
                {msgs.length === 0 ? (
                    ready ? (
                        <Empty style={{marginTop: 96}} description="问点什么，比如：这几张表怎么关联查询？"/>
                    ) : (
                        <div style={{marginTop: 96, textAlign: 'center'}}>
                            <Typography.Paragraph type="secondary">
                                先配置 DeepSeek API Key 才能对话（Key 本地加密存储）
                            </Typography.Paragraph>
                            <Button type="primary" icon={<SettingOutlined/>} onClick={() => setSettingsOpen(true)}>
                                打开 AI 设置
                            </Button>
                        </div>
                    )
                ) : (
                    msgs.map(m => <MsgView key={m.id} m={m} streaming={streaming && m.id === assistantIdRef.current}/>)
                )}
            </div>
            <div style={{padding: 8, borderTop: '1px solid var(--hairline)', background: 'var(--chrome-bg)'}}>
                <Input.TextArea
                    value={input}
                    onChange={e => setInput(e.target.value)}
                    autoSize={{minRows: 1, maxRows: 6}}
                    placeholder={ready ? '输入问题，Enter 发送，Shift+Enter 换行' : '未配置 API Key'}
                    disabled={!ready}
                    onPressEnter={e => {
                        if ((e.nativeEvent as KeyboardEvent).isComposing) return // 输入法组词中的回车不发送
                        if (e.shiftKey) return
                        e.preventDefault()
                        void send()
                    }}
                />
                <div style={{display: 'flex', justifyContent: 'flex-end', marginTop: 6}}>
                    {streaming ? (
                        <Button danger icon={<StopOutlined/>} onClick={stop}>停止</Button>
                    ) : (
                        <Button type="primary" icon={<SendOutlined/>} disabled={!input.trim() || !ready}
                                onClick={() => void send()}>
                            发送
                        </Button>
                    )}
                </div>
            </div>
            <AiSettingsModal
                open={settingsOpen}
                onClose={() => {
                    setSettingsOpen(false)
                    refresh()
                }}
            />
        </div>
    )
}

function MsgView({m, streaming}: {m: ChatMsg, streaming: boolean}) {
    if (m.role === 'user') {
        return (
            <div style={{display: 'flex', justifyContent: 'flex-end', margin: '8px 0'}}>
                <div className="ai-bubble-user">{m.content}</div>
            </div>
        )
    }
    return (
        <div style={{margin: '8px 0'}}>
            {m.reasoning && (
                <details className="ai-reasoning">
                    <summary>思考过程</summary>
                    <div className="ai-reasoning-body">{m.reasoning}</div>
                </details>
            )}
            {m.content !== '' && <Markdown text={m.content}/>}
            {streaming && m.content === '' && !m.reasoning && <Spin size="small" style={{margin: '4px 0'}}/>}
            {m.error && <Alert type="error" showIcon message={m.error} style={{marginTop: 4}}/>}
        </div>
    )
}

// AI 输出的 Markdown 渲染；代码块带复制按钮（SQL 复制是高频动作）
function Markdown({text}: {text: string}) {
    return (
        <div className="ai-md">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{pre: PreBlock}}>
                {text}
            </ReactMarkdown>
        </div>
    )
}

function PreBlock({children}: {children?: ReactNode}) {
    const ref = useRef<HTMLPreElement>(null)
    const [copied, setCopied] = useState(false)
    return (
        <div className="ai-pre">
            <button
                className="ai-copy"
                onClick={() => {
                    void navigator.clipboard.writeText(ref.current?.innerText ?? '').then(() => {
                        setCopied(true)
                        setTimeout(() => setCopied(false), 1500)
                    })
                }}
            >{copied ? '已复制' : '复制'}</button>
            <pre ref={ref}>{children}</pre>
        </div>
    )
}
