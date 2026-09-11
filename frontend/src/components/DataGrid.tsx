import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import type {ComponentProps} from 'react'
import {Alert, App as AntApp, Button, Divider, Space, Table, Tooltip, Typography, type TableProps} from 'antd'
import {CheckOutlined, CloseOutlined, PlusOutlined, ReloadOutlined} from '@ant-design/icons'
import {api, ddl, errMsg, ForeignKey} from '../api'
import {CellEditModal, ResizableTh, cellStr, mkCell, useColResize} from './GridShared'
import WhereInput from './WhereInput'
import type {Dialect} from '../sqlTemplates'
import {quoteIdent} from '../sqlTemplates'

interface Props {
    dsId: string
    dbName: string
    tableName: string
    dialect: Dialect
    pkCols: string[] // 主键列名；空 = 无主键（或视图）。改值/删行需要主键定位，新增行不需要
    colTypes: Record<string, string> // 列名 → 列类型（MySQL COLUMN_TYPE / SQLite、PG 完整类型），编辑器分派用
    fks: ForeignKey[] // 表上声明的外键：右键单元格按列匹配，提供跳转引用表的入口
    locate?: {where: string} // 关联跳转带来的过滤条件，对象每次新建（重复跳转同一表也会重新应用）
    onOpenRef: (t: {dbName: string, tableName: string}, where: string) => void // 跳转引用表并按外键值定位行
}

interface OrderState {
    col: string
    dir: 'ASC' | 'DESC'
}

// 待插入的新行：本地草稿，点行尾 ✓ 才入库
interface NewRow {
    rid: number
    vals: (string | null)[]
}

interface GridRec {
    key: string
    ri?: number // 服务端行下标（当前页 rows 第几行）
    row?: NewRow
}

// 表数据页：双击/右键单元格在居中模态窗中改值，编辑控件按列类型分派（文本域/日期时间/
// 枚举下拉/数字/布尔，见 GridShared.pickEditor），保存时弹确认框展示 SQL 后执行；新增一行
// 按钮在列表末尾追加草稿行，草稿单元格走同一个编辑模态窗（本地落值不出 SQL，行尾 ✓ 才
// 入库），勾选行删除（确认后立即执行）。列宽按内容自适应、单列封顶、总宽不超
// 视口（可拖拽微调，总宽恒定）。SQL 由 Go 按主键生成；查询复用 ExecuteSQL 拼 LIMIT/OFFSET，
// 过滤条件是原样拼进 WHERE 的 SQL 片段（桌面工具惯例），输入框（WhereInput）带当前表
// 字段联想与 SQL 关键词联想，WHERE 前缀已内置无需输入。
export default function DataGrid({dsId, dbName, tableName, dialect, pkCols, colTypes, fks, locate, onOpenRef}: Props) {
    const {message, modal} = AntApp.useApp()
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(50)
    const [order, setOrder] = useState<OrderState | null>(null)
    // 初值取关联跳转带来的定位条件（若跳转打开）：首个查询直接带过滤，不闪未过滤的一页
    const initWhere = locate === undefined ? '' : locate.where
    const [whereInput, setWhereInput] = useState(initWhere)
    const [where, setWhere] = useState(initWhere)
    const [columns, setColumns] = useState<string[]>([])
    const [rows, setRows] = useState<unknown[][]>([])
    const [total, setTotal] = useState(0)
    const [error, setError] = useState<string | null>(null)
    const [loading, setLoading] = useState(false)
    const [newRows, setNewRows] = useState<NewRow[]>([])
    const [selected, setSelected] = useState<React.Key[]>([])
    // 正在编辑的单元格（模态窗）：服务端行（ri）或新增草稿行（rid）+ 列下标；编辑值与
    // 「写为 NULL」状态由 GridShared.CellEditModal 自持
    const [editing, setEditing] = useState<{ri: number, ci: number} | {rid: number, ci: number} | null>(null)
    // 单元格右键菜单：屏幕坐标 + 目标单元格（服务端行或草稿行）
    const [ctxMenu, setCtxMenu] = useState<{x: number, y: number, ci: number} & ({ri: number} | {rid: number}) | null>(null)
    const ridSeq = useRef(0)
    // 当前表的列名（过滤框字段联想的数据源）；依赖 colTypes 身份，随表结构重建
    const tableCols = useMemo(() => Object.keys(colTypes), [colTypes])

    // Esc 关闭右键菜单（规范：所有浮层支持 Esc）
    useEffect(() => {
        if (ctxMenu === null) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setCtxMenu(null)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [ctxMenu])

    // 关联跳转定位：别的表右键「跳转」打开本表时，把外键过滤条件灌进 WHERE 并回第一页。
    // locate 由外部每次跳转新建对象，跳同一张表/同一值也会重新应用
    useEffect(() => {
        if (locate === undefined) return
        setWhereInput(locate.where)
        setWhere(locate.where)
        setPage(1)
    }, [locate])

    // 列宽：自适应 + 拖拽微调见 GridShared.useColResize；勾选列 32px、行尾操作列 84px 是
    // 不参与自适应的固定宽，结果集变化（列集变了、出现/消失草稿行）时重置手工列宽
    const colSig = columns.join('\u0000') + (newRows.length > 0 ? '|ops' : '')
    const {boxRef, widthOf, startColResize} = useColResize(columns, rows, colSig, 32 + (newRows.length > 0 ? 84 : 0), 1)

    const fetchPage = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const t = quoteIdent(tableName, dialect)
            const whereClause = where.trim() ? ` WHERE ${where.trim()}` : ''
            const orderClause = order ? ` ORDER BY ${quoteIdent(order.col, dialect)} ${order.dir}` : ''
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
    }, [dsId, dbName, tableName, dialect, where, order, page, pageSize])

    useEffect(() => {
        void fetchPage()
    }, [fetchPage])

    // 主键列在结果集中的下标；对不上（理论上不会）返回 null
    function pkIndex(): number[] | null {
        const idx = pkCols.map(p => columns.indexOf(p))
        return idx.some(i => i < 0) ? null : idx
    }

    // 主键定位只对服务端行有意义：草稿行不出 SQL，无主键表也允许编辑草稿
    function openCell(t: {ri: number, ci: number} | {rid: number, ci: number}) {
        if ('ri' in t && pkCols.length === 0) {
            message.info('该表没有主键（或是视图），无法定位行，不能改值')
            return
        }
        setEditing(t)
    }

    // 模态窗「保存」：草稿行本地落值即关（SQL 在行尾 ✓ 时才生成）；服务端行没改动静默关闭，
    // 有改动弹 SQL 确认后执行，确认框取消时保留编辑窗继续改
    async function saveCellEdit(v: string | null) {
        if (!editing) return
        if ('rid' in editing) {
            setNewCell(editing.rid, editing.ci, v)
            setEditing(null)
            return
        }
        const {ri, ci} = editing
        const origNorm = cellStr(rows[ri]?.[ci])
        // 原 NULL 且留空 = 保持 NULL 不动，不产生语句
        const commitVal = v === '' && origNorm === null ? null : v
        if (commitVal === origNorm) {
            setEditing(null)
            return
        }
        const pkIdx = pkIndex()
        if (!pkIdx) {
            message.error('查询结果里缺少主键列，无法定位行')
            return
        }
        const keys = pkIdx.map(i => mkCell(columns[i], cellStr(rows[ri][i])))
        let stmts: string[]
        try {
            stmts = await api.buildDataChanges(dsId, tableName, new ddl.DataChanges({
                updates: [new ddl.UpdateChange({keys, sets: [mkCell(columns[ci], commitVal)]})],
            }))
        } catch (e) {
            setError(errMsg(e))
            return
        }
        modal.confirm({
            title: '确认修改这一格？',
            width: 640,
            content: <pre className="sql-preview">{stmts.join('\n')}</pre>,
            okText: '执行',
            cancelText: '取消',
            onOk: async () => {
                const rs = await api.executeSQL(dsId, dbName, stmts[0])
                const bad = rs.find(r => r.error)
                if (bad) {
                    message.error(`修改失败：${bad.error}`)
                    return
                }
                setEditing(null)
                message.success('已修改')
                void fetchPage()
            },
        })
    }

    function addRow() {
        setNewRows(ns => [...ns, {rid: ridSeq.current++, vals: Array(columns.length).fill('')}])
    }

    function setNewCell(rid: number, ci: number, v: string | null) {
        setNewRows(ns => ns.map(r => r.rid === rid
            ? {...r, vals: r.vals.map((x, i) => i === ci ? v : x)}
            : r))
    }

    // 行尾 ✓：整行入库。留空的列不写入（交给库端默认值/自增），∅ 显式指定的写 NULL
    async function insertNew(rid: number) {
        const r = newRows.find(x => x.rid === rid)
        if (!r) return
        const cells: ddl.Cell[] = []
        r.vals.forEach((v, i) => {
            if (v === null || v !== '') cells.push(mkCell(columns[i], v))
        })
        if (cells.length === 0) {
            message.info('这一行还没有填任何内容')
            return
        }
        let stmts: string[]
        try {
            stmts = await api.buildDataChanges(dsId, tableName, new ddl.DataChanges({
                inserts: [new ddl.InsertChange({cells})],
            }))
        } catch (e) {
            setError(errMsg(e))
            return
        }
        modal.confirm({
            title: '确认插入这一行？',
            width: 640,
            content: <pre className="sql-preview">{stmts.join('\n')}</pre>,
            okText: '执行',
            cancelText: '取消',
            onOk: async () => {
                const rs = await api.executeSQL(dsId, dbName, stmts[0])
                const bad = rs.find(x => x.error)
                if (bad) {
                    message.error(`插入失败：${bad.error}`)
                    return
                }
                setNewRows(ns => ns.filter(x => x.rid !== rid))
                message.success('已插入')
                void fetchPage()
            },
        })
    }

    // 勾选删除：新增草稿行只是本地移除；服务端行生成 DELETE，确认后立即执行
    async function deleteSelected() {
        const selSet = new Set(selected.map(String))
        const serverRi = rows.map((_, i) => i).filter(i => selSet.has(`r${i}`))
        const newSel = newRows.filter(r => selSet.has(`n${r.rid}`))
        if (serverRi.length === 0) {
            if (newSel.length > 0) {
                setNewRows(ns => ns.filter(r => !selSet.has(`n${r.rid}`)))
                setSelected([])
                message.info('已移除未插入的新增行')
            }
            return
        }
        const pkIdx = pkIndex()
        if (!pkIdx) {
            message.error('查询结果里缺少主键列，无法定位行')
            return
        }
        const deletes = serverRi.map(ri => new ddl.KeyChange({
            keys: pkIdx.map(i => mkCell(columns[i], cellStr(rows[ri][i]))),
        }))
        let stmts: string[]
        try {
            stmts = await api.buildDataChanges(dsId, tableName, new ddl.DataChanges({deletes}))
        } catch (e) {
            setError(errMsg(e))
            return
        }
        modal.confirm({
            title: `确认删除选中的 ${serverRi.length} 行？`,
            width: 640,
            content: <pre className="sql-preview">{stmts.join('\n')}</pre>,
            okText: '执行',
            cancelText: '取消',
            onOk: async () => {
                if (newSel.length > 0) {
                    setNewRows(ns => ns.filter(r => !selSet.has(`n${r.rid}`)))
                }
                setSelected([])
                const rs = await api.executeSQL(dsId, dbName, stmts.join('\n'))
                const bad = rs.find(x => x.error)
                if (bad) {
                    message.error(`删除中断：${bad.error}\n已执行的生效，列表将刷新为真实状态`)
                } else {
                    message.success('已删除')
                }
                void fetchPage()
            },
        })
    }

    // 拼引用表的定位条件：外键各列取当前行的值（复合外键逐列 AND）；任一值为 NULL 则引用悬空，
    // 返回 null 不提供跳转入口。值按字符串字面量转义（两库都接受 '' 转义，数值列会按亲和性比较）
    function refWhere(fk: ForeignKey, ri: number): string | null {
        const parts: string[] = []
        for (let i = 0; i < fk.columns.length; i++) {
            const ci = columns.indexOf(fk.columns[i])
            if (ci < 0) return null
            const v = cellStr(rows[ri]?.[ci])
            if (v === null) return null
            parts.push(`${quoteIdent(fk.refColumns[i], dialect)} = '${v.replaceAll("'", "''")}'`)
        }
        return parts.join(' AND ')
    }

    function serverCell(ri: number, ci: number) {
        const v = rows[ri]?.[ci]
        return (
            <span
                style={{display: 'block'}}
                title={v == null ? undefined : String(v)}
                onDoubleClick={() => openCell({ri, ci})}
                onContextMenu={e => {
                    e.preventDefault()
                    setCtxMenu({x: e.clientX, y: e.clientY, ri, ci})
                }}
            >
                {v == null ? <span style={{color: 'var(--text-3)'}}>NULL</span> : String(v)}
            </span>
        )
    }

    // 草稿单元格与服务端单元格同一交互：双击/右键弹同一个编辑模态窗；'' = 未填（入库时
    // 跳过，交给库端默认值/自增），NULL = 显式写 NULL，与服务端行显示一致
    function newCell(r: NewRow, ci: number) {
        const v = r.vals[ci]
        return (
            <span
                style={{display: 'block'}}
                title={v == null ? undefined : v === '' ? '双击输入' : v}
                onDoubleClick={() => openCell({rid: r.rid, ci})}
                onContextMenu={e => {
                    e.preventDefault()
                    setCtxMenu({x: e.clientX, y: e.clientY, rid: r.rid, ci})
                }}
            >
                {v === null
                    ? <span style={{color: 'var(--text-3)'}}>NULL</span>
                    : v === ''
                        ? <span style={{color: 'var(--text-3)'}}>双击输入</span>
                        : v}
            </span>
        )
    }

    const gridColumns: TableProps<GridRec>['columns'] = [
        ...columns.map((c, ci) => ({
            title: c,
            key: c,
            width: widthOf(ci),
            ellipsis: true,
            sorter: true,
            sortOrder: order?.col === c ? (order.dir === 'ASC' ? 'ascend' as const : 'descend' as const) : undefined,
            render: (_v: unknown, rec: GridRec) => rec.row ? newCell(rec.row, ci) : serverCell(rec.ri!, ci),
        })),
        ...(newRows.length > 0 ? [{
            key: '__newrow_ops',
            title: '',
            width: widthOf(columns.length, 84),
            fixed: 'right' as const,
            render: (_v: unknown, rec: GridRec) => rec.row ? (
                <Space size={0}>
                    <Button type="link" size="small" icon={<CheckOutlined/>}
                            style={{color: 'var(--ok)'}}
                            title="确认插入这一行"
                            onClick={() => void insertNew(rec.row!.rid)}/>
                    <Button type="link" size="small" icon={<CloseOutlined/>} danger
                            title="丢弃这一行"
                            onClick={() => setNewRows(ns => ns.filter(x => x.rid !== rec.row!.rid))}/>
                </Space>
            ) : null,
        }] : []),
    ]
    const dataSource: GridRec[] = [
        ...rows.map((_, i) => ({key: `r${i}`, ri: i})),
        ...newRows.map(r => ({key: `n${r.rid}`, row: r})),
    ]
    const selCount = selected.length
    // 右键菜单的关联跳转项：当前列参与的外键 × 行内各外键列的值（悬空引用不提供），
    // 只对服务端行（跳转按已入库的行值定位，草稿行没有）；顺带算菜单贴边收窄坐标——
    // 宽 200（标签「跳转 <表名>」留量），高按条目数算（padding 12 + 每条 30）
    const ctxJumps: {fk: ForeignKey, where: string}[] = []
    let ctxMenuLeft = 0
    let ctxMenuTop = 0
    // 复制项取的值：草稿行取草稿值，服务端行取行值（NULL 显示为 'NULL' 文本）
    const ctxVal: string | null = ctxMenu === null ? null
        : 'rid' in ctxMenu
            ? newRows.find(r => r.rid === ctxMenu.rid)?.vals[ctxMenu.ci] ?? null
            : cellStr(rows[ctxMenu.ri]?.[ctxMenu.ci])
    if (ctxMenu !== null) {
        if ('ri' in ctxMenu) {
            for (const fk of fks) {
                if (!fk.columns.includes(columns[ctxMenu.ci])) continue
                const w = refWhere(fk, ctxMenu.ri)
                if (w !== null) ctxJumps.push({fk, where: w})
            }
        }
        const menuW = 200
        const menuH = 12 + 30 * (2 + ctxJumps.length)
        ctxMenuLeft = Math.min(ctxMenu.x, window.innerWidth - menuW)
        ctxMenuTop = Math.min(ctxMenu.y, window.innerHeight - menuH)
    }

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', gap: 8}}>
            <Space wrap>
                <WhereInput
                    dialect={dialect}
                    dbName={dbName}
                    tableName={tableName}
                    columns={tableCols}
                    value={whereInput}
                    onChange={setWhereInput}
                    onApply={() => {
                        setWhere(whereInput)
                        setPage(1)
                    }}
                />
                <Button icon={<ReloadOutlined/>} onClick={() => void fetchPage()}>刷新</Button>
                <Typography.Text type="secondary">
                    共 {total} 行{newRows.length > 0 ? `（另有 ${newRows.length} 行待插入）` : ''}
                </Typography.Text>
                <Divider type="vertical"/>
                <Button icon={<PlusOutlined/>} onClick={addRow}>新增一行</Button>
                <Tooltip title={pkCols.length ? '' : '没有主键（或视图），无法定位行，不能删除'}>
                    <Button danger disabled={selCount === 0 || pkCols.length === 0} onClick={() => void deleteSelected()}>
                        删除选中{selCount > 0 ? ` (${selCount})` : ''}
                    </Button>
                </Tooltip>
                <Typography.Text type="secondary">双击或右键编辑单元格</Typography.Text>
            </Space>
            {error && <Alert type="error" showIcon style={{whiteSpace: 'pre-wrap'}} message={error}/>}
            <div ref={boxRef} style={{flex: 1, minHeight: 0, overflow: 'auto'}}>
                <Table<GridRec>
                    className="mono-grid"
                    size="small"
                    loading={loading}
                    columns={gridColumns}
                    dataSource={dataSource}
                    scroll={{x: true}}
                    components={{header: {cell: (props: ComponentProps<'th'>) => (
                        <ResizableTh {...props} onColResize={startColResize}/>
                    )}}}
                    rowSelection={{selectedRowKeys: selected, onChange: setSelected}}
                    pagination={{
                        current: page,
                        pageSize,
                        total,
                        size: 'small',
                        showSizeChanger: true,
                        pageSizeOptions: [50, 100, 200, 500],
                    }}
                    onChange={(pag, _filters, sorterRaw) => {
                        setSelected([]) // 行 key 是当前页下标，翻页/重排后清空选择避免误删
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
            {ctxMenu !== null && (
                <>
                    {/* 全屏透明遮罩：点空白/再右键关闭菜单 */}
                    <div style={{position: 'fixed', inset: 0, zIndex: 1000}}
                         onClick={() => setCtxMenu(null)}
                         onContextMenu={e => {
                             e.preventDefault()
                             setCtxMenu(null)
                         }}/>
                    <div className="ctx-menu" style={{
                        position: 'fixed',
                        left: ctxMenuLeft,
                        top: ctxMenuTop,
                        // 菜单从光标点「长出来」：origin 对齐右键落点（含贴边收窄后的偏移）
                        transformOrigin: `${ctxMenu.x - ctxMenuLeft}px ${ctxMenu.y - ctxMenuTop}px`,
                    }}>
                        <div className="ctx-item" onClick={() => {
                            const t = 'rid' in ctxMenu
                                ? {rid: ctxMenu.rid, ci: ctxMenu.ci}
                                : {ri: ctxMenu.ri, ci: ctxMenu.ci}
                            setCtxMenu(null)
                            openCell(t)
                        }}>编辑</div>
                        <div className="ctx-item" onClick={() => {
                            void navigator.clipboard.writeText(ctxVal ?? 'NULL')
                            setCtxMenu(null)
                            message.success('已复制')
                        }}>复制单元格值</div>
                        {ctxJumps.map(({fk, where}) => (
                            <div key={fk.name} className="ctx-item" title={`过滤条件：${where}`}
                                 onClick={() => {
                                     setCtxMenu(null)
                                     onOpenRef({dbName: fk.refSchema, tableName: fk.refTable}, where)
                                 }}>
                                跳转 {fk.refTable}
                            </div>
                        ))}
                    </div>
                </>
            )}
            <CellEditModal
                open={editing !== null}
                title={editing ? `编辑 ${tableName} · ${columns[editing.ci]}` : ''}
                dbType={editing ? colTypes[columns[editing.ci]] : undefined}
                orig={editing
                    ? 'rid' in editing
                        ? newRows.find(r => r.rid === editing.rid)?.vals[editing.ci] ?? null
                        : cellStr(rows[editing.ri]?.[editing.ci])
                    : null}
                onCancel={() => setEditing(null)}
                onSave={v => void saveCellEdit(v)}
            />
        </div>
    )
}
