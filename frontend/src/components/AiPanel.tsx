import {isValidElement, useEffect, useRef, useState} from 'react'
import type {ReactNode} from 'react'
import {Alert, App as AntApp, Button, Empty, Input, Select, Spin, Tooltip, Typography} from 'antd'
import {ClearOutlined, ArrowUpOutlined, RightOutlined} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {api, errMsg, ai, EventsOn, AiConfig, AiSkill} from '../api'

// AI 面板的表上下文：跟随当前活跃页签（表页签带表名，SQL 工作台只带数据源/库）
export interface AiTarget {
    dsId: string
    dsName: string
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

export default function AiPanel({target, onRunSQL}: {
    target: AiTarget | null
    onRunSQL?: (sql: string) => void
}) {
    const {message, modal} = AntApp.useApp()
    const [cfg, setCfg] = useState<AiConfig | null>(null)
    const [skills, setSkills] = useState<AiSkill[]>([])
    const [selected, setSelected] = useState<string[]>([])
    const [tableOpts, setTableOpts] = useState<{value: string, label: string}[]>([])
    const [msgs, setMsgs] = useState<ChatMsg[]>([])
    const [input, setInput] = useState('')
    const [streaming, setStreaming] = useState(false)
    const cidRef = useRef('')
    const assistantIdRef = useRef('')
    const chatLoadedRef = useRef(false)
    const ddlCache = useRef(new Map<string, string>())
    const listRef = useRef<HTMLDivElement>(null)

    const refresh = () => {
        api.getAiConfig().then(setCfg).catch(e => message.error(errMsg(e)))
        api.listSkills().then(setSkills).catch(e => message.error(errMsg(e)))
    }

    // 启动即载入设置/技能：上次所选渠道、模型自动带出（此前只在设置弹窗关闭后才刷新）
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        refresh()
        // 启动恢复：上次聊天记录与所选表上下文
        api.getAiChatState().then(st => {
            chatLoadedRef.current = true
            if (st.messages.length > 0) {
                // role 的 user/assistant 约束由后端保存时校验，这里直接按约定收窄
                setMsgs(st.messages.map(m => ({
                    id: crypto.randomUUID(), role: m.role as ChatMsg['role'],
                    content: m.content, reasoning: m.reasoning,
                })))
            }
            if (st.tables.length > 0) setSelected(st.tables)
        }).catch(e => message.error(errMsg(e)))
    }, [])

    // 落盘：非流式状态下记录/选表有变化就写。流式中每个增量都会改 msgs，写盘留到流结束；
    // 载入完成前不写，避免把刚读出的历史用空态覆盖掉
    useEffect(() => {
        if (!chatLoadedRef.current || streaming) return
        api.saveAiChatState(new ai.ChatState({
            messages: msgs.filter(m => m.content !== '' || m.reasoning !== undefined)
                .map(m => ({role: m.role, content: m.content, reasoning: m.reasoning})),
            tables: selected,
        })).catch(e => message.error(errMsg(e)))
    }, [msgs, selected, streaming])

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
        if (!cur?.hasKey || !cur.model) {
            message.warning('先在系统设置 → AI 设置里配置 API Key 和模型')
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

    // 当前供应商（多供应商各自存 Key/模型，切换即时生效）
    const cur = cfg?.providers.find(p => p.id === cfg.active)
    const hasKey = cur !== undefined && cur.hasKey
    const ready = hasKey && cur.model !== ''

    // SQL 代码块的「执行」：确认窗展示语句 + 目标库表，写操作给重要提示，确认后落到 SQL 工作台
    function openSqlConfirm(sql: string) {
        if (!target) return
        const info = sqlWriteInfo(sql)
        const tables = sqlTables(sql)
        modal.confirm({
            title: info.write ? '确认执行写操作语句？' : '在 SQL 工作台执行这条语句？',
            width: 640,
            content: (
                <div style={{display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4}}>
                    <Typography.Text type="secondary" style={{fontSize: 12}}>
                        数据源 {target.dsName} · 库 {target.dbName || '（未选）'}
                        {target.tableName ? ` · 当前表 ${target.tableName}` : ''}
                        {tables.length > 0 ? ` · 识别到表：${tables.join('、')}` : ''}
                        {info.kinds.length > 1 ? ` · 共 ${info.kinds.length} 条语句（${info.kinds.join(' / ')}）` : ''}
                    </Typography.Text>
                    {info.write && (
                        <Alert type="warning" showIcon
                               message="该语句包含写操作（INSERT / UPDATE / DELETE / DDL 等），可能修改数据或表结构；多语句执行时中途失败，已执行的部分不会回滚。请先确认影响范围。"/>
                    )}
                    <pre className="sql-preview">{sql}</pre>
                </div>
            ),
            okText: '执行',
            okButtonProps: info.write ? {danger: true} : undefined,
            cancelText: '取消',
            onOk: () => onRunSQL?.(sql),
        })
    }
    // 面板上直接切换供应商/模型：立即落盘（Key 传空沿用已保存的），下次启动自动带出。
    // 下拉只列已配好 Key 和模型的供应商；配没配齐由后端 UseProvider 兜底校验
    async function switchProvider(id: string) {
        try {
            await api.useAiProvider(id)
            refresh()
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    async function pickModel(m: string) {
        if (!cur) return
        try {
            await api.saveAiProvider(cur.id, m, cur.thinkingOn, '')
            refresh()
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden'}}>
            <div style={{padding: '12px 12px 8px', display: 'flex', alignItems: 'center', gap: 8}}>
                <AiMarkIcon/>
                <Typography.Text strong style={{flex: 1}}>AI 助手</Typography.Text>
                <Tooltip title="清空对话">
                    <Button size="small" type="text" icon={<ClearOutlined/>} onClick={clearChat}
                            disabled={msgs.length === 0 && !streaming}/>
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
                                先配置任一供应商的 API Key 才能对话（标题栏齿轮 → 系统设置，Key 本地加密存储）
                            </Typography.Paragraph>
                        </div>
                    )
                ) : (
                    msgs.map(m => <MsgView key={m.id} m={m} streaming={streaming && m.id === assistantIdRef.current}
                                           onRunSQL={target ? openSqlConfirm : undefined}/>)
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
                            value={cfg?.active}
                            options={(cfg?.providers ?? []).filter(p => p.hasKey && p.model)
                                .map(p => ({value: p.id, label: p.name}))}
                            disabled={!hasKey}
                            onChange={p => void switchProvider(p)}
                        />
                        <Select
                            size="small"
                            variant="borderless"
                            showSearch
                            style={{minWidth: 150, maxWidth: 220, flex: 'none'}}
                            placeholder="选择模型"
                            value={cur?.model || undefined}
                            options={[...new Set([cur?.model, ...(cur?.models ?? []), ...(cur?.customModels ?? [])].filter(Boolean))].map(m => ({value: m, label: m}))}
                            disabled={!hasKey}
                            onChange={m => void pickModel(m)}
                        />
                        <div style={{flex: 1}}/>
                        {/* 图标恒为向上箭头（流式中点击=停止），状态色见 .ai-send 的 CSS */}
                        <Tooltip title={streaming ? '停止' : ready ? '发送' : '请先选择模型'}>
                            <Button
                                type="primary"
                                className={'ai-send' + (streaming ? ' ai-send-busy' : '')}
                                icon={<ArrowUpOutlined/>}
                                disabled={!streaming && (!ready || !input.trim())}
                                onClick={() => (streaming ? stop() : void send())}
                            />
                        </Tooltip>
                    </div>
                </div>
            </div>
        </div>
    )
}

function MsgView({m, streaming, onRunSQL}: {m: ChatMsg, streaming: boolean, onRunSQL?: (sql: string) => void}) {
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
            {m.content !== '' && <Markdown text={m.content} onRunSQL={onRunSQL}/>}
            {streaming && m.content === '' && !m.reasoning && <Spin size="small" style={{margin: '4px 0'}}/>}
            {m.error && <Alert type="error" showIcon message={m.error} style={{marginTop: 4}}/>}
        </div>
    )
}

// AI 助手标志（回声波 + 对话气泡）：填色 currentColor，颜色取主题强调色令牌
function AiMarkIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 1024 1024" fill="currentColor"
             style={{color: 'var(--primary)'}} aria-hidden="true">
            <path d="M372.925389 1023.979751a40.038309 40.038309 0 0 1-35.033521-59.056506s14.013408-26.024901 26.024901-56.053633 14.013408-41.039267 17.016282-52.049801h-7.006705c-21.020112 4.003831-45.043098 9.00862-72.068956 9.008619s-66.06321-7.006704-102.097687-30.028731-53.050759-62.059379-66.06321-128.122589c-9.00862-43.041182-12.011493-88.08428-12.011493-115.110138-2.001915-2.001915-6.005746-6.005746-16.015323-11.010535s-25.023943-13.01245-38.036394-19.018197l-34.032562-16.015323c-8.007662-5.004789-31.029689-18.017239-33.031605-46.044056s18.017239-44.04214 52.049801-77.073744c17.016281-16.015324 36.034478-34.032563 50.047887-51.048844s19.018197-31.029689 19.018196-32.030647c-1.000958-37.035436 7.006704-76.072787 22.02107-115.110138a344.329457 344.329457 0 0 1 73.069914-113.108223C267.824828 61.058421 359.912938 0 513.05947 0c108.103434 0 201.192502 54.051717 266.254754 158.15132 48.045971 75.071829 64.061294 149.142701 65.062252 152.145574a40.038309 40.038309 0 0 1-78.074702 17.016281c0-1.000958-15.014366-66.06321-56.053633-129.123546-50.047886-78.074702-117.112054-118.113011-197.188671-118.113011-99.094815 0-181.173348 31.029689-237.22698 89.085237s-73.069914 125.119715-72.068956 170.162813-49.046928 100.095772-94.090026 143.136954l-9.00862 9.00862h1.000958c19.018197 8.007662 39.037351 18.017239 57.05459 30.028732 28.026816 19.018197 43.041182 42.040224 43.041182 68.065125s2.001915 62.059379 11.010535 104.099603c13.01245 63.060337 29.027774 75.071829 31.029689 76.072787 39.037351 25.023943 76.072787 17.016281 115.110139 9.008619l30.028731-5.004788c26.024901-4.003831 48.045971 5.004789 62.059379 24.022985s16.015324 67.064167-8.007662 131.125462a756.724039 756.724039 0 0 1-33.031605 73.069914 40.038309 40.038309 0 0 1-37.035435 22.02107z"/>
            <path d="M983.5096 538.515255H821.354449a40.038309 40.038309 0 0 1-28.026817-12.011493L654.194509 388.371597H463.011584a40.038309 40.038309 0 0 1 0-80.076618h208.199206a40.038309 40.038309 0 0 1 28.026816 12.011492l139.133124 138.132166h145.13887a40.038309 40.038309 0 0 1 0 80.076618zM685.224198 768.735531H509.055639a40.038309 40.038309 0 0 1 0-80.076618h159.152278l83.079491-83.079491a40.038309 40.038309 0 0 1 28.026816-12.011492h148.141743a40.038309 40.038309 0 0 1 0 80.076618H797.331463l-83.079491 83.079491a40.038309 40.038309 0 0 1-29.027774 12.011492zM597.139919 580.555479H402.95412a40.038309 40.038309 0 0 1 0-80.076618h194.185799a40.038309 40.038309 0 0 1 0 80.076618z"/>
        </svg>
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

// ===== SQL 代码块「执行」前的确认信息 =====
// 语句分类：按分号拆条、剥掉前导注释取首关键词；只读 = SELECT/SHOW/EXPLAIN/DESC/WITH。
// ponytail: 正则启发式而非完整解析器——字符串字面量里出现分号会误拆、CTE 后跟写操作的
// 组合会误判为只读；升级路径 = 后端按方言做真正的语句切分与分类。
const READONLY_SQL = new Set(['select', 'show', 'explain', 'desc', 'describe', 'with'])
function sqlWriteInfo(sql: string): {write: boolean, kinds: string[]} {
    const kinds: string[] = []
    let write = false
    for (const raw of sql.split(';')) {
        const s = raw.replace(/^(--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/i, '').trim()
        const kw = (s.match(/^[a-zA-Z]+/)?.[0] ?? '').toLowerCase()
        if (!kw) continue
        kinds.push(kw.toUpperCase())
        if (!READONLY_SQL.has(kw)) write = true
    }
    return {write, kinds}
}

// 尽力识别涉及表：FROM/JOIN/INTO/UPDATE/TABLE 后的标识符，支持 库.表 两段
// （引号名可含空格），取表名一段；子查询的 "(" 不匹配，天然不误报
function sqlTables(sql: string): string[] {
    const id = '(?:[`"\\[]([\\w $]+)[\\]`"]|([\\w$]+))'
    const re = new RegExp('\\b(?:from|join|into|update|table)\\s+' + id + '(?:\\s*\\.\\s*' + id + ')?', 'gi')
    const out = new Set<string>()
    for (const m of sql.matchAll(re)) out.add(m[3] ?? m[4] ?? m[1] ?? m[2])
    return [...out].slice(0, 8)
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

// AI 输出的 Markdown 渲染；代码块带复制按钮（SQL 复制是高频动作）、sql 块再带执行按钮
function Markdown({text, onRunSQL}: {text: string, onRunSQL?: (sql: string) => void}) {
    return (
        <div className="ai-md">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{pre: props => <PreBlock {...props} onRunSQL={onRunSQL}/>}}>
                {text}
            </ReactMarkdown>
        </div>
    )
}

function PreBlock({children, onRunSQL}: {children?: ReactNode, onRunSQL?: (sql: string) => void}) {
    const ref = useRef<HTMLPreElement>(null)
    const [copied, setCopied] = useState(false)
    // react-markdown 给 ```sql 的 code 元素挂 language-sql 类，据此只给 SQL 块加执行按钮
    const isSql = isValidElement<{className?: string}>(children)
        && (children.props.className ?? '').includes('language-sql')
    return (
        <div className="ai-pre">
            <div className="ai-pre-bar">
                <button
                    className="ai-copy"
                    onClick={() => {
                        void navigator.clipboard.writeText(ref.current?.innerText ?? '').then(() => {
                            setCopied(true)
                            setTimeout(() => setCopied(false), 1500)
                        })
                    }}
                >{copied ? '已复制' : '复制'}</button>
                {isSql && onRunSQL && (
                    <button className="ai-copy" onClick={() => onRunSQL(ref.current?.innerText ?? '')}>执行</button>
                )}
            </div>
            <pre ref={ref}>{children}</pre>
        </div>
    )
}
