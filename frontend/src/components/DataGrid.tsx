import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import type {ComponentProps, MouseEvent as ReactMouseEvent} from 'react'
import {Alert, App as AntApp, Button, DatePicker, Divider, Input, InputNumber, Modal, Select, Space, Switch, Table, TimePicker, Tooltip, Typography, type TableProps} from 'antd'
import {CheckOutlined, CloseOutlined, CompressOutlined, ExpandOutlined, PlusOutlined, ReloadOutlined} from '@ant-design/icons'
import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat'
import {api, ddl, errMsg, ForeignKey} from '../api'
import {quoteIdent} from '../sqlTemplates'

dayjs.extend(customParseFormat)

// 列宽下限：再窄数字/图标就完全不可见了
const COL_MIN_W = 20
// 自动列宽：单元格内容再长单列也不超过 COL_MAX_W；超视口时整体压缩的地板与估宽字符系数
const COL_MAX_W = 280
const COL_AUTO_MIN = 70
const COL_FIT_FLOOR = 48
const CHAR_W = 7.5

// 列头单元格：右缘 6px 拖拽把手（勾选列与最后一列由 CSS 隐藏把手，总宽因此恒定不变）
function ResizableTh({onColResize, children, ...rest}: ComponentProps<'th'> & {
    onColResize?: (th: HTMLTableCellElement, e: ReactMouseEvent<HTMLSpanElement>) => void
}) {
    const ref = useRef<HTMLTableCellElement>(null)
    return (
        <th {...rest} ref={ref}>
            {children}
            <span
                className="col-resizer"
                onMouseDown={e => {
                    e.preventDefault()
                    e.stopPropagation()
                    if (ref.current) onColResize?.(ref.current, e)
                }}
                onClick={e => e.stopPropagation() /* 拖完的 click 不触发排序 */}
            />
        </th>
    )
}

interface Props {
    dsId: string
    dbName: string
    tableName: string
    mysql: boolean
    pkCols: string[] // 主键列名；空 = 无主键（或视图）。改值/删行需要主键定位，新增行不需要
    colTypes: Record<string, string> // 列名 → 列类型（MySQL COLUMN_TYPE / SQLite 声明类型），编辑器分派用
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

// 结果集单元格值 → 字符串（null 保持 null，表示 SQL NULL）
const cellStr = (v: unknown): string | null => v == null ? null : String(v)

// —— 单元格编辑器分派：列类型 → 编辑组件 ——

interface EditorSpec {
    kind: 'text' | 'enum' | 'set' | 'date' | 'datetime' | 'time' | 'number' | 'bool'
    options?: string[] // enum/set 的候选值（MySQL COLUMN_TYPE 括号里的值列表）
    fmt?: string // 日期时间列的解析/输出格式（与库内存储格式一致）
}

const NUM_BASES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint',
    'decimal', 'numeric', 'float', 'double', 'real', 'bit', 'year'])
const NUM_RE = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/

// MySQL COLUMN_TYPE（enum('a','b') 自带值列表）或 SQLite 声明类型 → 编辑器。
// 原值和组件互转不了（零日期、超大 TIME、NUMERIC 列存了文本、tinyint(1) 存了 2）
// 一律退回文本域：宁可朴素编辑，也不让组件悄悄改写用户数据。
function pickEditor(dbType: string | undefined, cur: string | null): EditorSpec {
    const t = (dbType ?? '').trim().toLowerCase()
    const base = t.split(/[\s(]/)[0] // 丢掉 unsigned/zerofill 修饰与括号参数，取类型主体
    const args = /\(([^)]*)\)/.exec(t)?.[1] ?? ''
    if (base === 'enum' || base === 'set') {
        const options: string[] = []
        const re = /'((?:[^']|'')*)'/g
        let m: RegExpExecArray | null
        while ((m = re.exec(args))) options.push(m[1].replace(/''/g, "'"))
        if (options.length > 0) return {kind: base, options}
    }
    if (base === 'timestamp' || base === 'datetime' || base === 'date' || base === 'time') {
        const kind = base === 'timestamp' ? 'datetime' : base
        const fmt = kind === 'date' ? 'YYYY-MM-DD' : kind === 'time' ? 'HH:mm:ss' : 'YYYY-MM-DD HH:mm:ss'
        // 严格解析：零日期、带残秒、超大 TIME 等格式不符的值进不了时间组件
        if (cur === null || cur === '' || dayjs(cur, fmt, true).isValid()) return {kind, fmt}
        return {kind: 'text'}
    }
    if (base === 'bool' || base === 'boolean' || (base === 'tinyint' && args === '1') || (base === 'bit' && args === '1')) {
        return cur === null || cur === '' || cur === '0' || cur === '1' ? {kind: 'bool'} : {kind: 'number'}
    }
    if (NUM_BASES.has(base)) {
        return cur === null || cur === '' || NUM_RE.test(cur) ? {kind: 'number'} : {kind: 'text'}
    }
    return {kind: 'text'}
}

// 表数据页：双击/右键单元格在居中模态窗中改值，编辑控件按列类型分派（文本域/日期时间/
// 枚举下拉/数字/布尔，见 pickEditor），保存时弹确认框展示 SQL 后执行；新增一行按钮在
// 列表末尾追加草稿行，勾选行删除（确认后立即执行）。列宽按内容自适应、单列封顶、总宽不超
// 视口（可拖拽微调，总宽恒定）。SQL 由 Go 按主键生成；查询复用 ExecuteSQL 拼 LIMIT/OFFSET，
// 过滤条件是原样拼进 WHERE 的 SQL 片段（桌面工具惯例）。
export default function DataGrid({dsId, dbName, tableName, mysql, pkCols, colTypes, fks, locate, onOpenRef}: Props) {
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
    // 正在编辑的单元格（模态窗）：rows 的行下标 + 列下标；editVal 为 null 表示本次要写成 NULL
    const [editing, setEditing] = useState<{ri: number, ci: number} | null>(null)
    const [editVal, setEditVal] = useState<string | null>(null)
    // 编辑窗最大化（长文本编辑用），每次打开新单元格都回到普通大小
    const [editMax, setEditMax] = useState(false)
    // 单元格右键菜单：屏幕坐标 + 目标单元格
    const [ctxMenu, setCtxMenu] = useState<{x: number, y: number, ri: number, ci: number} | null>(null)
    const ridSeq = useRef(0)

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

    // 手工列宽（下标对应 gridColumns）。拖列头右缘调整：相邻两列此消彼长、表格总宽不变；
    // 首次拖动时把全部列宽从 DOM 实测后固定（colgroup 直接改像素，零 React 渲染），松手一次性写回 state
    const [colWidths, setColWidths] = useState<Record<number, number>>({})
    const colSig = columns.join('\u0000') + (newRows.length > 0 ? '|ops' : '')
    useEffect(() => {
        setColWidths({})
    }, [colSig])

    // 中栏视口宽度（分栏可拖，ResizeObserver 跟踪）——表格总宽的上限
    const boxRef = useRef<HTMLDivElement>(null)
    const [boxW, setBoxW] = useState(0)
    useEffect(() => {
        const el = boxRef.current
        if (!el) return
        const ro = new ResizeObserver(() => setBoxW(el.clientWidth))
        ro.observe(el)
        setBoxW(el.clientWidth)
        return () => ro.disconnect()
    }, [])

    // 自动列宽：按列头与单元格内容估宽，单列封顶 COL_MAX_W；总宽超出视口时按比例压缩，
    // 压到地板仍放不下（几十列的宽表）才出横向滚动。拖拽过的列以 colWidths 为准，总宽不变。
    const autoWidths = useMemo(() => {
        const fixed = 32 + (newRows.length > 0 ? 84 : 0)
        const lens = columns.map((c, ci) => {
            let max = c.length
            for (const r of rows) {
                const v = r[ci]
                if (v != null) max = Math.max(max, Math.min(String(v).length, 40))
            }
            return max
        })
        const ws = lens.map(l => Math.min(COL_MAX_W, Math.max(COL_AUTO_MIN, Math.round(l * CHAR_W) + 26)))
        const avail = boxW - fixed - 2
        const sum = ws.reduce((a, b) => a + b, 0)
        if (avail > 0 && sum > avail) {
            const k = avail / sum
            return ws.map(w => Math.max(COL_FIT_FLOOR, Math.round(w * k)))
        }
        return ws
    }, [columns, rows, boxW, newRows.length])

    const startColResize = useCallback((th: HTMLTableCellElement, e: ReactMouseEvent<HTMLSpanElement>) => {
        const table = th.closest('table')
        if (!table) return
        const ths = Array.from(table.querySelectorAll('thead th')) as HTMLTableCellElement[]
        const cols = Array.from(table.querySelectorAll('colgroup col')) as HTMLTableColElement[]
        const i = ths.indexOf(th)
        const j = i + 1
        if (i <= 0 || j >= ths.length) return // 第 0 个 th 是勾选列；末列没有把手
        // 实测全部列宽并固定到 colgroup，之后的「总宽不变」才有像素级基准
        const widths = ths.map(t => t.getBoundingClientRect().width)
        widths.forEach((w, k) => {
            if (cols[k]) cols[k].style.width = `${w}px`
        })
        const pair = widths[i] + widths[j]
        const startX = e.clientX
        let wi = widths[i]
        let raf = 0
        document.body.classList.add('col-resizing')
        const place = () => {
            raf = 0
            if (cols[i]) cols[i].style.width = `${wi}px`
            if (cols[j]) cols[j].style.width = `${pair - wi}px`
        }
        const move = (ev: globalThis.MouseEvent) => {
            wi = Math.min(pair - COL_MIN_W, Math.max(COL_MIN_W, widths[i] + ev.clientX - startX))
            if (raf === 0) raf = requestAnimationFrame(place)
        }
        const up = () => {
            window.removeEventListener('mousemove', move)
            window.removeEventListener('mouseup', up)
            document.body.classList.remove('col-resizing')
            if (raf !== 0) cancelAnimationFrame(raf)
            // 写回 state：th 下标 - 1 = gridColumns 下标（第 0 个 th 是勾选列）
            setColWidths(() => {
                const m: Record<number, number> = {}
                widths.forEach((w, k) => {
                    if (k > 0) m[k - 1] = k === i ? wi : (k === j ? pair - wi : w)
                })
                return m
            })
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
    }, [])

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

    // NULL 用「字段缺省」表示（wails 生成类的 val 是可选 string，null 赋不进去）
    function mkCell(col: string, v: string | null): ddl.Cell {
        const c = new ddl.Cell({col})
        if (v !== null) c.val = v
        return c
    }

    // 主键列在结果集中的下标；对不上（理论上不会）返回 null
    function pkIndex(): number[] | null {
        const idx = pkCols.map(p => columns.indexOf(p))
        return idx.some(i => i < 0) ? null : idx
    }

    function openCell(ri: number, ci: number) {
        if (pkCols.length === 0) {
            message.info('该表没有主键（或是视图），无法定位行，不能改值')
            return
        }
        setEditVal(cellStr(rows[ri]?.[ci]) ?? '')
        setEditMax(false)
        setEditing({ri, ci})
    }

    // 模态窗「保存」：没改动静默关闭；有改动弹 SQL 确认后执行，确认框取消时保留编辑窗继续改
    async function saveCellEdit() {
        if (!editing) return
        const {ri, ci} = editing
        const origNorm = cellStr(rows[ri]?.[ci])
        // 原 NULL 且留空 = 保持 NULL 不动，不产生语句
        const commitVal = editVal === '' && origNorm === null ? null : editVal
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
            parts.push(`${quoteIdent(fk.refColumns[i], mysql)} = '${v.replaceAll("'", "''")}'`)
        }
        return parts.join(' AND ')
    }

    function serverCell(ri: number, ci: number) {
        const v = rows[ri]?.[ci]
        return (
            <span
                style={{display: 'block'}}
                title={v == null ? undefined : String(v)}
                onDoubleClick={() => openCell(ri, ci)}
                onContextMenu={e => {
                    e.preventDefault()
                    setCtxMenu({x: e.clientX, y: e.clientY, ri, ci})
                }}
            >
                {v == null ? <span style={{color: 'var(--text-3)'}}>NULL</span> : String(v)}
            </span>
        )
    }

    function newCell(r: NewRow, ci: number) {
        const v = r.vals[ci]
        return (
            // 同上：绝对定位输入框不参与列宽计算，加草稿行不会把列撑宽
            <span style={{display: 'block', position: 'relative', minHeight: 22}}>
                <Input
                    size="small"
                    variant="borderless"
                    style={{position: 'absolute', inset: 0, padding: 0}}
                    value={v ?? ''}
                    disabled={v === null}
                    placeholder={v === null ? 'NULL' : ''}
                    onChange={e => setNewCell(r.rid, ci, e.target.value)}
                    suffix={(
                        <a
                            onClick={e => {
                                e.stopPropagation()
                                setNewCell(r.rid, ci, v === null ? '' : null)
                            }}
                            style={{fontSize: 10, color: v === null ? 'var(--primary)' : 'var(--text-3)'}}
                            title="设为 / 取消 NULL"
                        >∅</a>
                    )}
                />
            </span>
        )
    }

    const gridColumns: TableProps<GridRec>['columns'] = [
        ...columns.map((c, ci) => ({
            title: c,
            key: c,
            width: colWidths[ci] ?? autoWidths[ci],
            ellipsis: true,
            sorter: true,
            sortOrder: order?.col === c ? (order.dir === 'ASC' ? 'ascend' as const : 'descend' as const) : undefined,
            render: (_v: unknown, rec: GridRec) => rec.row ? newCell(rec.row, ci) : serverCell(rec.ri!, ci),
        })),
        ...(newRows.length > 0 ? [{
            key: '__newrow_ops',
            title: '',
            width: colWidths[columns.length] ?? 84,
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
    // 当前编辑单元格的编辑器规格：列类型 + 原值可否与组件互转共同决定
    const editor = editing !== null
        ? pickEditor(colTypes[columns[editing.ci]], cellStr(rows[editing.ri]?.[editing.ci]))
        : null
    // 右键菜单的关联跳转项：当前列参与的外键 × 行内各外键列的值（悬空引用不提供）；
    // 顺带算菜单贴边收窄坐标——宽 200（标签「跳转 <表名>」留量），高按条目数算（padding 12 + 每条 30）
    const ctxJumps: {fk: ForeignKey, where: string}[] = []
    let ctxMenuLeft = 0
    let ctxMenuTop = 0
    if (ctxMenu !== null) {
        for (const fk of fks) {
            if (!fk.columns.includes(columns[ctxMenu.ci])) continue
            const w = refWhere(fk, ctxMenu.ri)
            if (w !== null) ctxJumps.push({fk, where: w})
        }
        const menuW = 200
        const menuH = 12 + 30 * (2 + ctxJumps.length)
        ctxMenuLeft = Math.min(ctxMenu.x, window.innerWidth - menuW)
        ctxMenuTop = Math.min(ctxMenu.y, window.innerHeight - menuH)
    }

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
                            const {ri, ci} = ctxMenu
                            setCtxMenu(null)
                            openCell(ri, ci)
                        }}>编辑</div>
                        <div className="ctx-item" onClick={() => {
                            void navigator.clipboard.writeText(String(rows[ctxMenu.ri]?.[ctxMenu.ci] ?? 'NULL'))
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
            <Modal
                open={editing !== null}
                title={editing ? (
                    <div style={{display: 'flex', alignItems: 'center', paddingRight: 28}}>
                        <span style={{flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                            编辑 {tableName} · {columns[editing.ci]}
                        </span>
                        {editor?.kind === 'text' && (
                            <Button
                                type="text"
                                size="small"
                                icon={editMax ? <CompressOutlined/> : <ExpandOutlined/>}
                                title={editMax ? '还原窗口大小' : '最大化窗口'}
                                onClick={() => setEditMax(m => !m)}
                            />
                        )}
                    </div>
                ) : ''}
                okText="保存"
                cancelText="取消"
                centered={!(editor?.kind === 'text' && editMax)} // 平时屏幕居中；文本编辑最大化时贴顶
                width={editor?.kind === 'text' ? (editMax ? 'calc(100vw - 24px)' : 760) : 420}
                style={editMax ? {top: 12} : undefined}
                styles={editMax ? {body: {height: 'calc(100vh - 176px)', display: 'flex', flexDirection: 'column'}} : undefined}
                onOk={() => void saveCellEdit()}
                onCancel={() => setEditing(null)}
            >
                {editing && editor && (
                    <>
                        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6}}>
                            <Typography.Text type="secondary" style={{fontSize: 12}} ellipsis>
                                原值：{cellStr(rows[editing.ri]?.[editing.ci]) ?? 'NULL'}
                            </Typography.Text>
                            <a onClick={() => setEditVal(editVal === null ? '' : null)}
                               style={{fontSize: 12, color: editVal === null ? 'var(--primary)' : undefined}}>
                                {editVal === null ? '取消 NULL，输入值' : '写为 NULL'}
                            </a>
                        </div>
                        {editor.kind === 'text' ? (
                            <Input.TextArea
                                autoFocus
                                autoSize={editMax ? false : {minRows: 9, maxRows: 20}}
                                style={{fontFamily: 'var(--mono)', ...(editMax ? {flex: 1, resize: 'none'} : {})}}
                                value={editVal ?? ''}
                                disabled={editVal === null}
                                placeholder={editVal === null ? '保存后将写入 NULL' : '输入新值'}
                                onChange={e => setEditVal(e.target.value)}
                            />
                        ) : editor.kind === 'number' ? (
                            <InputNumber
                                style={{width: '100%'}}
                                stringMode
                                value={editVal === null || editVal === '' ? null : editVal}
                                disabled={editVal === null}
                                placeholder={editVal === null ? '保存后将写入 NULL' : '输入数值'}
                                onChange={v => setEditVal(v ?? '')}
                            />
                        ) : editor.kind === 'bool' ? (
                            <Switch
                                checked={editVal === '1'}
                                checkedChildren="1"
                                unCheckedChildren="0"
                                disabled={editVal === null}
                                onChange={c => setEditVal(c ? '1' : '0')}
                            />
                        ) : editor.kind === 'enum' || editor.kind === 'set' ? (
                            <Select
                                style={{width: '100%'}}
                                mode={editor.kind === 'set' ? 'multiple' : undefined}
                                showSearch={editor.kind === 'enum'}
                                optionFilterProp="label"
                                allowClear={editor.kind === 'enum'}
                                options={editor.options!.map(o => ({value: o, label: o}))}
                                value={editor.kind === 'set'
                                    ? (editVal ? editVal.split(',') : [])
                                    : (editVal === null || editVal === '' ? undefined : editVal)}
                                disabled={editVal === null}
                                placeholder={editVal === null ? '保存后将写入 NULL' : editor.kind === 'set' ? '选择值（可多选）' : '选择值'}
                                onChange={v => setEditVal(Array.isArray(v) ? v.join(',') : (v ?? ''))}
                            />
                        ) : editor.kind === 'time' ? (
                            <TimePicker
                                style={{width: '100%'}}
                                format={editor.fmt}
                                value={editVal ? dayjs(editVal, editor.fmt) : null}
                                disabled={editVal === null}
                                placeholder={editVal === null ? '保存后将写入 NULL' : '选择时间'}
                                onChange={v => setEditVal(v ? v.format(editor.fmt) : '')}
                            />
                        ) : (
                            <DatePicker
                                style={{width: '100%'}}
                                format={editor.fmt}
                                showTime={editor.kind === 'datetime' ? {format: 'HH:mm:ss'} : false}
                                value={editVal ? dayjs(editVal, editor.fmt) : null}
                                disabled={editVal === null}
                                placeholder={editVal === null ? '保存后将写入 NULL' : '选择日期'}
                                onChange={v => setEditVal(v ? v.format(editor.fmt) : '')}
                            />
                        )}
                    </>
                )}
            </Modal>
        </div>
    )
}
