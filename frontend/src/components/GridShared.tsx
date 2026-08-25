import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import type {ComponentProps, MouseEvent as ReactMouseEvent} from 'react'
import {Button, DatePicker, Input, InputNumber, Modal, Select, Switch, TimePicker, Typography} from 'antd'
import {CompressOutlined, ExpandOutlined} from '@ant-design/icons'
import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat'
import {ddl} from '../api'

dayjs.extend(customParseFormat)

// 表数据页（DataGrid）与 SQL 工作台结果页（Workbench.ResultPane）共用的网格件：
// 列宽（自适应 + 拖拽）与单元格编辑（编辑器分派 + 模态窗）。

// 列宽下限：再窄数字/图标就完全不可见了
const COL_MIN_W = 20
// 自动列宽：单元格内容再长单列也不超过 COL_MAX_W；超视口时整体压缩的地板与估宽字符系数
const COL_MAX_W = 280
const COL_AUTO_MIN = 70
const COL_FIT_FLOOR = 48
const CHAR_W = 7.5

// 列头单元格：右缘 6px 拖拽把手（最后一列由 CSS 隐藏把手，总宽因此恒定不变）
export function ResizableTh({onColResize, children, ...rest}: ComponentProps<'th'> & {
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

// 列宽全家桶：boxRef 挂在表格容器上（ResizeObserver 量视口宽）。自动列宽按列头与单元格
// 内容估宽、单列封顶、总宽不超视口；拖列头右缘调整（相邻两列此消彼长、总宽不变），拖动
// 期间直改 colgroup 零 React 渲染，松手才写回 state。sig（列集签名）变化时重置回自动宽度。
// leadTh = 表头前缀列数（DataGrid 的勾选列是 1，结果页是 0），决定可拖列下界与 th 下标到
// 数据列下标的换算；extraFixed = 勾选/操作列等不参与自适应的固定宽，从可用宽度里扣除。
export function useColResize(columns: string[], rows: unknown[][], sig: string, extraFixed: number, leadTh: number) {
    // 手工列宽（下标对应 columns）
    const [colWidths, setColWidths] = useState<Record<number, number>>({})
    useEffect(() => {
        setColWidths({})
    }, [sig])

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

    const autoWidths = useMemo(() => {
        const lens = columns.map((c, ci) => {
            let max = c.length
            for (const r of rows) {
                const v = r[ci]
                if (v != null) max = Math.max(max, Math.min(String(v).length, 40))
            }
            return max
        })
        const ws = lens.map(l => Math.min(COL_MAX_W, Math.max(COL_AUTO_MIN, Math.round(l * CHAR_W) + 26)))
        const avail = boxW - extraFixed - 2
        const sum = ws.reduce((a, b) => a + b, 0)
        if (avail > 0 && sum > avail) {
            const k = avail / sum
            return ws.map(w => Math.max(COL_FIT_FLOOR, Math.round(w * k)))
        }
        return ws
    }, [columns, rows, boxW, extraFixed])

    const widthOf = useCallback((ci: number, fallback?: number) => colWidths[ci] ?? autoWidths[ci] ?? fallback, [colWidths, autoWidths])

    const startColResize = useCallback((th: HTMLTableCellElement, e: ReactMouseEvent<HTMLSpanElement>) => {
        const table = th.closest('table')
        if (!table) return
        const ths = Array.from(table.querySelectorAll('thead th')) as HTMLTableCellElement[]
        const cols = Array.from(table.querySelectorAll('colgroup col')) as HTMLTableColElement[]
        const i = ths.indexOf(th)
        const j = i + 1
        if (i < leadTh || j >= ths.length) return // 前缀列与末列没有把手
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
            // 写回 state：th 下标 - leadTh = 数据列下标（leadTh=1 时第 0 个 th 是勾选列）
            setColWidths(() => {
                const m: Record<number, number> = {}
                widths.forEach((w, k) => {
                    if (k >= leadTh) m[k - leadTh] = k === i ? wi : (k === j ? pair - wi : w)
                })
                return m
            })
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
    }, [leadTh])

    return {boxRef, widthOf, startColResize}
}

// —— 单元格编辑（两处共用）——

// 结果集单元格值 → 字符串（null 保持 null，表示 SQL NULL）
export const cellStr = (v: unknown): string | null => v == null ? null : String(v)

// NULL 用「字段缺省」表示（wails 生成类的 val 是可选 string，null 赋不进去）
export function mkCell(col: string, v: string | null): ddl.Cell {
    const c = new ddl.Cell({col})
    if (v !== null) c.val = v
    return c
}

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

// 单元格编辑模态窗：值与「最大化」状态自持，每次打开用 orig 重置；编辑控件按 dbType 分派
// （见 pickEditor）。onSave 拿到编辑值后由调用方走「生成 SQL → 确认 → 执行」流程。
export function CellEditModal({open, title, dbType, orig, onCancel, onSave}: {
    open: boolean
    title: string
    dbType?: string
    orig: string | null
    onCancel: () => void
    onSave: (v: string | null) => void // v 为 null 表示本次要写成 NULL；空串是否视同 NULL 由调用方按原值判断
}) {
    const [editVal, setEditVal] = useState<string | null>('')
    // 编辑窗最大化（长文本编辑用），每次打开新单元格都回到普通大小
    const [editMax, setEditMax] = useState(false)
    useEffect(() => {
        if (open) {
            setEditVal(orig ?? '')
            setEditMax(false)
        }
    }, [open, orig])
    // 当前编辑单元格的编辑器规格：列类型 + 原值可否与组件互转共同决定
    const editor = pickEditor(dbType, orig)
    return (
        <Modal
            open={open}
            title={(
                <div style={{display: 'flex', alignItems: 'center', paddingRight: 28}}>
                    <span style={{flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                        {title}
                    </span>
                    {editor.kind === 'text' && (
                        <Button
                            type="text"
                            size="small"
                            icon={editMax ? <CompressOutlined/> : <ExpandOutlined/>}
                            title={editMax ? '还原窗口大小' : '最大化窗口'}
                            onClick={() => setEditMax(m => !m)}
                        />
                    )}
                </div>
            )}
            okText="保存"
            cancelText="取消"
            centered={!(editor.kind === 'text' && editMax)} // 平时屏幕居中；文本编辑最大化时贴顶
            width={editor.kind === 'text' ? (editMax ? 'calc(100vw - 24px)' : 760) : 420}
            style={editMax ? {top: 12} : undefined}
            styles={editMax ? {body: {height: 'calc(100vh - 176px)', display: 'flex', flexDirection: 'column'}} : undefined}
            onOk={() => void onSave(editVal)}
            onCancel={onCancel}
        >
            {open && (
                <>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6}}>
                        <Typography.Text type="secondary" style={{fontSize: 12}} ellipsis>
                            原值：{orig ?? 'NULL'}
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
    )
}
