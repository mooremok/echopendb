import {forwardRef, useCallback, useEffect, useImperativeHandle, useState} from 'react'
import {Alert, Empty, Select, Space, Tabs, Table, Tag, Typography, App as AntApp} from 'antd'
import {api, ColumnInfo, DataSource, errMsg, StmtResult} from '../api'
import {buildSQL, SQLKind} from '../sqlTemplates'
import SqlEditor from './SqlEditor'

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

    const applyTemplate = useCallback(async (dsId: string, dbName: string, table: string, kind: SQLKind) => {
        setTarget(prev => prev && prev.dsId === dsId && prev.dbName === dbName ? prev : {dsId, dbName})
        const mysqlDialect = dataSources.find(d => d.id === dsId)?.type === 'mysql'
        let cols: ColumnInfo[] = []
        if (kind !== 'select') {
            try {
                cols = await api.listColumns(dsId, dbName, table)
            } catch (e) {
                message.error(errMsg(e))
                return
            }
        }
        setDoc(buildSQL(kind, table, mysqlDialect, cols))
    }, [dataSources, message])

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
                            children: <ResultPane r={r}/>,
                        }))}
                    />
                )}
            </div>
        </div>
    )
})

// 单条语句的结果：错误 / 结果集表格 / 影响行数说明
function ResultPane({r}: { r: StmtResult }) {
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
    if (r.columns && r.columns.length > 0) {
        const rows = r.rows ?? []
        const dataSource = rows.map((cells, i) => ({key: i, cells}))
        const columns = r.columns.map((c, ci) => ({
            title: c,
            key: String(ci),
            dataIndex: ['cells', ci],
            ellipsis: true,
            render: (v: unknown) => v == null
                ? <span style={{color: 'var(--text-3)'}}>NULL</span>
                : String(v),
        }))
        return (
            <div style={{padding: '0 8px'}}>
                <Space style={{margin: '4px 0'}}>
                    <Typography.Text type="secondary">{rows.length} 行 · {r.costMs} ms</Typography.Text>
                    {r.truncated && <Tag color="orange">已截断至前 {rows.length} 行</Tag>}
                </Space>
                <Table
                    className="mono-grid"
                    size="small"
                    columns={columns}
                    dataSource={dataSource}
                    pagination={{pageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100, 500]}}
                    scroll={{x: true}}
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
