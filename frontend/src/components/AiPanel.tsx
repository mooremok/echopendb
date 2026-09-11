import {forwardRef, isValidElement, useEffect, useImperativeHandle, useRef, useState} from 'react'
import type {ReactNode} from 'react'
import {Alert, App as AntApp, Button, Dropdown, Empty, Input, Select, Spin, Tag, Tooltip, Typography} from 'antd'
import type {MenuProps} from 'antd'
import {
    ClearOutlined, ArrowUpOutlined, RightOutlined, DownOutlined, PlusOutlined, DeleteOutlined,
    DatabaseOutlined, TableOutlined, EyeOutlined,
} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {api, errMsg, ai, EventsOn, AiConfig, AiSkill} from '../api'
import type {Dialect} from '../sqlTemplates'
import {DIALECT_LABEL, toDialect} from '../sqlTemplates'

// AI 面板的表上下文：跟随当前活跃页签（表页签带表名，SQL 工作台只带数据源/库）
export interface AiTarget {
    dsId: string
    dsName: string
    dbName: string
    tableName: string | null
    dialect: Dialect
}

interface ChatMsg {
    id: string
    role: 'user' | 'assistant'
    content: string
    reasoning?: string
    error?: string
}

// 一条对话上下文引用：table=null 为整库（注入表清单摘要），否则单表（注入完整 DDL）。
// 可跨数据源跨库，dsId/dbName 随行；dialect 供系统提示的方言说明
export interface CtxRef {
    dsId: string
    dbName: string
    table: string | null
    view: boolean
    dialect: Dialect
}

// 前端内存中的一个会话：msgs 含仅前端字段（id/error，落盘时过滤），上下文 chip 按会话独立；
// updatedAt 是后端读出的 ISO 字符串，只用于显示与排序，回传时省略（wails 桥 time.Time 规则）
interface ChatSession {
    id: string
    title: string
    updatedAt: string
    msgs: ChatMsg[]
    contexts: CtxRef[]
}

// 供外部（对象树右键「添加到对话」）往当前会话加上下文
export interface AiPanelHandle {
    addContext: (ref: CtxRef) => void
}

// Go 侧 ai:chunk 事件的负载
interface AiChunk {
    cid: string
    reasoning?: string
    delta?: string
    done: boolean
    error?: string
}

const AiPanel = forwardRef<AiPanelHandle, {target: AiTarget | null, onRunSQL?: (sql: string) => void}>(
    function AiPanel({target, onRunSQL}, ref) {
    const {message, modal} = AntApp.useApp()
    const [cfg, setCfg] = useState<AiConfig | null>(null)
    const [skills, setSkills] = useState<AiSkill[]>([])
    const [sessions, setSessions] = useState<ChatSession[]>([])
    const [activeId, setActiveId] = useState<string | null>(null)
    const [tableOpts, setTableOpts] = useState<{value: string, label: string}[]>([])
    const [input, setInput] = useState('')
    const [streaming, setStreaming] = useState(false)
    const cidRef = useRef('')
    const assistantIdRef = useRef('')
    const chatSidRef = useRef('') // 本轮流式归属的会话 id：流式中切走会话，增量继续写入原会话
    const chatLoadedRef = useRef(false)
    const ddlCache = useRef(new Map<string, string>())
    const listRef = useRef<HTMLDivElement>(null)
    // 当前会话（表上下文、消息列表、发送都作用于它）
    const curSession = sessions.find(s => s.id === activeId) ?? null
    const updateCur = (fn: (s: ChatSession) => ChatSession) =>
        setSessions(prev => prev.map(s => s.id === activeId ? fn(s) : s))

    const refresh = () => {
        api.getAiConfig().then(setCfg).catch(e => message.error(errMsg(e)))
        api.listSkills().then(setSkills).catch(e => message.error(errMsg(e)))
    }

    // 启动即载入设置/技能：上次所选渠道、模型自动带出（此前只在设置弹窗关闭后才刷新）
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        refresh()
        // 启动恢复：载入全部会话，自动回到最近活跃的那个
        api.getAiChatState().then(st => {
            chatLoadedRef.current = true
            const list: ChatSession[] = st.sessions.map(s => ({
                id: s.id,
                title: s.title,
                updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : '',
                // role 的 user/assistant 约束由后端保存时校验，这里直接按约定收窄
                msgs: s.messages.map(m => ({
                    id: crypto.randomUUID(), role: m.role as ChatMsg['role'],
                    content: m.content, reasoning: m.reasoning,
                })),
                // 后端 Table/View 为 omitempty，库级引用读回是空串/缺省，收窄回 null/false；
                // 旧档只有 mysql 布尔时按它推断方言
                contexts: s.contexts.map(c => ({
                    dsId: c.dsId, dbName: c.dbName, table: c.table ? c.table : null,
                    view: c.view ?? false,
                    dialect: toDialect(c.dialect ?? (c.mysql ? 'mysql' : 'sqlite')),
                })),
            }))
            setSessions(list)
            const savedOk = st.activeId !== '' && list.some(s => s.id === st.activeId)
            setActiveId(savedOk ? st.activeId : (list.length > 0 ? latestSession(list).id : null))
        }).catch(e => message.error(errMsg(e)))
    }, [])

    // 落盘：非流式状态下有变化就整体保存。流式中每个增量都会改 msgs，写盘留到流结束；
    // 载入完成前不写，避免把刚读出的历史用空态覆盖掉。空会话不落盘（没有信息量，
    // activeId 指向它时一并落空，下次启动由「取最近会话」兜底）
    useEffect(() => {
        if (!chatLoadedRef.current || streaming) return
        const keep = sessions.filter(s => s.msgs.length > 0)
        api.saveAiChatState(new ai.ChatState({
            sessions: keep.map(s => ({
                id: s.id, title: s.title,
                messages: s.msgs.filter(m => m.content !== '' || m.reasoning !== undefined)
                    .map(m => ({role: m.role, content: m.content, reasoning: m.reasoning})),
                contexts: s.contexts.map(c => ({
                    dsId: c.dsId, dbName: c.dbName, table: c.table ?? '', view: c.view,
                    dialect: c.dialect, mysql: c.dialect === 'mysql',
                })),
            })),
            activeId: keep.some(s => s.id === activeId) ? (activeId ?? '') : '',
        })).catch(e => message.error(errMsg(e)))
    }, [sessions, activeId, streaming])

    // 流式增量按 cid 路由到本轮的助手消息；会话按 chatSidRef 定位（流式中切走不影响写入）
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        return EventsOn('ai:chunk', (ch: AiChunk) => {
            if (ch.cid !== cidRef.current) return
            const sid = chatSidRef.current
            setSessions(prev => prev.map(s => s.id !== sid ? s : {
                ...s,
                msgs: s.msgs.map(m => m.id !== assistantIdRef.current ? m : {
                    ...m,
                    content: m.content + (ch.delta ?? ''),
                    reasoning: (m.reasoning ?? '') + (ch.reasoning ?? ''),
                    error: ch.error ?? m.error,
                }),
            }))
            if (ch.done) setStreaming(false)
        })
    }, [])

    // 设置页每次保存 Key/模型/技能，后端都广播 ai:config——这里重拉，面板状态
    // （输入框解锁、模型下拉、发送按钮）即时跟上，不用重启或重开面板
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        return EventsOn('ai:config', () => refresh())
    }, [])

    // 表候选跟随数据源/库（chip 行「+」下拉用，只能加当前库的表；跨库表走对象树右键）
    useEffect(() => {
        if (!target) return
        let alive = true
        api.listTables(target.dsId, target.dbName).then(ts => {
            if (!alive) return
            setTableOpts(ts.map(t => ({
                value: t.name,
                label: t.name + (t.type === 'view' ? '（视图）' : ''),
            })))
        }).catch(() => {
            if (alive) setTableOpts([])
        })
        return () => {
            alive = false
        }
    }, [target?.dsId, target?.dbName])

    // 新内容贴底
    useEffect(() => {
        const el = listRef.current
        if (el) el.scrollTop = el.scrollHeight
    }, [curSession?.msgs])

    async function send() {
        const text = input.trim()
        if (!text || streaming) return
        if (!cur?.hasKey || !cur.model) {
            message.warning('先在系统设置 → AI 设置里配置 API Key 和模型')
            return
        }
        // 没有活跃会话（全新安装 / 删光后直接发）就地新建
        let sid = activeId ?? ''
        let priorMsgs: ChatMsg[]
        let ctxs: CtxRef[]
        const exist = sid !== '' ? sessions.find(s => s.id === sid) : undefined
        if (exist) {
            priorMsgs = exist.msgs
            ctxs = exist.contexts
        } else {
            sid = crypto.randomUUID()
            priorMsgs = []
            ctxs = []
            setSessions(prev => [...prev, {id: sid, title: '', updatedAt: '', msgs: [], contexts: []}])
            setActiveId(sid)
        }
        const aid = crypto.randomUUID()
        const uid = crypto.randomUUID()
        setSessions(prev => prev.map(s => s.id !== sid ? s : {
            ...s,
            msgs: [...s.msgs,
                {id: uid, role: 'user', content: text},
                {id: aid, role: 'assistant', content: ''},
            ],
        }))
        setInput('')

        // 系统提示：角色 + 方言（上下文与当前页签的类型并集）+ 库清单/表 DDL + 技能
        const dialects = new Set(ctxs.map(c => c.dialect))
        if (target) dialects.add(target.dialect)
        const dialectLine = dialects.size > 1
            ? `用户正在同时管理 ${[...dialects].map(d => DIALECT_LABEL[d]).join('、')} 数据库，写 SQL 时必须区分各方言。`
            : dialects.size === 1
                ? `用户正在管理 ${DIALECT_LABEL[[...dialects][0]]} 数据库，写 SQL 必须符合该方言。`
                : ''
        const parts: string[] = [
            '你是 EchoPenDB（数据库管理工具）内置的 AI 助手。',
            dialectLine,
            '用简体中文回答，输出 Markdown；SQL 语句放在 ```sql 代码块里。',
        ]
        // 库级 chip：表清单摘要（名称+注释），发送时现拉——缓存会因表结构变更陈旧
        const summaries: string[] = []
        for (const c of ctxs.filter(x => x.table === null)) {
            try {
                const ts = await api.listTables(c.dsId, c.dbName)
                if (ts.length === 0) continue
                const lines = ts.map(t => `- ${t.name}${t.comment ? `（${t.comment}）` : ''}${t.type === 'view' ? ' [视图]' : ''}`)
                summaries.push(`## 数据库 ${c.dbName}（${DIALECT_LABEL[c.dialect]}）表清单\n` + lines.join('\n'))
            } catch {
                // 单库清单拿不到就跳过，不阻塞对话
            }
        }
        if (summaries.length) parts.push(summaries.join('\n\n'))
        // 表级 chip：完整 DDL（SHOW CREATE TABLE 含注释/索引/外键），按引用自带的库取
        const tableRefs = ctxs.filter(x => x.table !== null)
        if (tableRefs.length > 0) {
            const ddls: string[] = []
            for (const c of tableRefs) {
                const key = `${c.dsId}/${c.dbName}/${c.table}`
                let d = ddlCache.current.get(key)
                if (d === undefined) {
                    try {
                        d = await api.getTableDDL(c.dsId, c.dbName, c.table!)
                        ddlCache.current.set(key, d)
                    } catch {
                        d = '' // 单表 DDL 拿不到就跳过，不阻塞对话
                    }
                }
                if (d) ddls.push(`-- 表 ${c.dbName}.${c.table}\n${d}`)
            }
            if (ddls.length) parts.push('## 参考表结构（用户选中）\n```sql\n' + ddls.join('\n\n') + '\n```')
        }
        if (skills.length > 0) {
            parts.push('## 技能（用户自定义提示词）\n' + skills.map(s => `### ${s.name}\n${s.content}`).join('\n\n'))
        }
        const history = priorMsgs.filter(m => !m.error && m.content !== '')
            .map(m => new ai.Message({role: m.role, content: m.content}))
        const payload = [
            new ai.Message({role: 'system', content: parts.filter(Boolean).join('\n\n')}),
            ...history,
            new ai.Message({role: 'user', content: text}),
        ]

        const cid = crypto.randomUUID()
        cidRef.current = cid
        chatSidRef.current = sid
        assistantIdRef.current = aid
        setStreaming(true)
        try {
            await api.aiChat(cid, payload)
        } catch (e) {
            setSessions(prev => prev.map(s => s.id !== sid ? s : {
                ...s,
                msgs: s.msgs.map(m => m.id === aid ? {...m, error: errMsg(e)} : m),
            }))
            setStreaming(false)
        }
    }

    function stop() {
        const cid = cidRef.current
        setStreaming(false)
        if (cid) void api.aiStop(cid).catch(() => {
        })
    }

    // 清空当前会话的消息（会话本身保留，继续在同一会话里聊）
    function clearChat() {
        if (streaming) stop()
        updateCur(s => ({...s, msgs: []}))
        ddlCache.current.clear()
    }

    function newSession() {
        const s: ChatSession = {id: crypto.randomUUID(), title: '', updatedAt: '', msgs: [], contexts: []}
        setSessions(prev => [...prev, s])
        setActiveId(s.id)
    }

    // 往当前会话追加上下文引用（无活跃会话则先建一个）；同引用已存在的跳过，
    // 返回实际新增的引用——重复时返回空数组由调用方提示
    function appendContexts(refs: CtxRef[]): CtxRef[] {
        if (refs.length === 0) return []
        const sid = activeId !== null && sessions.some(s => s.id === activeId) ? activeId : crypto.randomUUID()
        const cur = sessions.find(s => s.id === sid)
        const existed = new Set((cur?.contexts ?? []).map(ctxKey))
        const add = refs.filter(c => !existed.has(ctxKey(c)))
        if (add.length === 0) return []
        if (cur) {
            setSessions(prev => prev.map(s => s.id !== sid ? s : {...s, contexts: [...s.contexts, ...add]}))
        } else {
            setSessions(prev => [...prev, {id: sid, title: '', updatedAt: '', msgs: [], contexts: add}])
            setActiveId(sid)
        }
        return add
    }

    function removeContext(c: CtxRef) {
        updateCur(s => ({...s, contexts: s.contexts.filter(x => ctxKey(x) !== ctxKey(c))}))
    }

    // 对象树右键「添加到对话」的入口（App 经 ref 转发）
    function addContext(c: CtxRef) {
        const add = appendContexts([c])
        if (add.length > 0) message.success(`已加入对话上下文：${ctxLabel(c)}`)
        else message.info('该上下文已在对话中')
    }

    // chip 行「+」下拉：批量加当前库的表（chip 出现即反馈，不另弹提示）
    function addTablesFromPicker(names: string[]) {
        if (!target || names.length === 0) return
        appendContexts(names.map(n => ({
            dsId: target.dsId, dbName: target.dbName, table: n,
            view: (tableOpts.find(o => o.value === n)?.label ?? '').endsWith('（视图）'),
            dialect: target.dialect,
        })))
    }

    // 不带依赖数组：每次渲染重绑，addContext 读到的 sessions/activeId 才是最新值
    useImperativeHandle(ref, () => ({addContext}))

    // 删除会话：删的是流式中的会话先停流；删的是当前会话则回到剩余里最近活跃的
    function delSession(s: ChatSession) {
        modal.confirm({
            title: '删除会话？',
            content: `「${displayTitle(s)}」的全部聊天记录将被删除`,
            okText: '删除',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: () => {
                if (streaming && s.id === chatSidRef.current) stop()
                const rest = sessions.filter(x => x.id !== s.id)
                setSessions(rest)
                if (activeId === s.id) setActiveId(rest.length > 0 ? latestSession(rest).id : null)
            },
        })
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

    // 会话下拉菜单：按 updatedAt 倒序，每项可删，底部固定「新建会话」
    const sessionItems: MenuProps['items'] = [
        ...[...sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
            .map(s => ({
                key: s.id,
                label: (
                    <div className={'ai-session-item' + (s.id === activeId ? ' ai-session-cur' : '')}>
                        <div className="ai-session-txt">
                            <div className="ai-session-title">{displayTitle(s)}</div>
                            <div className="ai-session-time">{relTime(s.updatedAt)}</div>
                        </div>
                        <Button size="small" type="text" icon={<DeleteOutlined/>} className="ai-session-del"
                                aria-label="删除会话"
                                onClick={e => {
                                    e.stopPropagation()
                                    delSession(s)
                                }}/>
                    </div>
                ),
            })),
        ...(sessions.length > 0 ? [{type: 'divider' as const}] : []),
        {key: '__new', label: <span className="ai-session-new"><PlusOutlined/> 新建会话</span>},
    ]

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden'}}>
            <div style={{padding: '12px 12px 8px', display: 'flex', alignItems: 'center', gap: 4}}>
                <AiMarkIcon/>
                <Dropdown
                    trigger={['click']}
                    menu={{
                        items: sessionItems,
                        onClick: ({key}) => {
                            if (key === '__new') newSession()
                            else setActiveId(key)
                        },
                    }}
                    overlayStyle={{minWidth: 280}}
                >
                    {/* 显式 minWidth 防止 antd v6 弹层 minWidth 跟随锚点宽（标题短时菜单过窄） */}
                    <Button size="small" type="text" className="ai-session-btn"
                            icon={<DownOutlined style={{fontSize: 10}}/>} iconPosition="end">
                        <span className="ai-session-name">{displayTitle(curSession)}</span>
                    </Button>
                </Dropdown>
                <div style={{flex: 1}}/>
                <Tooltip title="清空当前会话">
                    <Button size="small" type="text" icon={<ClearOutlined/>} onClick={clearChat}
                            disabled={!curSession || (curSession.msgs.length === 0 && !streaming)}/>
                </Tooltip>
                <Tooltip title="新建会话">
                    <Button size="small" type="text" icon={<PlusOutlined/>} onClick={newSession}/>
                </Tooltip>
            </div>
            <div ref={listRef} style={{flex: 1, overflowY: 'auto', padding: '0 12px 12px', minHeight: 0}}>
                {!curSession || curSession.msgs.length === 0 ? (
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
                    curSession.msgs.map(m => <MsgView key={m.id} m={m} streaming={streaming && m.id === assistantIdRef.current}
                                                     onRunSQL={target ? openSqlConfirm : undefined}/>)
                )}
            </div>
            {/* 输入区铺满面板宽度（无外边距），上缘分隔线见 .ai-composer 的 border-top */}
            <div>
                <div className="ai-composer">
                    {/* 上下文 chip 行（紧贴输入框上方）：库 chip = 表清单摘要，表 chip = 完整 DDL；
                        「+」只能加当前库的表，跨库走对象树右键 */}
                    <div className="ai-ctx-row">
                        {(curSession?.contexts ?? []).map(c => (
                            <Tag key={ctxKey(c)} closable className="ai-ctx-chip"
                                 onClose={() => removeContext(c)}
                                 icon={c.table === null ? <DatabaseOutlined/> : c.view ? <EyeOutlined/> : <TableOutlined/>}>
                                {ctxLabel(c)}
                            </Tag>
                        ))}
                        {(curSession?.contexts.length ?? 0) === 0 && (
                            <Typography.Text type="secondary" style={{fontSize: 12}}>
                                右键对象树的库/表可加入对话上下文
                            </Typography.Text>
                        )}
                        <Select
                            size="small"
                            variant="borderless"
                            showSearch
                            mode="multiple"
                            placeholder="+ 加表"
                            style={{minWidth: 84}}
                            value={[]}
                            options={tableOpts.filter(o => !(curSession?.contexts ?? [])
                                .some(x => x.dsId === target?.dsId && x.dbName === target?.dbName && x.table === o.value))}
                            optionFilterProp="label"
                            disabled={!target}
                            onChange={names => addTablesFromPicker(names as string[])}
                        />
                    </div>
                    <Input.TextArea
                        variant="borderless"
                        value={input}
                        onChange={e => setInput(e.target.value)}
                        autoSize={{minRows: 6, maxRows: 12}}
                        style={{padding: '8px 12px 2px'}}
                        placeholder={hasKey ? '输入问题，Enter 发送，Shift+Enter 换行' : '未配置 API Key，点右上角齿轮完成配置'}
                        disabled={!hasKey}
                        onPressEnter={e => {
                            if ((e.nativeEvent as KeyboardEvent).isComposing) return // 输入法组词中的回车不发送
                            if (e.shiftKey) return
                            e.preventDefault()
                            void send()
                        }}
                    />
                    <div style={{display: 'flex', alignItems: 'center', gap: 2, padding: '2px 8px 8px 10px'}}>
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
)

export default AiPanel

// updatedAt 最新的会话（删除当前会话后回退、启动兜底都用它）
function latestSession(list: ChatSession[]): ChatSession {
    return [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]
}

// 上下文引用的去重键（table null 与空串归一）
function ctxKey(c: CtxRef): string {
    return `${c.dsId}/${c.dbName}/${c.table ?? ''}`
}

// chip 文案：库级显示库名，表级显示 库.表（跨库可辨识）
function ctxLabel(c: CtxRef): string {
    return c.table === null ? c.dbName : `${c.dbName}.${c.table}`
}

// 会话标题展示：优先落盘标题；内存里还没落盘的会话按后端同一规则（首条用户消息
// 截 20 字）就地展示；两者皆空 = 新会话
function displayTitle(s: ChatSession | null): string {
    if (!s) return '新会话'
    if (s.title) return s.title
    const first = s.msgs.find(m => m.role === 'user')
    if (!first) return '新会话'
    let t = first.content.trim()
    const nl = t.search(/[\r\n]/)
    if (nl >= 0) t = t.slice(0, nl).trim()
    if (t.length > 20) t = t.slice(0, 20) + '…'
    return t || '新会话'
}

// 相对时间：今天 HH:mm / 昨天 / 今年 M月d日 / 跨年带年份
function relTime(iso: string): string {
    const d = new Date(iso)
    if (iso === '' || isNaN(d.getTime())) return ''
    const now = new Date()
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    if (d.toDateString() === now.toDateString()) return hm
    const yest = new Date(now)
    yest.setDate(now.getDate() - 1)
    if (d.toDateString() === yest.toDateString()) return '昨天'
    const md = `${d.getMonth() + 1}月${d.getDate()}日`
    return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}年${md}`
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
