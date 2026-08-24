import {useCallback, useEffect, useState} from 'react'
import {Alert, Button, Input, Space, Table, Typography} from 'antd'
import {ReloadOutlined} from '@ant-design/icons'
import {api, errMsg} from '../api'
import {quoteIdent} from '../sqlTemplates'

interface Props {
    dsId: string
    dbName: string
    tableName: string
    mysql: boolean
}

interface OrderState {
    col: string
    dir: 'ASC' | 'DESC'
}

// 表数据页：服务端分页/排序 + WHERE 条件过滤。
// 直接复用 SQL 工作台的 ExecuteSQL 拼 LIMIT/OFFSET 查询，计数用 SELECT COUNT(*) 同一条件。
// 过滤条件是原样拼进 WHERE 的 SQL 片段（桌面工具惯例，用户本来就有全量 SQL 权限）。
export default function DataGrid({dsId, dbName, tableName, mysql}: Props) {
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

    const gridColumns = columns.map((c, ci) => ({
        title: c,
        key: c,
        dataIndex: ['cells', ci],
        ellipsis: true,
        sorter: true,
        sortOrder: order?.col === c ? (order.dir === 'ASC' ? 'ascend' as const : 'descend' as const) : undefined,
        render: (v: unknown) => v == null
            ? <span style={{color: '#bfbfbf'}}>NULL</span>
            : String(v),
    }))
    const dataSource = rows.map((cells, i) => ({key: i, cells}))

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', gap: 8}}>
            <Space wrap>
                <Input.Search
                    allowClear
                    style={{width: 340}}
                    placeholder="过滤条件（SQL WHERE 片段，如 id > 100）"
                    value={whereInput}
                    onChange={e => setWhereInput(e.target.value)}
                    onSearch={v => {
                        setWhere(v)
                        setPage(1)
                    }}
                />
                <Button icon={<ReloadOutlined/>} onClick={() => void fetchPage()}>刷新</Button>
                <Typography.Text type="secondary">共 {total} 行</Typography.Text>
            </Space>
            {error && <Alert type="error" showIcon message={error}/>}
            <div style={{flex: 1, minHeight: 0, overflow: 'auto'}}>
                <Table
                    size="small"
                    loading={loading}
                    columns={gridColumns}
                    dataSource={dataSource}
                    scroll={{x: true}}
                    pagination={{
                        current: page,
                        pageSize,
                        total,
                        size: 'small',
                        showSizeChanger: true,
                        pageSizeOptions: [50, 100, 200, 500],
                    }}
                    onChange={(pag, _filters, sorterRaw) => {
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
