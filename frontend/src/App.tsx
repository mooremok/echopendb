import {useCallback, useEffect, useRef, useState} from 'react'
import type {CSSProperties, PointerEvent as ReactPointerEvent} from 'react'
import {Alert, Button, Input, Layout, Modal, Space, Tabs, Tooltip, Typography, App as AntApp} from 'antd'
import {MoonOutlined, SettingOutlined, SunOutlined} from '@ant-design/icons'
import {api, errMsg, EventsOn, WindowMinimise, WindowToggleMaximise, Quit, WindowIsMaximised, writeClientLog} from './api'
import type {DataSource} from './api'
import {useTheme} from './theme'
import type {Dialect, SQLKind} from './sqlTemplates'
import {quoteIdent, toDialect} from './sqlTemplates'
import ObjectTree from './components/ObjectTree'
import type {ChatCtxTarget, TableTarget, TreeHandle} from './components/ObjectTree'
import DataSourceModal from './components/DataSourceModal'
import Workbench from './components/Workbench'
import type {WorkbenchHandle} from './components/Workbench'
import TableDetail from './components/TableDetail'
import TableDesigner from './components/TableDesigner'
import DbUserForm from './components/DbUserForm'
import AiPanel from './components/AiPanel'
import type {AiPanelHandle, AiTarget} from './components/AiPanel'
import SettingsView from './components/SettingsView'

const {Content} = Layout

// 记住的分栏宽度不合法时回默认值
function loadPaneWidth(key: string, min: number, max: number, def: number): number {
    const v = Number(localStorage.getItem(key))
    return Number.isFinite(v) && v >= min && v <= max ? v : def
}

interface TableTab extends TableTarget {
    key: string
    isView: boolean
    view: string // 表页签内当前子页：cols | index | ddl | data
    locate?: {where: string} // 关联跳转带来的行级定位条件，每次跳转新建对象以重新触发数据页应用
}

export default function App() {
    const {message, modal} = AntApp.useApp()
    const {mode, toggle} = useTheme()
    const [dataSources, setDataSources] = useState<DataSource[]>([])
    const [loadError, setLoadError] = useState<string | null>(null)
    const [modalOpen, setModalOpen] = useState(false)
    const [editing, setEditing] = useState<DataSource | null>(null)
    const [siderWidth, setSiderWidth] = useState(() => loadPaneWidth('siderWidth', 220, 560, 250))
    const [aiWidth, setAiWidth] = useState(() => loadPaneWidth('aiWidth', 280, 640, 450))
    const [tableTabs, setTableTabs] = useState<TableTab[]>([])
    const [activeTab, setActiveTab] = useState('sql')
    // 系统设置专用页（可关闭的中心页签）：左侧分区导航，AI 设置是其中一项
    const [settingsOpen, setSettingsOpen] = useState(false)
    const [createTarget, setCreateTarget] = useState<{ dsId: string; dbName: string } | null>(null)
    const [renameTarget, setRenameTarget] = useState<TableTarget | null>(null)
    const [renameValue, setRenameValue] = useState('')
    const [dbUserDs, setDbUserDs] = useState<string | null>(null)
    // SQL 工作台当前执行目标（AI 面板上下文用：活跃页签不是表页签时退回这里）
    const [wbTarget, setWbTarget] = useState<{dsId: string, dbName: string} | null>(null)
    const dbUserTarget = dbUserDs ? dataSources.find(d => d.id === dbUserDs) : undefined

    // 自定义标题栏：窗口最大化状态（最大化/还原图标切换），窗口尺寸变化后同步
    const [maxed, setMaxed] = useState(false)
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        const sync = () => void WindowIsMaximised().then(setMaxed)
        let t = 0
        const onResize = () => {
            clearTimeout(t)
            t = window.setTimeout(sync, 100) // 拖拽调整尺寸期间每次都查太密，停顿 100ms 再同步
        }
        sync()
        window.addEventListener('resize', onResize)
        return () => {
            window.removeEventListener('resize', onResize)
            clearTimeout(t)
        }
    }, [])

    // 关窗确认：Go 侧 OnBeforeClose 拦下并发 app:close-request，这里弹窗；确认后才真正退出
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return
        return EventsOn('app:close-request', () => {
            modal.confirm({
                title: '退出 EchoPenDB？',
                content: '表数据编辑等未保存的改动会丢失，请确认后再退出。',
                okText: '退出',
                okButtonProps: {danger: true},
                cancelText: '取消',
                onOk: () => api.confirmClose(),
            })
        })
    }, [])

    // 分栏实时拖拽：顺滑的关键 = 拖动期间零 React 渲染，每帧只直改 aside 的 style.width
    // （rAF 节流），树/编辑器/AI 面板交给浏览器原生布局实时重排，松手才提交 state + 持久化。
    // 两个历史教训：antd Sider 内联 flex/min/max 三件套且带 transition: all，逐帧改宽会
    // 变成追动画，所以这里必须用普通 aside；另外绝不能在 pointermove 里 setState（每帧
    // 全应用重渲染，之前 live resize 卡顿的另一半原因）。
    const leftPaneRef = useRef<HTMLElement>(null)
    const rightPaneRef = useRef<HTMLElement>(null)

    function startPaneResize(
        pane: HTMLElement | null,
        base: number,
        dir: 1 | -1,
        min: number,
        max: number,
        commit: (w: number) => void,
        e: ReactPointerEvent<HTMLDivElement>,
    ) {
        e.preventDefault()
        if (!pane) return
        const startX = e.clientX
        let lastW = base
        let raf = 0
        document.body.classList.add('pane-resizing')
        const apply = () => {
            raf = 0
            pane.style.width = `${lastW}px`
        }
        const move = (ev: globalThis.PointerEvent) => {
            const w = Math.min(max, Math.max(min, base + dir * (ev.clientX - startX)))
            if (w !== lastW) {
                lastW = w
                if (raf === 0) raf = requestAnimationFrame(apply)
            }
        }
        const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
            document.body.classList.remove('pane-resizing')
            if (raf !== 0) cancelAnimationFrame(raf)
            apply()
            commit(lastW)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
    }

    const startLeftResize = (e: ReactPointerEvent<HTMLDivElement>) => {
        startPaneResize(leftPaneRef.current, siderWidth, 1, 220, 560, w => {
            setSiderWidth(w)
            localStorage.setItem('siderWidth', String(w))
        }, e)
    }

    const startRightResize = (e: ReactPointerEvent<HTMLDivElement>) => {
        startPaneResize(rightPaneRef.current, aiWidth, -1, 280, 640, w => {
            setAiWidth(w)
            localStorage.setItem('aiWidth', String(w))
        }, e)
    }

    const load = useCallback(async () => {
        try {
            const list = await api.listDataSources()
            setDataSources(list)
            setLoadError(null)
        } catch (e) {
            setLoadError(errMsg(e))
        }
    }, [])

    useEffect(() => {
        load()
    }, [load])

    // 传给 ObjectTree 的回调必须引用稳定（useCallback），否则 memo 失效，
    // App 每次重渲染都会连带整棵树重新渲染
    const handleDelete = useCallback(async (id: string) => {
        try {
            await api.deleteDataSource(id)
            message.success('已删除')
            await load()
        } catch (e) {
            message.error(`删除失败：${errMsg(e)}`)
        }
    }, [message, load])

    const handleCreate = useCallback(() => {
        setEditing(null)
        setModalOpen(true)
    }, [])

    const handleEdit = useCallback((ds: DataSource) => {
        setEditing(ds)
        setModalOpen(true)
    }, [])

    const workbenchRef = useRef<WorkbenchHandle>(null)
    const treeRef = useRef<TreeHandle>(null)
    const aiPanelRef = useRef<AiPanelHandle>(null)

    // 对象树右键「添加到对话」→ 转给 AI 面板，加入当前会话的上下文 chip
    const handleAddToChat = useCallback((t: ChatCtxTarget) => {
        aiPanelRef.current?.addContext(t)
    }, [])

    // 对象树右键「生成 SQL」→ 切到工作台页签、对齐目标下拉并填入模板
    const handleGenSQL = useCallback((t: TableTarget, kind: SQLKind) => {
        void writeClientLog(`[gen-sql] App.handleGenSQL kind=${kind} ds=${t.dsId} db=${t.dbName} table=${t.tableName}`)
        setActiveTab('sql')
        workbenchRef.current?.applyTemplate(t.dsId, t.dbName, t.tableName, kind)
    }, [])

    const dialectOf = useCallback(
        (dsId: string): Dialect => toDialect(dataSources.find(d => d.id === dsId)?.type),
        [dataSources],
    )

    // 执行 DDL：sqlrun 把单条错误写进结果项，这里统一翻成异常
    const runDDL = useCallback(async (dsId: string, dbName: string, sql: string) => {
        const rs = await api.executeSQL(dsId, dbName, sql)
        const bad = rs.find(r => r.error)
        if (bad) throw new Error(bad.error)
        return rs
    }, [])

    // where 非空 = 外键行级跳转：表页签切到数据页并携带定位条件（locate 新对象驱动数据页重新过滤）
    const openTable = useCallback((t: TableTarget, isView: boolean, view: string, where?: string) => {
        const key = `t:${t.dsId}/${t.dbName}/${t.tableName}`
        setTableTabs(prev => {
            const found = prev.find(x => x.key === key)
            if (!found) {
                const tab: TableTab = {key, ...t, isView, view}
                if (where !== undefined) tab.locate = {where}
                return [...prev, tab]
            }
            const next = {...found, view}
            if (where !== undefined) next.locate = {where}
            if (found.view === next.view && found.locate === next.locate) return prev
            return prev.map(x => x.key === key ? next : x)
        })
        setActiveTab(key)
    }, [])

    const handleDropTable = useCallback((t: TableTarget, isView: boolean) => {
        const dialect = dialectOf(t.dsId)
        modal.confirm({
            title: `删除${isView ? '视图' : '表'}「${t.tableName}」？`,
            content: '该操作不可恢复',
            okText: '删除',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    const sql = `DROP ${isView ? 'VIEW' : 'TABLE'} ${quoteIdent(t.tableName, dialect)};`
                    await runDDL(t.dsId, t.dbName, sql)
                    message.success('已删除')
                    const key = `t:${t.dsId}/${t.dbName}/${t.tableName}`
                    setTableTabs(prev => prev.filter(x => x.key !== key))
                    setActiveTab(prev => (prev === key ? 'sql' : prev))
                    treeRef.current?.refreshDb(t.dsId, t.dbName)
                } catch (e) {
                    message.error(errMsg(e))
                }
            },
        })
    }, [modal, message, dialectOf, runDDL])

    const handleTruncateTable = useCallback((t: TableTarget) => {
        const dialect = dialectOf(t.dsId)
        modal.confirm({
            title: `清空表「${t.tableName}」的全部数据？`,
            content: '该操作不可恢复',
            okText: '清空',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    // SQLite 无 TRUNCATE，DELETE FROM 语义相同
                    const sql = dialect === 'sqlite'
                        ? `DELETE FROM ${quoteIdent(t.tableName, dialect)};`
                        : `TRUNCATE TABLE ${quoteIdent(t.tableName, dialect)};`
                    const rs = await runDDL(t.dsId, t.dbName, sql)
                    message.success(`已清空（影响 ${rs[0]?.affected ?? 0} 行）`)
                } catch (e) {
                    message.error(errMsg(e))
                }
            },
        })
    }, [modal, message, dialectOf, runDDL])

    const handleRenameTable = useCallback((t: TableTarget) => {
        setRenameTarget(t)
        setRenameValue(t.tableName)
    }, [])

    async function doRename() {
        if (!renameTarget) return
        const t = renameTarget
        const name = renameValue.trim()
        if (name === '' || name === t.tableName) {
            setRenameTarget(null)
            return
        }
        try {
            const dialect = dialectOf(t.dsId)
            const sql = dialect === 'mysql'
                ? `RENAME TABLE ${quoteIdent(t.tableName, dialect)} TO ${quoteIdent(name, dialect)};`
                : `ALTER TABLE ${quoteIdent(t.tableName, dialect)} RENAME TO ${quoteIdent(name, dialect)};`
            await runDDL(t.dsId, t.dbName, sql)
            message.success('已重命名')
            const oldKey = `t:${t.dsId}/${t.dbName}/${t.tableName}`
            const newKey = `t:${t.dsId}/${t.dbName}/${name}`
            setTableTabs(prev => prev.map(x => x.key === oldKey
                ? {...x, key: newKey, tableName: name}
                : x))
            setActiveTab(prev => (prev === oldKey ? newKey : prev))
            treeRef.current?.refreshDb(t.dsId, t.dbName)
            setRenameTarget(null)
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    const createDialect = createTarget ? dialectOf(createTarget.dsId) : 'mysql'

    // AI 面板上下文跟随活跃页签：表页签带表名，SQL 工作台退回其执行目标
    const activeTableTab = activeTab.startsWith('t:') ? tableTabs.find(x => x.key === activeTab) : undefined
    const aiTarget: AiTarget | null = activeTableTab
        ? {
            dsId: activeTableTab.dsId,
            dsName: dataSources.find(d => d.id === activeTableTab.dsId)?.name ?? activeTableTab.dsId,
            dbName: activeTableTab.dbName,
            tableName: activeTableTab.tableName,
            dialect: dialectOf(activeTableTab.dsId),
        }
        : wbTarget
            ? {
                ...wbTarget,
                dsName: dataSources.find(d => d.id === wbTarget.dsId)?.name ?? wbTarget.dsId,
                tableName: null,
                dialect: dialectOf(wbTarget.dsId),
            }
            : null

    // antd Layout 默认纵向排列，横向三栏原本靠 Sider 注册触发 has-sider 切换；换普通 aside 后需显式 row。
    // 外层纵向 = 自定义标题栏 + 三栏工作区
    return (
        <Layout style={{height: '100vh'}}>
            <div className="titlebar" style={{'--wails-draggable': 'drag'} as CSSProperties}>
                <LogoMark/>
                <Typography.Text strong>EchoPenDB</Typography.Text>
                <span style={{flex: 1}}/>
                <span style={{'--wails-draggable': 'no-drag'} as CSSProperties}>
                    <Tooltip title="系统设置">
                        <Button
                            size="small"
                            type="text"
                            icon={<SettingOutlined/>}
                            onClick={() => {
                                setSettingsOpen(true)
                                setActiveTab('settings')
                            }}
                        />
                    </Tooltip>
                    <Tooltip title={mode === 'dark' ? '切换到浅色主题' : '切换到深色主题'}>
                        <Button
                            size="small"
                            type="text"
                            icon={mode === 'dark' ? <SunOutlined/> : <MoonOutlined/>}
                            onClick={toggle}
                        />
                    </Tooltip>
                </span>
                <div className="win-btns" style={{'--wails-draggable': 'no-drag'} as CSSProperties}>
                    <button type="button" className="win-btn" title="最小化" aria-label="最小化"
                            onClick={() => winCtl('min')}><WinMinIcon/></button>
                    <button type="button" className="win-btn" title={maxed ? '向下还原' : '最大化'}
                            aria-label={maxed ? '向下还原' : '最大化'}
                            onClick={() => winCtl('max')}>{maxed ? <WinRestoreIcon/> : <WinMaxIcon/>}</button>
                    <button type="button" className="win-btn win-btn-close" title="关闭" aria-label="关闭"
                            onClick={() => winCtl('close')}><WinCloseIcon/></button>
                </div>
            </div>
            <Layout style={{flex: 1, minHeight: 0, flexDirection: 'row'}}>
            <aside ref={leftPaneRef} style={{
                width: siderWidth, flex: 'none', position: 'relative',
                background: 'var(--bg-panel)', borderRight: '1px solid var(--border)',
            }}>
                <div style={{height: '100%', display: 'flex', flexDirection: 'column'}}>
                    <div style={{flex: 1, minHeight: 0, overflow: 'auto', padding: '10px 12px 12px'}}>
                        {loadError !== null && (
                            <Alert type="error" showIcon message={loadError} style={{marginBottom: 8}}/>
                        )}
                        <ObjectTree
                            items={dataSources}
                            onCreate={handleCreate}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                            onGenSQL={handleGenSQL}
                            onOpenTable={openTable}
                            onCreateTable={t => setCreateTarget(t)}
                            onRenameTable={handleRenameTable}
                            onTruncateTable={handleTruncateTable}
                            onDropTable={handleDropTable}
                            onCreateDbUser={setDbUserDs}
                            onAddToChat={handleAddToChat}
                            ref={treeRef}
                        />
                    </div>
                </div>
                <div className="pane-resizer pane-resizer-r" onPointerDown={startLeftResize}/>
            </aside>
            <Content style={{overflow: 'hidden', background: 'var(--chrome-bg)', padding: 0, minHeight: 0}}>
                <Tabs
                    className="main-tabs fill-tabs"
                    type="editable-card"
                    hideAdd
                    activeKey={activeTab}
                    onChange={setActiveTab}
                    onEdit={(key, action) => {
                        if (action === 'remove') {
                            if (key === 'settings') {
                                setSettingsOpen(false)
                            } else {
                                setTableTabs(prev => prev.filter(x => x.key !== key))
                            }
                            setActiveTab(prev => (prev === key ? 'sql' : prev))
                        }
                    }}
                    items={[
                        {
                            key: 'sql',
                            label: 'SQL 工作台',
                            closable: false,
                            children: <Workbench ref={workbenchRef} dataSources={dataSources} onTargetChange={setWbTarget}/>,
                        },
                        ...(settingsOpen ? [{
                            key: 'settings',
                            label: '系统设置',
                            children: <SettingsView/>,
                        }] : []),
                        ...tableTabs.map(t => ({
                            key: t.key,
                            label: `${t.tableName}${t.isView ? '（视图）' : ''}`,
                            children: (
                                <TableDetail
                                    dsId={t.dsId}
                                    dbName={t.dbName}
                                    tableName={t.tableName}
                                    dialect={dialectOf(t.dsId)}
                                    isView={t.isView}
                                    view={t.view}
                                    onView={v => setTableTabs(prev =>
                                        prev.map(x => x.key === t.key ? {...x, view: v} : x))}
                                    onSchemaChanged={() => treeRef.current?.refreshDb(t.dsId, t.dbName)}
                                    locate={t.locate}
                                    onOpenRef={(ref, where) => openTable(
                                        {dsId: t.dsId, dbName: ref.dbName, tableName: ref.tableName},
                                        false, 'data', where,
                                    )}
                                />
                            ),
                        })),
                    ]}
                />
            </Content>
            <aside ref={rightPaneRef} style={{
                width: aiWidth, flex: 'none', position: 'relative',
                background: 'var(--bg-panel)', borderLeft: '1px solid var(--border)', overflow: 'hidden',
            }}>
                <AiPanel ref={aiPanelRef} target={aiTarget} onRunSQL={async sql => {
                    if (!aiTarget) return
                    // AI 生成的 SQL 可能带库名限定（`db`.`table`），且未必是当前目标库——
                    // 对齐到 SQL 里的库再执行，工作台目标下拉随 runSQL 同步。
                    // 解析出的库在数据源里不存在（或解析失败）时按原目标执行
                    let db = aiTarget.dbName
                    try {
                        const dbs = (await api.parseSqlRefs(sql)).dbs
                        if (dbs.length > 0 && dbs[0] !== db && (await api.listDatabases(aiTarget.dsId)).includes(dbs[0])) {
                            db = dbs[0]
                        }
                    } catch {
                        // 按原目标执行
                    }
                    setActiveTab('sql')
                    workbenchRef.current?.runSQL(aiTarget.dsId, db, sql)
                }}/>
                <div className="pane-resizer pane-resizer-l" onPointerDown={startRightResize}/>
            </aside>
            </Layout>
            <DataSourceModal
                open={modalOpen}
                initial={editing}
                onCancel={() => setModalOpen(false)}
                onSaved={async () => {
                    setModalOpen(false)
                    await load()
                }}
            />
            {dbUserTarget !== undefined && (
                <DbUserForm
                    ds={dbUserTarget}
                    onCancel={() => setDbUserDs(null)}
                    onCreated={dsId => {
                        setDbUserDs(null)
                        treeRef.current?.refreshDs(dsId)
                    }}
                />
            )}
            <TableDesigner
                open={createTarget !== null}
                dialect={createDialect}
                alter={false}
                dsId={createTarget?.dsId ?? ''}
                dbName={createTarget?.dbName ?? ''}
                table=""
                columns={[]}
                fks={[]}
                onCancel={() => setCreateTarget(null)}
                onSaved={() => {
                    const t = createTarget
                    setCreateTarget(null)
                    if (t) treeRef.current?.refreshDb(t.dsId, t.dbName)
                }}
            />
            <Modal
                open={renameTarget !== null}
                title={`重命名表「${renameTarget?.tableName ?? ''}」`}
                okText="重命名"
                cancelText="取消"
                onCancel={() => setRenameTarget(null)}
                onOk={() => void doRename()}
            >
                <Space style={{marginTop: 8}}>
                    <span>新表名</span>
                    <Input
                        style={{width: 260}}
                        value={renameValue}
                        autoFocus
                        onChange={e => setRenameValue(e.target.value)}
                        onPressEnter={() => void doRename()}
                    />
                </Space>
            </Modal>
        </Layout>
    )
}

// 窗口控制（自定义标题栏按钮）；关闭按钮与 Alt+F4 同路：JS Quit 也过 Go 的 OnBeforeClose → 确认弹窗
function winCtl(action: 'min' | 'max' | 'close') {
    if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
    if (action === 'min') WindowMinimise()
    else if (action === 'max') WindowToggleMaximise()
    else Quit()
}

// 应用标志：新 logo 的图形部分（数据库 + 回声波）。底色走强调色令牌、线条走墨色令牌
// （暗色=白底墨线，亮色=蓝底白线），随主题切换
function LogoMark() {
    return (
        <svg width="20" height="20" viewBox="10 10 120 120" fill="none" aria-hidden="true">
            <rect x="10" y="10" width="120" height="120" rx="30" fill="var(--accent)"/>
            <path d="M22 44 V90 A22 7.5 0 0 0 66 90 V44 Z" fill="var(--logo-ink)" fillOpacity="0.16" stroke="var(--logo-ink)" strokeWidth="2"/>
            <ellipse cx="44" cy="44" rx="22" ry="7.5" fill="var(--logo-ink)"/>
            <path d="M22 62 A22 7.5 0 0 0 66 62" fill="none" stroke="var(--logo-ink)" strokeWidth="2" opacity="0.7"/>
            <path d="M22 76 A22 7.5 0 0 0 66 76" fill="none" stroke="var(--logo-ink)" strokeWidth="2" opacity="0.5"/>
            <g stroke="var(--logo-ink)" strokeWidth="3" strokeLinecap="round" fill="none">
                <path d="M82 56 A14 14 0 0 1 82 80" opacity="0.9"/>
                <path d="M90 49 A22 22 0 0 1 90 87" opacity="0.55"/>
                <path d="M98 42 A30 30 0 0 1 98 94" opacity="0.3"/>
            </g>
        </svg>
    )
}

// 标题栏窗口按钮的细线图标（lucide 风格，与现有图标语言一致）
function WinMinIcon() {
    return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 10h10" stroke="currentColor" strokeWidth="1.4"/></svg>
}

function WinMaxIcon() {
    return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.4"/></svg>
}

function WinRestoreIcon() {
    return (
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect x="7.5" y="7.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4"/>
            <path d="M12.5 5H6a1.5 1.5 0 0 0-1.5 1.5v6.5" stroke="currentColor" strokeWidth="1.4"/>
        </svg>
    )
}

function WinCloseIcon() {
    return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5.5 5.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.4"/></svg>
}
