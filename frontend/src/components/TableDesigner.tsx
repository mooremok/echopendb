import {useCallback, useEffect, useState} from 'react'
import {Alert, App as AntApp, AutoComplete, Button, Checkbox, Input, Modal, Select, Space, Table, Tooltip, Typography} from 'antd'
import {DeleteOutlined, PlusOutlined} from '@ant-design/icons'
import {api, ColumnInfo, ddl, errMsg, ForeignKey} from '../api'
import type {Dialect} from '../sqlTemplates'

// 类型候选（带典型长度参数，选后可继续编辑）。AutoComplete 允许自由输入，
// 覆盖 ENUM('a','b') 等带参数类型与库里读回的完整类型（如 int unsigned）
const MYSQL_TYPES = [
    'TINYINT', 'SMALLINT', 'MEDIUMINT', 'INT', 'BIGINT',
    'DECIMAL(10,2)', 'FLOAT', 'DOUBLE',
    'CHAR(10)', 'VARCHAR(50)', 'TINYTEXT', 'TEXT', 'MEDIUMTEXT', 'LONGTEXT',
    'DATE', 'TIME', 'DATETIME', 'TIMESTAMP', 'YEAR',
    'BINARY(16)', 'VARBINARY(64)', 'TINYBLOB', 'BLOB', 'MEDIUMBLOB', 'LONGBLOB',
    'JSON', 'BIT(1)', 'BOOLEAN',
].map(v => ({value: v}))
const POSTGRES_TYPES = [
    'SMALLINT', 'INTEGER', 'BIGINT',
    'NUMERIC(10,2)', 'REAL', 'DOUBLE PRECISION',
    'CHAR(10)', 'VARCHAR(50)', 'TEXT',
    'DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMPTZ', 'INTERVAL',
    'BYTEA', 'JSON', 'JSONB', 'UUID', 'XML',
    'BOOLEAN', 'INET', 'CIDR', 'SERIAL', 'BIGSERIAL',
].map(v => ({value: v}))
const SQLITE_TYPES = ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'BOOLEAN', 'DATE', 'DATETIME'].map(v => ({value: v}))

const DIALECT_TYPES: Record<Dialect, {value: string}[]> = {
    mysql: MYSQL_TYPES,
    postgres: POSTGRES_TYPES,
    sqlite: SQLITE_TYPES,
}

// 与后端 ddl 同口径：取类型主体（丢修饰与参数），判断能否自增。
// PG 的 identity 只认 PG 自己的整数类型，TINYINT/MEDIUMINT 是 MySQL 专有
const INT_BASES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint'])
const PG_INT_BASES = new Set(['smallint', 'integer', 'bigint'])
function isIntType(t: string, dialect: Dialect): boolean {
    const base = t.trim().toLowerCase().split(/[\s(]/)[0]
    return dialect === 'postgres' ? PG_INT_BASES.has(base) : INT_BASES.has(base)
}

// 设计器中的一行。origName 非空 = 库里已有的列（改表时作为 diff 基线）
interface ColRow {
    name: string
    type: string
    nullable: boolean
    default: string
    comment: string
    auto: boolean
    pk: boolean
    fk?: {refTable: string, refColumn: string}
    origName?: string
    origType?: string
    origNullable?: boolean
    origDefault?: string
    origComment?: string
    origAuto?: boolean
}

interface Props {
    open: boolean
    dialect: Dialect
    alter: boolean
    dsId: string
    dbName: string
    table: string          // 建表：初始表名；改表：现有表名
    columns: ColumnInfo[]  // 改表：现有列快照；建表：空
    fks: ForeignKey[]      // 改表：现有外键（只展示不可改）；建表：空
    onCancel: () => void
    onSaved: () => void
}

function blankRow(): ColRow {
    return {name: '', type: '', nullable: true, default: '', comment: '', auto: false, pk: false}
}

// 可视化建表/改表。DDL 由后端 BuildTableDDL 按方言生成（含 diff 与方言限制校验），底部实时预览；
// 预览报错即创建按钮禁用，严格规则（自增限整数、MySQL 自增挂主键/TEXT 类不做主键、外键必填完整）
// 都在后端校验，前端只做防呆交互（勾自增自动勾主键、主键锁非空、非整数类型锁自增勾选）
export default function TableDesigner({open, dialect, alter, dsId, dbName, table, columns, fks, onCancel, onSaved}: Props) {
    const {message} = AntApp.useApp()
    const [tableName, setTableName] = useState('')
    const [tableComment, setTableComment] = useState('')
    const [rows, setRows] = useState<ColRow[]>([])
    const [preview, setPreview] = useState('')
    const [previewError, setPreviewError] = useState('')
    const [saving, setSaving] = useState(false)
    // 外键引用候选：表列表 + 表→列名（SQLite 改表加不了外键，不加载也不展示）
    const fkEditable = !alter || dialect !== 'sqlite'
    const [refTables, setRefTables] = useState<string[]>([])
    const [refCols, setRefCols] = useState<Record<string, string[]>>({})

    // 列快照只在打开时取，编辑过程中外部刷新不覆盖表单
    useEffect(() => {
        if (!open) return
        setTableName(table)
        setTableComment('')
        setRows(columns.map(c => ({
            name: c.name,
            type: c.type,
            nullable: c.nullable,
            default: c.default ?? '',
            comment: c.comment ?? '',
            auto: (c.extra ?? '').includes('auto_increment'),
            pk: c.key === 'PRI',
            origName: c.name,
            origType: c.type,
            origNullable: c.nullable,
            origDefault: c.default ?? '',
            origComment: c.comment ?? '',
            origAuto: (c.extra ?? '').includes('auto_increment'),
        })))
        setPreview('')
        setPreviewError('')
        if (fkEditable) {
            api.listTables(dsId, dbName).then(ts => {
                setRefTables(ts.filter(t => t.type === 'table').map(t => t.name))
            }).catch(e => message.error(`加载表列表失败：${errMsg(e)}`))
            api.listTableColumns(dsId, dbName).then(setRefCols).catch(e => message.error(`加载列信息失败：${errMsg(e)}`))
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    // 用生成的 ddl.Request 类实例化（wails 桥接要求），构造参数接受普通对象。
    // 外键半选（选了表没选列）照原样传给后端，由预览报错拦住——不做静默丢弃
    const reqOf = useCallback(() => new ddl.Request({
        alter,
        dialect,
        table: tableName,
        comment: tableComment,
        columns: rows.map(r => ({
            name: r.name,
            type: r.type,
            nullable: r.nullable,
            default: r.default,
            comment: r.comment,
            auto: r.auto,
            pk: r.pk,
            fk: r.fk ? new ddl.FKSpec({refTable: r.fk.refTable, refColumn: r.fk.refColumn}) : null,
            orig: r.origName ? {
                name: r.origName, type: r.origType ?? '', nullable: r.origNullable ?? false,
                default: r.origDefault ?? '', comment: r.origComment ?? '', auto: r.origAuto ?? false,
            } : null,
        })),
        origColumns: columns.map(c => ({
            name: c.name, type: c.type, nullable: c.nullable,
            default: c.default ?? '', comment: c.comment ?? '',
            auto: (c.extra ?? '').includes('auto_increment'),
        })),
    }), [alter, dialect, tableName, tableComment, rows, columns])

    // 表单任何变化都向后端要一份新 DDL 作实时预览
    useEffect(() => {
        if (!open) return
        let alive = true
        api.buildTableDDL(reqOf())
            .then(d => {
                if (!alive) return
                setPreview(d)
                setPreviewError('')
            })
            .catch(e => {
                if (!alive) return
                setPreview('')
                setPreviewError(errMsg(e))
            })
        return () => {
            alive = false
        }
    }, [open, reqOf])

    function patchRow(i: number, patch: Partial<ColRow>) {
        setRows(prev => prev.map((r, j) => j === i ? {...r, ...patch} : r))
    }

    // 选定引用表：清空引用列并拉该表列，默认选中其主键（无主键则留空等用户挑）。
    // 回写带条件：快速换表时旧表的响应晚到不得覆盖新选择
    function pickRefTable(i: number, refTable: string) {
        if (refTable === '') {
            patchRow(i, {fk: undefined})
            return
        }
        patchRow(i, {fk: {refTable, refColumn: ''}})
        api.listColumns(dsId, dbName, refTable).then(cols => {
            setRefCols(prev => ({...prev, [refTable]: cols.map(c => c.name)}))
            const pk = cols.find(c => c.key === 'PRI')
            if (!pk) return
            setRows(prev => prev.map((r, j) =>
                j === i && r.fk?.refTable === refTable ? {...r, fk: {refTable, refColumn: pk.name}} : r))
        }).catch(e => message.error(`读取 ${refTable} 的列失败：${errMsg(e)}`))
    }

    async function handleSave() {
        setSaving(true)
        try {
            // 现取最新 DDL，避免预览异步刷新滞后导致执行到旧语句
            const sql = await api.buildTableDDL(reqOf())
            const rs = await api.executeSQL(dsId, dbName, sql)
            const bad = rs.find(r => r.error)
            if (bad) throw new Error(bad.error)
            message.success(alter ? '表结构已更新' : '表已创建')
            onSaved()
        } catch (e) {
            message.error(errMsg(e))
        } finally {
            setSaving(false)
        }
    }

    // 改 SQLite 已有列时锁掉不支持的属性编辑（仅允许改名/删除/新增）
    const lockedOf = (r: ColRow) => alter && dialect === 'sqlite' && r.origName !== undefined

    // 已有单列外键 → 只展示不可改（改/删外键约束走 SQL 工作台）；复合外键不归属单列，不在此展示
    const existingFkByCol: Record<string, ForeignKey> = {}
    for (const fk of fks) {
        if (fk.columns.length === 1) existingFkByCol[fk.columns[0]] = fk
    }

    const cols = [
        {
            title: '列名', width: 160,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Input size="small" value={r.name} placeholder="column_name"
                       onChange={e => patchRow(i, {name: e.target.value})}/>
            ),
        },
        {
            title: '类型', width: 160,
            render: (_v: unknown, r: ColRow, i: number) => (
                <AutoComplete
                    size="small" style={{width: '100%'}}
                    value={r.type} disabled={lockedOf(r)}
                    placeholder="选择或输入类型"
                    options={DIALECT_TYPES[dialect]}
                    filterOption={(input, opt) =>
                        String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())}
                    onChange={v => patchRow(i, {type: v})}
                />
            ),
        },
        {
            title: '可空', width: 60,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Tooltip title={r.pk ? '主键隐含非空' : ''}>
                    <Checkbox checked={r.nullable} disabled={lockedOf(r) || r.pk}
                              onChange={e => patchRow(i, {nullable: e.target.checked})}/>
                </Tooltip>
            ),
        },
        {
            title: '主键', width: 60,
            // 改表不支持主键变更（MySQL 删主键牵连自增列，复杂度高收益低），建表时可勾。
            // 勾主键自动压成非空（建表 DDL 也会强制 NOT NULL，见后端 def）
            render: (_v: unknown, r: ColRow, i: number) => (
                <Checkbox checked={r.pk} disabled={alter}
                          onChange={e => patchRow(i, e.target.checked ? {pk: true, nullable: false} : {pk: false})}/>
            ),
        },
        ...(dialect !== 'sqlite' ? [{
            title: '自增', width: 60,
            // 严格规则见后端：限整数类型、一表一个；MySQL 还要求挂主键。前端防呆：非整数类型/
            // 改表场景按方言锁掉（MySQL 不能新增自增列，PG 不能变更已有列的自增），勾自增自动补勾主键
            render: (_v: unknown, r: ColRow, i: number) => {
                const intOk = isIntType(r.type, dialect)
                const alterLock = dialect === 'mysql' ? r.origName === undefined : r.origName !== undefined
                return (
                    <Tooltip title={!intOk ? (dialect === 'postgres'
                        ? '自增仅限整数类型（SMALLINT/INTEGER/BIGINT）'
                        : '自增仅限整数类型（TINYINT/SMALLINT/MEDIUMINT/INT/BIGINT）')
                        : alter && alterLock ? (dialect === 'mysql' ? '改表不能新增自增列（需同时变更主键）' : '改表不能变更已有列的自增属性') : ''}>
                        <Checkbox checked={r.auto} disabled={lockedOf(r) || (alter && alterLock) || !intOk}
                                  onChange={e => patchRow(i, e.target.checked
                                      ? {auto: true, pk: dialect === 'mysql', nullable: false}
                                      : {auto: false})}/>
                    </Tooltip>
                )
            },
        }] : []),
        {
            title: '外键', width: 250,
            render: (_v: unknown, r: ColRow, i: number) => {
                const existing = existingFkByCol[r.name]
                if (existing !== undefined) {
                    return (
                        <Tooltip title="已有外键约束，修改/删除请用 SQL 工作台">
                            <Typography.Text type="secondary" style={{fontSize: 12}}>
                                → {existing.refTable}.{existing.refColumns[0]}
                            </Typography.Text>
                        </Tooltip>
                    )
                }
                if (!fkEditable) return null
                const opts = refCols[r.fk?.refTable ?? ''] ?? []
                return (
                    <Space size={4}>
                        <Select
                            size="small" style={{width: 118}} showSearch allowClear
                            placeholder="引用表" optionFilterProp="label"
                            value={r.fk?.refTable}
                            options={refTables.map(t => ({value: t, label: t}))}
                            onChange={v => pickRefTable(i, v ?? '')}
                        />
                        <Select
                            size="small" style={{width: 106}} showSearch allowClear
                            placeholder="引用列" optionFilterProp="label"
                            value={r.fk?.refColumn}
                            disabled={r.fk?.refTable === undefined}
                            options={opts.map(c => ({value: c, label: c}))}
                            onChange={v => patchRow(i, {fk: {refTable: r.fk!.refTable, refColumn: v ?? ''}})}
                        />
                    </Space>
                )
            },
        },
        {
            title: '默认值', width: 150,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Input size="small" value={r.default} placeholder="0 / 'x' / CURRENT_TIMESTAMP"
                       disabled={lockedOf(r)}
                       onChange={e => patchRow(i, {default: e.target.value})}/>
            ),
        },
        ...(dialect !== 'sqlite' ? [{
            title: '注释', width: 150,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Input size="small" value={r.comment} disabled={lockedOf(r)}
                       onChange={e => patchRow(i, {comment: e.target.value})}/>
            ),
        }] : []),
        {
            title: '', width: 44,
            render: (_v: unknown, r: ColRow) => (
                <Button type="text" size="small" danger icon={<DeleteOutlined/>}
                        onClick={() => setRows(prev => prev.filter(x => x !== r))}/>
            ),
        },
    ]

    return (
        <Modal
            open={open}
            title={alter ? `修改表 ${table}` : '新建表'}
            width={980}
            okText={alter ? '执行变更' : '创建'}
            okButtonProps={{disabled: !preview || !!previewError, loading: saving}}
            cancelText="取消"
            onCancel={onCancel}
            onOk={handleSave}
        >
            <Space style={{marginBottom: 12}} wrap>
                <span>表名</span>
                <Input style={{width: 200}} value={tableName} disabled={alter}
                       placeholder="table_name" onChange={e => setTableName(e.target.value)}/>
                {dialect !== 'sqlite' && !alter && (
                    <>
                        <span>表注释</span>
                        <Input style={{width: 220}} value={tableComment}
                               onChange={e => setTableComment(e.target.value)}/>
                    </>
                )}
                <Button icon={<PlusOutlined/>} onClick={() => setRows(prev => [...prev, blankRow()])}>
                    添加列
                </Button>
            </Space>
            {alter && dialect === 'sqlite' && (
                <Alert type="info" showIcon style={{marginBottom: 8}}
                       message="SQLite 仅支持新增/删除列、修改列名（已有列的其他属性已锁定）"/>
            )}
            <Table
                size="small"
                rowKey={(_, i) => String(i)}
                columns={cols}
                dataSource={rows}
                pagination={false}
                scroll={{x: 1100, y: 320}}
            />
            <Typography.Text type="secondary" style={{display: 'block', margin: '12px 0 4px'}}>
                SQL 预览
            </Typography.Text>
            {previewError
                ? <Alert type="warning" showIcon message={previewError}/>
                : <pre className="sql-preview" style={{maxHeight: 140}}>{preview}</pre>}
        </Modal>
    )
}
