import {useCallback, useEffect, useRef, useState} from 'react'
import type {PointerEvent as ReactPointerEvent} from 'react'
import {Alert, Input, Layout, Modal, Space, Tabs, Typography, App as AntApp} from 'antd'
import {DatabaseOutlined} from '@ant-design/icons'
import {api, DataSource, errMsg} from './api'
import type {SQLKind} from './sqlTemplates'
import {quoteIdent} from './sqlTemplates'
import ObjectTree from './components/ObjectTree'
import type {TableTarget, TreeHandle} from './components/ObjectTree'
import DataSourceModal from './components/DataSourceModal'
import Workbench from './components/Workbench'
import type {WorkbenchHandle} from './components/Workbench'
import TableDetail from './components/TableDetail'
import TableDesigner from './components/TableDesigner'
import DbUserForm from './components/DbUserForm'
import AiPanel from './components/AiPanel'
import type {AiTarget} from './components/AiPanel'

const {Sider, Content} = Layout

// 记住的侧栏宽度不合法时回默认值
function loadSiderWidth(): number {
    const v = Number(localStorage.getItem('siderWidth'))
    return Number.isFinite(v) && v >= 220 && v <= 560 ? v : 320
}

interface TableTab extends TableTarget {
    key: string
    isView: boolean
    view: string // 表页签内当前子页：cols | index | ddl | data
}

export default function App() {
    const {message, modal} = AntApp.useApp()
    const [dataSources, setDataSources] = useState<DataSource[]>([])
    const [loadError, setLoadError] = useState<string | null>(null)
    const [modalOpen, setModalOpen] = useState(false)
    const [editing, setEditing] = useState<DataSource | null>(null)
    const [siderWidth, setSiderWidth] = useState<number>(loadSiderWidth)
    const [tableTabs, setTableTabs] = useState<TableTab[]>([])
    const [activeTab, setActiveTab] = useState('sql')
    const [createTarget, setCreateTarget] = useState<{ dsId: string; dbName: string } | null>(null)
    const [renameTarget, setRenameTarget] = useState<TableTarget | null>(null)
    const [renameValue, setRenameValue] = useState('')
    const [dbUserDs, setDbUserDs] = useState<string | null>(null)
    // SQL 工作台当前执行目标（AI 面板上下文用：活跃页签不是表页签时退回这里）
    const [wbTarget, setWbTarget] = useState<{dsId: string, dbName: string} | null>(null)
    const dbUserTarget = dbUserDs ? dataSources.find(d => d.id === dbUserDs) : undefined

    // 拖拽调宽用「指示线 + 松手提交」：拖动期间只移动一条 transform 定位的竖线（零布局开销，
    // 树/编辑器/结果表这些重 DOM 完全不动），松手才一次性改宽度、单次重排。
    // 此前 live resize 每像素全量重排整个窗口，WebView2 下必然卡顿（业界同款问题均改用此方案）。
    const guideRef = useRef<HTMLDivElement>(null)

    function startResize(e: ReactPointerEvent<HTMLDivElement>) {
        e.preventDefault()
        const guide = guideRef.current
        if (!guide) return
        const startX = e.clientX
        const startW = siderWidth
        let lastW = startW
        let raf = 0
        document.body.classList.add('sidebar-resizing')
        guide.style.display = 'block'
        const place = () => {
            raf = 0
            guide.style.transform = `translateX(${lastW}px)`
        }
        place()
        const move = (ev: globalThis.PointerEvent) => {
            lastW = Math.min(560, Math.max(220, startW + ev.clientX - startX))
            if (raf === 0) raf = requestAnimationFrame(place)
        }
        const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
            document.body.classList.remove('sidebar-resizing')
            if (raf !== 0) cancelAnimationFrame(raf)
            guide.style.display = 'none'
            setSiderWidth(lastW)
            localStorage.setItem('siderWidth', String(lastW))
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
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
    // 拖拽侧栏时每帧都会连带整棵树重渲染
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

    // 对象树右键「生成 SQL」→ 工作台切换目标并填入模板
    const handleGenSQL = useCallback((t: TableTarget, kind: SQLKind) => {
        workbenchRef.current?.applyTemplate(t.dsId, t.dbName, t.tableName, kind)
    }, [])

    const mysqlOf = useCallback(
        (dsId: string) => dataSources.some(d => d.id === dsId && d.type === 'mysql'),
        [dataSources],
    )

    // 执行 DDL：sqlrun 把单条错误写进结果项，这里统一翻成异常
    const runDDL = useCallback(async (dsId: string, dbName: string, sql: string) => {
        const rs = await api.executeSQL(dsId, dbName, sql)
        const bad = rs.find(r => r.error)
        if (bad) throw new Error(bad.error)
        return rs
    }, [])

    const openTable = useCallback((t: TableTarget, isView: boolean, view: string) => {
        const key = `t:${t.dsId}/${t.dbName}/${t.tableName}`
        setTableTabs(prev => {
            const found = prev.find(x => x.key === key)
            if (!found) return [...prev, {key, ...t, isView, view}]
            if (found.view === view) return prev
            return prev.map(x => x.key === key ? {...x, view} : x)
        })
        setActiveTab(key)
    }, [])

    const handleDropTable = useCallback((t: TableTarget, isView: boolean) => {
        const mysql = mysqlOf(t.dsId)
        modal.confirm({
            title: `删除${isView ? '视图' : '表'}「${t.tableName}」？`,
            content: '该操作不可恢复',
            okText: '删除',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    const sql = `DROP ${isView ? 'VIEW' : 'TABLE'} ${quoteIdent(t.tableName, mysql)};`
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
    }, [modal, message, mysqlOf, runDDL])

    const handleTruncateTable = useCallback((t: TableTarget) => {
        const mysql = mysqlOf(t.dsId)
        modal.confirm({
            title: `清空表「${t.tableName}」的全部数据？`,
            content: '该操作不可恢复',
            okText: '清空',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    // SQLite 无 TRUNCATE，DELETE FROM 语义相同
                    const sql = mysql
                        ? `TRUNCATE TABLE ${quoteIdent(t.tableName, true)};`
                        : `DELETE FROM ${quoteIdent(t.tableName, false)};`
                    const rs = await runDDL(t.dsId, t.dbName, sql)
                    message.success(`已清空（影响 ${rs[0]?.affected ?? 0} 行）`)
                } catch (e) {
                    message.error(errMsg(e))
                }
            },
        })
    }, [modal, message, mysqlOf, runDDL])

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
            const mysql = mysqlOf(t.dsId)
            const sql = mysql
                ? `RENAME TABLE ${quoteIdent(t.tableName, true)} TO ${quoteIdent(name, true)};`
                : `ALTER TABLE ${quoteIdent(t.tableName, false)} RENAME TO ${quoteIdent(name, false)};`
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

    const createMysql = createTarget ? mysqlOf(createTarget.dsId) : false

    // AI 面板上下文跟随活跃页签：表页签带表名，SQL 工作台退回其执行目标
    const activeTableTab = activeTab.startsWith('t:') ? tableTabs.find(x => x.key === activeTab) : undefined
    const aiTarget: AiTarget | null = activeTableTab
        ? {
            dsId: activeTableTab.dsId,
            dbName: activeTableTab.dbName,
            tableName: activeTableTab.tableName,
            mysql: mysqlOf(activeTableTab.dsId),
        }
        : wbTarget
            ? {...wbTarget, tableName: null, mysql: mysqlOf(wbTarget.dsId)}
            : null

    return (
        <Layout style={{height: '100vh'}}>
            <Sider width={siderWidth} theme="light"
                   style={{position: 'relative', borderRight: '1px solid var(--hairline)'}}>
                <div style={{height: '100%', display: 'flex', flexDirection: 'column'}}>
                    <div style={{
                        height: 40, flex: 'none', display: 'flex', alignItems: 'center', gap: 8,
                        padding: '0 12px', borderBottom: '1px solid var(--hairline)',
                    }}>
                        <DatabaseOutlined style={{color: 'var(--primary)'}}/>
                        <Typography.Text strong>EchoOpenDB</Typography.Text>
                    </div>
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
                            ref={treeRef}
                        />
                    </div>
                </div>
                <div className="sider-resizer" onPointerDown={startResize}/>
                <div ref={guideRef} className="sider-resize-guide"/>
            </Sider>
            <Content style={{overflow: 'hidden', background: 'var(--chrome-bg)', padding: 0, minHeight: 0}}>
                <Tabs
                    className="main-tabs fill-tabs"
                    type="editable-card"
                    hideAdd
                    activeKey={activeTab}
                    onChange={setActiveTab}
                    onEdit={(key, action) => {
                        if (action === 'remove') {
                            setTableTabs(prev => prev.filter(x => x.key !== key))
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
                        ...tableTabs.map(t => ({
                            key: t.key,
                            label: `${t.tableName}${t.isView ? '（视图）' : ''}`,
                            children: (
                                <TableDetail
                                    dsId={t.dsId}
                                    dbName={t.dbName}
                                    tableName={t.tableName}
                                    mysql={mysqlOf(t.dsId)}
                                    isView={t.isView}
                                    view={t.view}
                                    onView={v => setTableTabs(prev =>
                                        prev.map(x => x.key === t.key ? {...x, view: v} : x))}
                                    onSchemaChanged={() => treeRef.current?.refreshDb(t.dsId, t.dbName)}
                                />
                            ),
                        })),
                    ]}
                />
            </Content>
            <Sider width={320} theme="light" style={{borderLeft: '1px solid var(--hairline)', overflow: 'hidden'}}>
                <AiPanel target={aiTarget}/>
            </Sider>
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
                mysql={createMysql}
                alter={false}
                dsId={createTarget?.dsId ?? ''}
                dbName={createTarget?.dbName ?? ''}
                table=""
                columns={[]}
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
