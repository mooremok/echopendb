import {forwardRef, useCallback, useEffect, useImperativeHandle, useState} from 'react'
import type {ComponentProps} from 'react'
import {Alert, Empty, Select, Space, Tabs, Table, Tag, Typography, App as AntApp} from 'antd'
import {api, ddl, DataSource, errMsg, StmtResult, writeClientLog} from '../api'
import {buildSQL, SQLKind} from '../sqlTemplates'
import SqlEditor from './SqlEditor'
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
    // SQL 编辑器补全 schema：表名 → 列名列表
    const [sqlSchema, setSqlSchema] = useState<Record<string, string[]>>({})

    const ds = target ? dataSources.find(d => d.id === target.dsId) : undefined
    const mysql = ds?.type === 'mysql'

    useEffect(() => {
        onTargetChange?.(target ?? null)
    }, [target, onTargetChange])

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
        const mysqlDialect = dataSources.find(d => d.id === dsId)?.type === 'mysql'
        const doc = buildSQL(kind, table, mysqlDialect)
        setDoc(doc)
        void writeClientLog(`[gen-sql] Workbench.applyTemplate 填入 kind=${kind} table=${table} mysql=${mysqlDialect} doc=${doc.split('\n')[0]}`)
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
                    disabled={!mysql && dbOptions.length <= 1}
                />
            </Space>
            <div style={{flex: '1 1 50%', minHeight: 160}}>
                <SqlEditor value={doc} onChange={setDoc} mysql={mysql} running={running} onRun={handleRun}
                           schema={sqlSchema} databases={mysql ? dbOptions : []} currentDb={mysql ? (target?.dbName ?? '') : ''}/>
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

export default Workbench
