import {useEffect, useRef, useState} from 'react'
import type {ReactNode} from 'react'
import {Alert, App as AntApp, Button, Empty, Input, Select, Spin, Tooltip, Typography} from 'antd'
import {ClearOutlined, ArrowUpOutlined, RobotOutlined, RightOutlined, StopOutlined, SettingOutlined} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {api, errMsg, ai, EventsOn, AiSettings, AiSkill} from '../api'
import AiSettingsModal, {MODEL_OPTIONS, PROVIDER_OPTIONS} from './AiSettingsModal'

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

    const hasKey = settings !== null && settings.hasKey
    const ready = hasKey && settings.model !== ''
    // 面板上直接切换渠道/模型：立即落盘（Key 传空沿用已保存的），下次启动自动带出
    async function applyPick(patch: {provider?: string, model?: string}) {
        if (!settings) return
        const next = {...settings, ...patch}
        try {
            await api.saveAiSettings(new AiSettings({
                provider: next.provider, model: next.model, thinking: next.thinking,
            }), '')
            setSettings(next)
        } catch (e) {
            message.error(errMsg(e))
        }
    }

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
                    ) : hasKey ? (
                        <Empty style={{marginTop: 96}} description="在下方选择模型后即可开始对话"/>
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
            <div style={{padding: 12, borderTop: '1px solid var(--hairline)', background: 'var(--chrome-bg)'}}>
                <div className="ai-composer">
                    <Input.TextArea
                        variant="borderless"
                        value={input}
                        onChange={e => setInput(e.target.value)}
                        autoSize={{minRows: 3, maxRows: 12}}
                        style={{padding: '8px 10px 2px'}}
                        placeholder={hasKey ? '输入问题，Enter 发送，Shift+Enter 换行' : '未配置 API Key，点右上角齿轮完成配置'}
                        disabled={!hasKey}
                        onPressEnter={e => {
                            if ((e.nativeEvent as KeyboardEvent).isComposing) return // 输入法组词中的回车不发送
                            if (e.shiftKey) return
                            e.preventDefault()
                            void send()
                        }}
                    />
                    <div style={{display: 'flex', alignItems: 'center', gap: 2, padding: '2px 6px 6px 8px'}}>
                        <Select
                            size="small"
                            variant="borderless"
                            style={{width: 96}}
                            value={settings?.provider || 'deepseek'}
                            options={PROVIDER_OPTIONS}
                            disabled={!hasKey}
                            onChange={p => void applyPick({provider: p})}
                        />
                        <Select
                            size="small"
                            variant="borderless"
                            showSearch
                            style={{minWidth: 150, maxWidth: 220, flex: 'none'}}
                            placeholder="选择模型"
                            value={settings?.model || undefined}
                            options={[...new Set([settings?.model, ...MODEL_OPTIONS].filter(Boolean))].map(m => ({value: m, label: m}))}
                            disabled={!hasKey}
                            onChange={m => void applyPick({model: m})}
                        />
                        <div style={{flex: 1}}/>
                        {streaming ? (
                            <Tooltip title="停止">
                                <Button danger type="primary" icon={<StopOutlined/>} onClick={stop}/>
                            </Tooltip>
                        ) : (
                            <Tooltip title={ready ? '发送' : '请先选择模型'}>
                                <Button type="primary" icon={<ArrowUpOutlined/>}
                                        disabled={!ready || !input.trim()} onClick={() => void send()}/>
                            </Tooltip>
                        )}
                    </div>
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
            {/* DeepSeek 先思考后正文：正文开始到达即视思考结束（菊花停、文案定格为思考过程） */}
            {m.reasoning && <ReasoningBlock text={m.reasoning} active={streaming && m.content === ''}/>}
            {m.content !== '' && <Markdown text={m.content}/>}
            {streaming && m.content === '' && !m.reasoning && <Spin size="small" style={{margin: '4px 0'}}/>}
            {m.error && <Alert type="error" showIcon message={m.error} style={{marginTop: 4}}/>}
        </div>
    )
}

// 大脑图标（antd 图标库没有 brain，用 lucide 风格的线条 SVG，与现有图标语言一致）
function BrainIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/>
            <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/>
            <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>
        </svg>
    )
}

// 走马灯行：句子优先（终止符收尾即成句），长句攒够 24 字也上屏——
// 两种「攒够」机制并用，刷新节奏完全跟随流式响应速度
function tickerLine(text: string): string {
    const parts = text.split(/(?<=[。！？!?；;\n])/).map(s => s.trim()).filter(Boolean)
    if (parts.length === 0) return ''
    const last = parts[parts.length - 1]
    if (/[。！？!?；;\n]/.test(last.slice(-1)) || last.length >= 24) return last
    return parts.length > 1 ? parts[parts.length - 2] : ''
}

interface TickLine {
    id: number
    text: string
}

// 思考展示（仿 ZCode）：收起态 = caret + 大脑 + 标题（思考中…/思考过程）+ 单行滚动刷新的
// 思考摘要 + 菊花；展开态 = 完整思考文本（思考中时随流式追加并贴底，即逐字打印）。
// 推理结束：菊花消失、走马灯清空、标题换成「思考过程」。
function ReasoningBlock({text, active}: {text: string, active: boolean}) {
    const [open, setOpen] = useState(false)
    const [ticks, setTicks] = useState<TickLine[]>([])
    const tickSeq = useRef(0)
    const bodyRef = useRef<HTMLDivElement>(null)
    const line = active ? tickerLine(text) : ''

    // 走马灯换行：保留上一条做退场动画，最多两条（新进旧出交叉，绝对定位零布局跳动）
    useEffect(() => {
        if (!active) {
            setTicks([])
            return
        }
        setTicks(prev => prev.length > 0 && prev[prev.length - 1].text === line
            ? prev
            : [...prev, {id: ++tickSeq.current, text: line}].filter(t => t.text !== '').slice(-2))
    }, [line, active])

    // 思考中展开时内容随流式贴底（内容区自带滚动）
    useEffect(() => {
        if (open && active) {
            const el = bodyRef.current
            if (el) el.scrollTop = el.scrollHeight
        }
    }, [text, open, active])

    return (
        <div className="rs-block">
            <button type="button" className="rs-head" onClick={() => setOpen(o => !o)}>
                <RightOutlined className={open ? 'rs-caret rs-caret-open' : 'rs-caret'}/>
                <span className="rs-brain"><BrainIcon/></span>
                <span className="rs-label">{active ? '思考中…' : '思考过程'}</span>
            </button>
            {!open && active && (
                <>
                    <div className="rs-ticker">
                        {ticks.map((t, i) => (
                            <div key={t.id}
                                 className={i === ticks.length - 1 ? 'rs-line rs-line-in' : 'rs-line rs-line-out'}>
                                {t.text}
                            </div>
                        ))}
                    </div>
                    <Spin size="small" className="rs-spin"/>
                </>
            )}
            {open && (
                <div ref={bodyRef} className="rs-body">{text}</div>
            )}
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
