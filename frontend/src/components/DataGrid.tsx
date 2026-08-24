import {useCallback, useEffect, useRef, useState} from 'react'
import {Alert, App as AntApp, Button, Divider, Input, Popconfirm, Space, Table, Tooltip, Typography} from 'antd'
import {PlusOutlined, ReloadOutlined} from '@ant-design/icons'
import {api, ddl, errMsg} from '../api'
import {quoteIdent} from '../sqlTemplates'

interface Props {
    dsId: string
    dbName: string
    tableName: string
    mysql: boolean
    pkCols: string[] // 主键列名；空 = 无主键（或视图），无法定位行，不允许编辑
}

interface OrderState {
    col: string
    dir: 'ASC' | 'DESC'
}

// 编辑态的一行。vals 是编辑中的字符串值（null = NULL），orig 是进入编辑时的快照。
// 改主键列时 WHERE 用 orig 旧值、SET 用新值，符合数据库工具的普遍行为。
interface EditRow {
    rid: number
    isNew: boolean
    deleted: boolean
    vals: (string | null)[]
    orig: (string | null)[]
}

interface GridRec {
    key: number
    cells?: unknown[]
    row?: EditRow
}

// 表数据页：浏览态服务端分页/排序 + WHERE 过滤；编辑态直接改单元格/新增行/标记删除，
// 保存时由 Go 生成 DELETE/UPDATE/INSERT（按主键定位）并逐条执行，失败即停。
// 查询复用 SQL 工作台的 ExecuteSQL 拼 LIMIT/OFFSET，过滤条件是原样拼进 WHERE 的 SQL 片段（桌面工具惯例）。
export default function DataGrid({dsId, dbName, tableName, mysql, pkCols}: Props) {
    const {message} = AntApp.useApp()
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(50)
    const [order, setOrder] = useState<OrderState | null>(null)
    const [whereInput, setWhereInput] = useState('')
    const [where, setWhere] = useState('')
    const [columns, setColumns] = useState<string[]>([])
    const [rows, setRows] = useState<unknown[][]>([])
    const [total, setTotal] = useState(0)
    const [error, setError] = useState<string | null>(null)
    const [loading, setLoading] = useState(false)
    // null = 浏览态；非 null = 编辑态（rows 快照在 vals/orig 里，可继续编辑）
    const [editRows, setEditRows] = useState<EditRow[] | null>(null)
    const [selected, setSelected] = useState<React.Key[]>([])
    const [saving, setSaving] = useState(false)
    const ridSeq = useRef(0)

    const fetchPage = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const t = quoteIdent(tableName, mysql)
            const whereClause = where.trim() ? ` WHERE ${where.trim()}` : ''
            const orderClause = order ? ` ORDER BY ${quoteIdent(order.col, mysql)} ${order.dir}` : ''
            const dataSQL = `SELECT * FROM ${t}${whereClause}${orderClause} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`
            const countSQL = `SELECT COUNT(*) FROM ${t}${whereClause}`
            const [dataRS, countRS] = await Promise.all([
                api.executeSQL(dsId, dbName, dataSQL),
                api.executeSQL(dsId, dbName, countSQL),
            ])
            for (const rs of [dataRS, countRS]) {
                const bad = rs.find(r => r.error)
                if (bad) throw new Error(bad.error)
            }
            setColumns(dataRS[0].columns ?? [])
            setRows(dataRS[0].rows ?? [])
            setTotal(Number((countRS[0].rows ?? [])[0]?.[0] ?? 0))
        } catch (e) {
            setError(errMsg(e))
        } finally {
            setLoading(false)
        }
    }, [dsId, dbName, tableName, mysql, where, order, page, pageSize])

    useEffect(() => {
        void fetchPage()
    }, [fetchPage])

    function enterEdit() {
        const snap = (c: unknown) => c == null ? null : String(c)
        setEditRows(rows.map(cells => ({
            rid: ridSeq.current++, isNew: false, deleted: false,
            vals: cells.map(snap), orig: cells.map(snap),
        })))
        setSelected([])
        setError(null)
    }

    function exitEdit() {
        setEditRows(null)
        setSelected([])
    }

    function setCell(rid: number, ci: number, v: string | null) {
        setEditRows(rs => rs?.map(r => r.rid === rid
            ? {...r, vals: r.vals.map((x, i) => i === ci ? v : x)}
            : r) ?? null)
    }

    // 值或 NULL 状态发生变化的列下标
    function diffCols(r: EditRow): number[] {
        const out: number[] = []
        r.vals.forEach((v, i) => {
            if ((v === null) !== (r.orig[i] === null) || v !== r.orig[i]) out.push(i)
        })
        return out
    }

    const pending = editRows?.reduce((n, r) =>
        n + (r.deleted || r.isNew || diffCols(r).length > 0 ? 1 : 0), 0) ?? 0

    const selRows = editRows?.filter(r => selected.includes(r.rid)) ?? []
    const allSelDeleted = selRows.length > 0 && selRows.every(r => r.deleted)

    function addRow() {
        setEditRows(rs => [...(rs ?? []), {
            rid: ridSeq.current++, isNew: true, deleted: false,
            vals: Array(columns.length).fill(''), orig: Array(columns.length).fill(''),
        }])
    }

    // 标记删除/恢复；新增行被标记删除等于丢弃，直接移出列表
    function toggleDeleteSelected() {
        const sel = new Set(selected.map(Number))
        setEditRows(rs => rs?.filter(r => !(sel.has(r.rid) && r.isNew))
            .map(r => sel.has(r.rid) ? {...r, deleted: !allSelDeleted} : r) ?? null)
        setSelected([])
    }

    // NULL 用「字段缺省」表示（wails 生成类的 val 是可选 string，null 赋不进去）
    function mkCell(col: string, v: string | null): ddl.Cell {
        const c = new ddl.Cell({col})
        if (v !== null) c.val = v
        return c
    }

    async function save() {
        if (!editRows) return
        setSaving(true)
        setError(null)
        try {
            const pkIdx = pkCols.map(p => columns.indexOf(p))
            if (pkIdx.some(i => i < 0)) {
                setError('查询结果里缺少主键列，无法定位行')
                return
            }
            // refs 与 Go 端生成顺序一一对应：删除 → 更新 → 新增
            const updates: ddl.UpdateChange[] = []
            const inserts: ddl.InsertChange[] = []
            const deletes: ddl.KeyChange[] = []
            const refs: {kind: 'del' | 'upd' | 'ins', rid: number}[] = []
            const keysOf = (r: EditRow) => pkIdx.map(i => mkCell(columns[i], r.orig[i]))
            for (const r of editRows) {
                if (r.deleted) {
                    if (!r.isNew) {
                        deletes.push(new ddl.KeyChange({keys: keysOf(r)}))
                        refs.push({kind: 'del', rid: r.rid})
                    }
                    continue
                }
                if (r.isNew) {
                    // 新增行只写填了的列，留空的交给库端默认值（自增主键留空即自增）
                    const cells: ddl.Cell[] = []
                    r.vals.forEach((v, i) => {
                        if (v !== null && v !== '') cells.push(mkCell(columns[i], v))
                    })
                    if (cells.length > 0) {
                        inserts.push(new ddl.InsertChange({cells}))
                        refs.push({kind: 'ins', rid: r.rid})
                    }
                } else {
                    const sets = diffCols(r).map(i => mkCell(columns[i], r.vals[i]))
                    if (sets.length > 0) {
                        updates.push(new ddl.UpdateChange({keys: keysOf(r), sets}))
                        refs.push({kind: 'upd', rid: r.rid})
                    }
                }
            }
            if (refs.length === 0) {
                message.info('没有需要保存的改动')
                return
            }
            let stmts: string[]
            try {
                stmts = await api.buildDataChanges(dsId, tableName,
                    new ddl.DataChanges({updates, inserts, deletes}))
            } catch (e) {
                setError(errMsg(e))
                return
            }
            if (stmts.length !== refs.length) {
                setError('生成的语句数与改动数不一致，已中止保存')
                return
            }
            // 逐条执行失败即停：已应用的落账，失败的及后面的保留在编辑状态，避免重试时重复插入
            let ok = 0
            for (; ok < stmts.length; ok++) {
                const rs = await api.executeSQL(dsId, dbName, stmts[ok])
                const bad = rs.find(r => r.error)
                if (bad) {
                    setError(`第 ${ok + 1}/${stmts.length} 条失败：${bad.error}\n语句：${bad.sql}\n前 ${ok} 条已应用，其余改动仍保留在编辑状态`)
                    break
                }
            }
            const applied = new Map(refs.slice(0, ok).map(x => [x.rid, x.kind] as const))
            setEditRows(rs => (rs ?? [])
                .filter(r => applied.get(r.rid) !== 'del')
                .map(r => applied.has(r.rid) ? {...r, isNew: false, deleted: false, orig: [...r.vals]} : r))
            if (ok === stmts.length) {
                message.success(`已保存 ${stmts.length} 处改动`)
                exitEdit()
                void fetchPage()
            }
        } finally {
            setSaving(false)
        }
    }

    const editing = editRows !== null

    function renderCell(rec: GridRec, ci: number) {
        const r = rec.row
        if (!r) {
            const v = rec.cells?.[ci]
            return v == null
                ? <span style={{color: '#bfbfbf'}}>NULL</span>
                : String(v)
        }
        if (r.deleted) {
            const v = r.vals[ci]
            return <del style={{color: '#bfbfbf'}}>{v == null || v === '' ? 'NULL' : v}</del>
        }
        const v = r.vals[ci]
        return (
            <Input
                size="small"
                variant="borderless"
                style={{padding: 0}}
                value={v ?? ''}
                disabled={v === null}
                placeholder={v === null ? 'NULL' : ''}
                onChange={e => setCell(r.rid, ci, e.target.value)}
                suffix={(
                    <a
                        onClick={() => setCell(r.rid, ci, v === null ? '' : null)}
                        style={{fontSize: 10, color: v === null ? '#1677ff' : '#bfbfbf'}}
                        title="设为 / 取消 NULL"
                    >∅</a>
                )}
            />
        )
    }

    const gridColumns = columns.map((c, ci) => ({
        title: c,
        key: c,
        ellipsis: true,
        sorter: !editing,
        sortOrder: order?.col === c ? (order.dir === 'ASC' ? 'ascend' as const : 'descend' as const) : undefined,
        render: (_v: unknown, rec: GridRec) => renderCell(rec, ci),
    }))
    const dataSource: GridRec[] = editing
        ? editRows!.map(r => ({key: r.rid, row: r}))
        : rows.map((cells, i) => ({key: i, cells}))

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', gap: 8}}>
            <Space wrap>
                <Input.Search
                    allowClear
                    disabled={editing}
                    style={{width: 340}}
                    placeholder="过滤条件（SQL WHERE 片段，如 id > 100）"
                    value={whereInput}
                    onChange={e => setWhereInput(e.target.value)}
                    onSearch={v => {
                        setWhere(v)
                        setPage(1)
                    }}
                />
                <Button icon={<ReloadOutlined/>} disabled={editing} onClick={() => void fetchPage()}>刷新</Button>
                <Typography.Text type="secondary">共 {editing ? editRows!.length : total} 行</Typography.Text>
                <Divider type="vertical"/>
                {!editing ? (
                    <Tooltip title={pkCols.length ? '' : '没有主键（或视图），无法定位行，不能编辑'}>
                        <Button disabled={pkCols.length === 0} onClick={enterEdit}>编辑数据</Button>
                    </Tooltip>
                ) : (
                    <>
                        <Button icon={<PlusOutlined/>} disabled={saving} onClick={addRow}>新增行</Button>
                        <Button disabled={saving || selRows.length === 0} onClick={toggleDeleteSelected}>
                            {allSelDeleted ? `恢复选中 (${selRows.length})` : `删除选中 (${selRows.length})`}
                        </Button>
                        <Button type="primary" loading={saving} disabled={pending === 0} onClick={() => void save()}>
                            保存{pending > 0 ? ` (${pending})` : ''}
                        </Button>
                        {pending > 0 ? (
                            <Popconfirm title="放弃未保存的修改？" onConfirm={exitEdit}>
                                <Button danger disabled={saving}>放弃</Button>
                            </Popconfirm>
                        ) : (
                            <Button disabled={saving} onClick={exitEdit}>退出编辑</Button>
                        )}
                    </>
                )}
            </Space>
            {error && <Alert type="error" showIcon style={{whiteSpace: 'pre-wrap'}} message={error}/>}
            <div style={{flex: 1, minHeight: 0, overflow: 'auto'}}>
                <Table<GridRec>
                    size="small"
                    loading={loading}
                    columns={gridColumns}
                    dataSource={dataSource}
                    scroll={{x: true}}
                    rowSelection={editing ? {selectedRowKeys: selected, onChange: setSelected} : undefined}
                    pagination={editing ? false : {
                        current: page,
                        pageSize,
                        total,
                        size: 'small',
                        showSizeChanger: true,
                        pageSizeOptions: [50, 100, 200, 500],
                    }}
                    onChange={(pag, _filters, sorterRaw) => {
                        if (editing) return
                        if (pag.pageSize && pag.pageSize !== pageSize) {
                            setPageSize(pag.pageSize)
                            setPage(1)
                        } else if (pag.current && pag.current !== page) {
                            setPage(pag.current)
                        }
                        const s = Array.isArray(sorterRaw) ? sorterRaw[0] : sorterRaw
                        if (s && s.order && s.columnKey != null) {
                            setOrder({col: String(s.columnKey), dir: s.order === 'ascend' ? 'ASC' : 'DESC'})
                        } else {
                            setOrder(null)
                        }
                    }}
                />
            </div>
        </div>
    )
}
