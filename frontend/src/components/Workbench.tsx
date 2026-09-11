import {forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState} from 'react'
import type {ComponentProps} from 'react'
import {Alert, Button, Empty, Input, Modal, Select, Space, Tabs, Table, Tag, Tooltip, Typography, App as AntApp} from 'antd'
import {StarOutlined} from '@ant-design/icons'
import {api, ddl, DataSource, errMsg, SqlFav, StmtResult, writeClientLog} from '../api'
import type {Dialect} from '../sqlTemplates'
import {buildSQL, DIALECT_LABEL, SQLKind, toDialect} from '../sqlTemplates'
import SqlEditor from './SqlEditor'
import type {SqlEditorHandle} from './SqlEditor'
import {FavEditModal} from './FavSqlView'
import {CellEditModal, ResizableTh, cellStr, mkCell, useColResize} from './GridShared'
import {detectSingleTable} from './gridDetect'

export interface WorkbenchHandle {
    // 对象树右键「生成 SQL」入口：切换执行目标并填入模板
    applyTemplate: (dsId: string, dbName: string, table: string, kind: SQLKind) => void
    // AI 面板「执行」入口：在指定目标上执行并把结果落进本工作台的结果页签
    runSQL: (dsId: string, dbName: string, sql: string) => void
}

interface Props {
    dataSources: DataSource[]
    // 执行目标变化上报（AI 面板取当前上下文用）
    onTargetChange?: (t: {dsId: string, dbName: string} | null) => void
}

interface Target {
    dsId: string
    dbName: string
}

// 工作台状态的持久化：存配置目录 workbench.json（后端透传），防抖自动保存、启动自动恢复。
// 旧版曾存 localStorage（workbenchState.v1），后端无存档时一次性迁移过来并删除旧键
const WB_LS_KEY = 'workbenchState.v1'
interface WbSaved {
    v: 1
    doc: string
    target: Target | null
    results: StmtResult[] | null
    execTarget: Target | null
    activeKey: string
}

// 后端/旧 localStorage 读出的值先验版本再信，不匹配当空态
function parseWb(v: unknown): Partial<WbSaved> {
    return v !== null && typeof v === 'object' && (v as {v?: number}).v === 1 ? v as Partial<WbSaved> : {}
}

// 中部 SQL 工作台：上方编辑器，下方结果多页签（每条语句一个页签）
const Workbench = forwardRef<WorkbenchHandle, Props>(function Workbench({dataSources, onTargetChange}, ref) {
    const {message} = AntApp.useApp()
    const [target, setTarget] = useState<Target | null>(null)
    const [dbOptions, setDbOptions] = useState<string[]>([])
    const [doc, setDoc] = useState('')
    const [results, setResults] = useState<StmtResult[] | null>(null)
    // 结果对应的执行目标：改值/重跑都以它为准。用户执行后可能切换下方拉选别的数据源，
    // 此时旧结果页仍显示着，按当前下拉去定位会打错库
    const [execTarget, setExecTarget] = useState<Target | null>(null)
    const [running, setRunning] = useState(false)
    const [activeKey, setActiveKey] = useState('0')
    // 恢复完成前不写盘，避免刚启动的空态把存档覆盖掉（chat.json 同款守卫）
    const wbLoadedRef = useRef(false)
    // SQL 编辑器补全 schema：表名 → 列名列表
    const [sqlSchema, setSqlSchema] = useState<Record<string, string[]>>({})
    // 右键收藏的待确认草稿（FavEditModal 里解析预填表）；导入面板开关。
    // 草稿对象打开时构建一次存进 state，避免 Workbench 重渲染生成新对象触发弹窗重置
    const [favDraft, setFavDraft] = useState<SqlFav | null>(null)
    const [importOpen, setImportOpen] = useState(false)
    const editorRef = useRef<SqlEditorHandle>(null)

    const ds = target ? dataSources.find(d => d.id === target.dsId) : undefined
    const dialect = toDialect(ds?.type)

    useEffect(() => {
        onTargetChange?.(target ?? null)
    }, [target, onTargetChange])

    // 启动恢复：SQL 文本、目标、执行结果（数据源被删/库不在时由既有的默认回退 effect 兜底）。
    // 后端无存档时做旧版 localStorage 的一次性迁移（读完即删）
    useEffect(() => {
        if (!(window as unknown as {runtime?: unknown}).runtime) return // 浏览器直开无 wails 桥
        api.getWorkbenchState().then(s => {
            let sv = parseWb(s)
            if (s === null) {
                try {
                    const old = localStorage.getItem(WB_LS_KEY)
                    if (old !== null) {
                        sv = parseWb(JSON.parse(old))
                        localStorage.removeItem(WB_LS_KEY)
                    }
                } catch {
                    // 旧数据坏了就当没有
                }
            }
            if (sv.doc !== undefined) setDoc(sv.doc)
            if (sv.target !== undefined) setTarget(sv.target)
            if (sv.results !== undefined) setResults(sv.results)
            if (sv.execTarget !== undefined) setExecTarget(sv.execTarget)
            if (sv.activeKey !== undefined) setActiveKey(sv.activeKey)
        }).catch(e => message.error(errMsg(e))).finally(() => {
            wbLoadedRef.current = true
        })
    }, [message])

    // 自动落盘：状态变化防抖 800ms 整份写配置目录（文件无 localStorage 的配额限制，
    // 不再需要降级分支）；失败静默记日志，下次状态变化会再试
    useEffect(() => {
        if (!wbLoadedRef.current) return
        const t = setTimeout(() => {
            api.saveWorkbenchState({v: 1, doc, target, results, execTarget, activeKey})
                .catch(e => void writeClientLog(`工作台状态保存失败: ${errMsg(e)}`))
        }, 800)
        return () => clearTimeout(t)
    }, [doc, target, results, execTarget, activeKey])

    // 默认选第一个数据源；所选数据源被删则重置
    useEffect(() => {
        if (target === null && dataSources.length > 0) {
            setTarget({dsId: dataSources[0].id, dbName: ''})
        } else if (target !== null && !dataSources.some(d => d.id === target.dsId)) {
            setTarget(dataSources.length > 0 ? {dsId: dataSources[0].id, dbName: ''} : null)
        }
    }, [dataSources, target])

    // 换数据源后加载库列表并选中第一个
    useEffect(() => {
        if (!target?.dsId) return
        let alive = true
        api.listDatabases(target.dsId).then(dbs => {
            if (!alive) return
            setDbOptions(dbs)
            setTarget(prev => prev && prev.dsId === target.dsId && dbs.includes(prev.dbName)
                ? prev
                : {dsId: target.dsId, dbName: dbs[0] ?? ''})
        }).catch(e => {
            if (alive) message.error(errMsg(e))
        })
        return () => {
            alive = false
        }
    }, [target?.dsId, message])

    // 补全 schema 跟随目标库后台加载；失败静默降级（关键词补全仍可用）
    useEffect(() => {
        if (!target?.dsId || !target.dbName) {
            setSqlSchema({})
            return
        }
        let alive = true
        api.listTableColumns(target.dsId, target.dbName).then(m => {
            if (alive) setSqlSchema(m ?? {})
        }).catch(() => {
            if (alive) setSqlSchema({})
        })
        return () => {
            alive = false
        }
    }, [target?.dsId, target?.dbName])

    // 执行主体：结果落进本工作台的结果页签，错误优先定位（applyTemplate/编辑器/AI 面板共用）
    const execWith = useCallback(async (dsId: string, dbName: string, sqlText: string) => {
        setRunning(true)
        try {
            const rs = await api.executeSQL(dsId, dbName, sqlText)
            setResults(rs)
            setExecTarget({dsId, dbName})
            const firstError = rs.findIndex(r => r.error)
            setActiveKey(String(firstError >= 0 ? firstError : rs.length - 1))
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setRunning(false)
        }
    }, [message])

    const handleRun = useCallback(async (sqlText: string) => {
        if (!target) {
            message.warning('请先选择数据源')
            return
        }
        await execWith(target.dsId, target.dbName, sqlText)
    }, [target, execWith])

    // AI 面板带来的目标可能与工作台当前目标不同：先对齐目标下拉，再在指定目标上执行
    const runSQL = useCallback((dsId: string, dbName: string, sql: string) => {
        setTarget(prev => (prev?.dsId === dsId && prev.dbName === dbName ? prev : {dsId, dbName}))
        void execWith(dsId, dbName, sql)
    }, [execWith])

    // 结果页改值成功后刷新：只重跑那一条语句（在结果自己的执行目标上），绝不能重跑整个
    // 文档（同文档里可能有 INSERT 等写入语句，重跑等于重复执行）。刷新失败保留旧结果：
    // 改动已生效，重新执行即可看到。
    const refreshStmt = useCallback((i: number) => {
        if (!execTarget || !results?.[i]?.sql) return
        void api.executeSQL(execTarget.dsId, execTarget.dbName, results[i].sql).then(fresh => {
            if (!fresh[0] || fresh[0].error) return
            setResults(prev => prev ? prev.map((r, k) => k === i ? fresh[0] : r) : prev)
        }).catch(() => {
            // 静默：刷新是锦上添花，错误弹窗反而打断用户
        })
    }, [execTarget, results])

    // 对象树右键「生成 SQL」入口：模板不含列信息（除 SELECT 外都是待补全的骨架），同步填充即可
    const applyTemplate = useCallback((dsId: string, dbName: string, table: string, kind: SQLKind) => {
        setTarget(prev => prev && prev.dsId === dsId && prev.dbName === dbName ? prev : {dsId, dbName})
        const d = toDialect(dataSources.find(x => x.id === dsId)?.type)
        const doc = buildSQL(kind, table, d)
        setDoc(doc)
        void writeClientLog(`[gen-sql] Workbench.applyTemplate 填入 kind=${kind} table=${table} dialect=${d} doc=${doc.split('\n')[0]}`)
    }, [dataSources])

    useImperativeHandle(ref, () => ({applyTemplate, runSQL}), [applyTemplate, runSQL])

    if (dataSources.length === 0) {
        return <Empty style={{marginTop: 96}} description="先在左侧新建数据源，再使用 SQL 工作台"/>
    }

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', gap: 8}}>
            <Space>
                <Select
                    style={{width: 200}}
                    placeholder="数据源"
                    value={target?.dsId}
                    options={dataSources.map(d => ({value: d.id, label: d.name}))}
                    onChange={dsId => setTarget({dsId, dbName: ''})}
                />
                <Select
                    style={{width: 200}}
                    placeholder="数据库"
                    value={target?.dbName || undefined}
                    options={dbOptions.map(n => ({value: n, label: n}))}
                    onChange={dbName => setTarget(prev => prev ? {...prev, dbName} : prev)}
                    disabled={dialect === 'sqlite' && dbOptions.length <= 1}
                />
                {/* 收藏入口：与编辑器右键「导入收藏 SQL」同一面板 */}
                <Tooltip title="收藏的 SQL">
                    <Button icon={<StarOutlined/>} onClick={() => setImportOpen(true)}/>
                </Tooltip>
            </Space>
            <div style={{flex: '1 1 50%', minHeight: 160}}>
                <SqlEditor ref={editorRef} value={doc} onChange={setDoc} dialect={dialect} running={running} onRun={handleRun}
                           schema={sqlSchema}
                           databases={dialect === 'sqlite' ? [] : dbOptions}
                           currentDb={dialect === 'sqlite' ? '' : (target?.dbName ?? '')}
                           onFavorite={sql => setFavDraft(new SqlFav({
                               id: '', name: '', sql,
                               db: target?.dbName ?? '', tables: [], dialect,
                               mysql: dialect === 'mysql',
                           }))}
                           onImport={() => setImportOpen(true)}/>
            </div>
            <div style={{flex: '1 1 50%', minHeight: 160, overflow: 'auto'}}>
                {results === null ? (
                    <Typography.Text type="secondary" style={{padding: 8}}>
                        执行结果将显示在这里
                    </Typography.Text>
                ) : (
                    <Tabs
                        activeKey={activeKey}
                        onChange={setActiveKey}
                        size="small"
                        items={results.map((r, i) => ({
                            key: String(i),
                            label: `结果 ${i + 1}`,
                            children: <ResultPane r={r} idx={i} target={execTarget} onStmtDone={refreshStmt}/>,
                        }))}
                    />
                )}
            </div>
            <FavEditModal
                open={favDraft !== null}
                fav={favDraft}
                onCancel={() => setFavDraft(null)}
            />
            <ImportFavModal
                open={importOpen}
                dialect={dialect}
                dbName={target?.dbName ?? ''}
                curTables={Object.keys(sqlSchema)}
                onInsert={sql => {
                    editorRef.current?.insertSql(sql)
                    message.success('已导入编辑器')
                }}
                onClose={() => setImportOpen(false)}
            />
        </div>
    )
})

// 单条语句的结果：错误 / 可改值的结果集表格 / 影响行数说明。
// 结果集来自任意 SQL，改值的前提是每行能唯一定位回源表：单表 SELECT（gridDetect 识别）+
// 表有主键 + 结果里含全部主键列，三者齐了才开放双击改值（表达式/别名列对不上真实列名，
// 自然只读）；改值走与表数据页同一套「生成 SQL → 确认 → 执行」，成功后只重跑本条语句刷新。
// 列宽与表数据页同款：自适应 + 拖拽微调（GridShared.useColResize）。
interface CellRec {
    key: number
    cells: unknown[]
}

function ResultPane({r, idx, target, onStmtDone}: {
    r: StmtResult
    idx: number
    target: Target | null
    onStmtDone: (idx: number) => void
}) {
    const {message, modal} = AntApp.useApp()
    const cols = r.columns ?? []
    const rows = r.rows ?? []
    // 改值上下文：单表识别 + 表结构（主键列与列类型）；识别不了或结构拉不到 = 整表只读
    const [editCtx, setEditCtx] = useState<{dsId: string, db: string, table: string, pkCols: string[], colTypes: Record<string, string>} | null>(null)
    const [editing, setEditing] = useState<{ri: number, ci: number} | null>(null)
    const {boxRef, widthOf, startColResize} = useColResize(cols, rows, cols.join('\u0000'), 0, 0)

    useEffect(() => {
        const hit = cols.length > 0 ? detectSingleTable(r.sql) : null
        if (!hit || !target) {
            setEditCtx(null)
            return
        }
        const db = hit.db ?? target.dbName
        let alive = true
        api.getTableInfo(target.dsId, db, hit.table).then(info => {
            if (alive) setEditCtx({
                dsId: target.dsId,
                db,
                table: hit.table,
                pkCols: info.columns.filter(c => c.key === 'PRI').map(c => c.name),
                colTypes: Object.fromEntries(info.columns.map(c => [c.name, c.type])),
            })
        }).catch(() => {
            if (alive) setEditCtx(null) // 表已删/无权限等：退回只读
        })
        return () => {
            alive = false
        }
    }, [target?.dsId, target?.dbName, r.sql])

    const pkReady = editCtx !== null && editCtx.pkCols.length > 0 && editCtx.pkCols.every(p => cols.includes(p))

    function openCell(ri: number, ci: number) {
        if (!editCtx || !pkReady) {
            message.info('结果不是单表查询、表没有主键或结果缺主键列，无法定位行，不能改值')
            return
        }
        if (editCtx.colTypes[cols[ci]] === undefined) {
            message.info('这一列不是表的直接列（表达式或别名），不能改值')
            return
        }
        setEditing({ri, ci})
    }

    // 模态窗「保存」：没改动静默关闭；有改动弹 SQL 确认后执行，成功后重跑本条语句
    async function saveEdit(v: string | null) {
        if (!editing || !editCtx) return
        const {ri, ci} = editing
        const orig = cellStr(rows[ri]?.[ci])
        const commitVal = v === '' && orig === null ? null : v
        if (commitVal === orig) {
            setEditing(null)
            return
        }
        const keys = editCtx.pkCols.map(p => mkCell(p, cellStr(rows[ri][cols.indexOf(p)])))
        let stmts: string[]
        try {
            stmts = await api.buildDataChanges(editCtx.dsId, editCtx.table, new ddl.DataChanges({
                updates: [new ddl.UpdateChange({keys, sets: [mkCell(cols[ci], commitVal)]})],
            }))
        } catch (e) {
            message.error(errMsg(e))
            return
        }
        modal.confirm({
            title: '确认修改这一格？',
            width: 640,
            content: <pre className="sql-preview">{stmts.join('\n')}</pre>,
            okText: '执行',
            cancelText: '取消',
            onOk: async () => {
                const rs = await api.executeSQL(editCtx.dsId, editCtx.db, stmts[0])
                const bad = rs.find(x => x.error)
                if (bad) {
                    message.error(`修改失败：${bad.error}`)
                    return
                }
                setEditing(null)
                message.success('已修改')
                onStmtDone(idx)
            },
        })
    }

    if (r.error) {
        return (
            <div style={{padding: 8}}>
                <Alert type="error" showIcon message="执行失败" description={r.error}/>
                <Typography.Paragraph type="secondary" style={{marginTop: 8, whiteSpace: 'pre-wrap', marginBottom: 0}}>
                    {r.sql}
                </Typography.Paragraph>
            </div>
        )
    }
    if (cols.length > 0) {
        return (
            <div style={{padding: '0 8px'}}>
                <Space style={{margin: '4px 0'}}>
                    <Typography.Text type="secondary">{rows.length} 行 · {r.costMs} ms</Typography.Text>
                    {r.truncated && <Tag color="orange">已截断至前 {rows.length} 行</Tag>}
                    {pkReady && <Typography.Text type="secondary">双击单元格可改值</Typography.Text>}
                </Space>
                <div ref={boxRef}>
                    <Table<CellRec>
                        className="mono-grid"
                        size="small"
                        columns={cols.map((c, ci) => ({
                            title: c,
                            key: String(ci),
                            dataIndex: ['cells', ci],
                            width: widthOf(ci),
                            ellipsis: true,
                            render: (v: unknown, rec: CellRec) => (
                                <span
                                    style={{display: 'block'}}
                                    title={v == null ? undefined : String(v)}
                                    onDoubleClick={() => openCell(rec.key, ci)}
                                >
                                    {v == null ? <span style={{color: 'var(--text-3)'}}>NULL</span> : String(v)}
                                </span>
                            ),
                        }))}
                        dataSource={rows.map((cells, i) => ({key: i, cells}))}
                        components={{header: {cell: (props: ComponentProps<'th'>) => (
                            <ResizableTh {...props} onColResize={startColResize}/>
                        )}}}
                        pagination={{pageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100, 500]}}
                        scroll={{x: true}}
                    />
                </div>
                <CellEditModal
                    open={editing !== null}
                    title={editing && editCtx ? `编辑 ${editCtx.table} · ${cols[editing.ci]}` : ''}
                    dbType={editing && editCtx ? editCtx.colTypes[cols[editing.ci]] : undefined}
                    orig={editing ? cellStr(rows[editing.ri]?.[editing.ci]) : null}
                    onCancel={() => setEditing(null)}
                    onSave={v => void saveEdit(v)}
                />
            </div>
        )
    }
    const extra = r.lastInsertId > 0 ? ` · 自增 ID ${r.lastInsertId}` : ''
    return (
        <Typography.Text style={{padding: 8, display: 'block'}}>
            影响 {r.affected} 行{extra} · {r.costMs} ms
        </Typography.Text>
    )
}

// 导入收藏面板：上方搜索并选一条收藏，下方把收藏引用的表映射到当前库的表（默认同名），
// 确认导入时按当前工作台改写——MySQL/PG 把库名前缀换成当前库（PG 为 schema），SQLite 去掉
// 库名前缀，表名按映射替换——再由编辑器插入（有选区替换选区，否则追加到末尾）。
function ImportFavModal({open, dialect, dbName, curTables, onInsert, onClose}: {
    open: boolean
    dialect: Dialect
    dbName: string
    curTables: string[]
    onInsert: (sql: string) => void
    onClose: () => void
}) {
    const {message} = AntApp.useApp()
    const [favs, setFavs] = useState<SqlFav[]>([])
    const [kw, setKw] = useState('')
    const [selId, setSelId] = useState('')
    const [tableMap, setTableMap] = useState<Record<string, string>>({})

    useEffect(() => {
        if (!open) return
        setKw('')
        setSelId('')
        setTableMap({})
        api.listSqlFavs().then(setFavs).catch(e => message.error(errMsg(e)))
    }, [open, message])

    const sel = favs.find(f => f.id === selId)
    // 旧收藏只有 mysql 布尔，读出时推断方言
    const favDialectOf = (f: SqlFav): Dialect => toDialect(f.dialect ?? (f.mysql ? 'mysql' : 'sqlite'))
    const shown = kw.trim() === ''
        ? favs
        : favs.filter(f => `${f.name} ${f.db} ${(f.tables ?? []).join(' ')} ${f.sql}`.toLowerCase().includes(kw.trim().toLowerCase()))

    async function doImport() {
        if (!sel) return
        // 只传改了的映射，同名表走原样保留
        const map: Record<string, string> = {}
        for (const t of sel.tables ?? []) {
            const v = tableMap[t] ?? t
            if (v && v !== t) map[t] = v
        }
        try {
            const out = await api.rewriteSqlRefs(sel.sql, dialect, dbName, map)
            onInsert(out)
            onClose()
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    return (
        <Modal
            open={open}
            title="导入收藏 SQL"
            okText="导入"
            cancelText="取消"
            width={720}
            onCancel={onClose}
            onOk={() => void doImport()}
            okButtonProps={{disabled: sel === undefined}}
        >
            <Input.Search allowClear value={kw} onChange={e => setKw(e.target.value)} placeholder="搜索名称、表或 SQL"/>
            <div style={{maxHeight: 180, overflow: 'auto', margin: '8px 0', border: '1px solid var(--border)', borderRadius: 6}}>
                {shown.length === 0 ? (
                    <Typography.Text type="secondary" style={{display: 'block', padding: 12}}>
                        {favs.length === 0 ? '还没有收藏，先在编辑器里选中语句右键收藏' : '没有匹配的收藏'}
                    </Typography.Text>
                ) : shown.map(f => (
                    <button key={f.id} type="button"
                            className={'fav-pick' + (f.id === selId ? ' fav-pick-on' : '')}
                            onClick={() => {
                                setSelId(f.id)
                                setTableMap({})
                            }}>
                        <span className="fav-pick-name">
                            {f.name}
                            <Tag bordered={false} style={{marginLeft: 6}}>{DIALECT_LABEL[favDialectOf(f)]}</Tag>
                        </span>
                        <span className="fav-pick-sub">{[f.db, ...(f.tables ?? [])].filter(Boolean).join(' · ')}</span>
                    </button>
                ))}
            </div>
            {sel && (
                <>
                    {favDialectOf(sel) !== dialect && (
                        <Alert type="warning" showIcon style={{marginBottom: 8}}
                               message={`这条收藏来自 ${DIALECT_LABEL[favDialectOf(sel)]}，与当前数据源方言不同，导入后可能需要手工调整`}/>
                    )}
                    <Typography.Text type="secondary" style={{fontSize: 12}}>
                        {dialect === 'sqlite'
                            ? 'SQLite 无跨库限定名，语句中的库名前缀（如有）会被去掉，表在当前库执行'
                            : `语句中的库名前缀将改写为「${dbName || '（未选库）'}」，裸表名在当前${dialect === 'postgres' ? ' schema' : '库'}执行`}
                    </Typography.Text>
                    {(sel.tables ?? []).length > 0 && (
                        <div style={{margin: '8px 0'}}>
                            <Typography.Text type="secondary">表映射（把收藏里的表换成当前库的表，默认同名不改）</Typography.Text>
                            {sel.tables!.map(t => (
                                <div key={t} style={{display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0'}}>
                                    <span style={{minWidth: 120, fontFamily: 'var(--font-mono)', fontSize: 12}}>{t}</span>
                                    <span>→</span>
                                    <Select
                                        size="small"
                                        showSearch
                                        style={{minWidth: 220}}
                                        value={tableMap[t] ?? t}
                                        options={[...new Set([...curTables, ...sel.tables!])]
                                            .map(x => ({value: x, label: x}))}
                                        onChange={v => setTableMap(prev => ({...prev, [t]: v}))}
                                    />
                                </div>
                            ))}
                        </div>
                    )}
                    <pre className="sql-preview" style={{maxHeight: 160, overflow: 'auto', marginBottom: 0}}>{sel.sql}</pre>
                </>
            )}
        </Modal>
    )
}

export default Workbench
