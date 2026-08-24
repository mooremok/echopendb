import {useCallback, useEffect, useState} from 'react'
import {Alert, App as AntApp, Button, Checkbox, Input, Modal, Space, Table, Typography} from 'antd'
import {DeleteOutlined, PlusOutlined} from '@ant-design/icons'
import {api, ColumnInfo, ddl, errMsg} from '../api'

// 设计器中的一行。origName 非空 = 库里已有的列（改表时作为 diff 基线）
interface ColRow {
    name: string
    type: string
    nullable: boolean
    default: string
    comment: string
    auto: boolean
    pk: boolean
    origName?: string
    origType?: string
    origNullable?: boolean
    origDefault?: string
    origComment?: string
    origAuto?: boolean
}

interface Props {
    open: boolean
    mysql: boolean
    alter: boolean
    dsId: string
    dbName: string
    table: string          // 建表：初始表名；改表：现有表名
    columns: ColumnInfo[]  // 改表：现有列快照；建表：空
    onCancel: () => void
    onSaved: () => void
}

function blankRow(): ColRow {
    return {name: '', type: '', nullable: true, default: '', comment: '', auto: false, pk: false}
}

// 可视化建表/改表。DDL 由后端 BuildTableDDL 按方言生成（含 diff 与方言限制校验），底部实时预览。
export default function TableDesigner({open, mysql, alter, dsId, dbName, table, columns, onCancel, onSaved}: Props) {
    const {message} = AntApp.useApp()
    const [tableName, setTableName] = useState('')
    const [tableComment, setTableComment] = useState('')
    const [rows, setRows] = useState<ColRow[]>([])
    const [preview, setPreview] = useState('')
    const [previewError, setPreviewError] = useState('')
    const [saving, setSaving] = useState(false)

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
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    // 用生成的 ddl.Request 类实例化（wails 桥接要求），构造参数接受普通对象
    const reqOf = useCallback(() => new ddl.Request({
        alter,
        mysql,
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
    }), [alter, mysql, tableName, tableComment, rows, columns])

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
    const lockedOf = (r: ColRow) => alter && !mysql && r.origName !== undefined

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
                <Input size="small" value={r.type} placeholder="如 VARCHAR(50)" disabled={lockedOf(r)}
                       onChange={e => patchRow(i, {type: e.target.value})}/>
            ),
        },
        {
            title: '可空', width: 60,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Checkbox checked={r.nullable} disabled={lockedOf(r)}
                          onChange={e => patchRow(i, {nullable: e.target.checked})}/>
            ),
        },
        {
            title: '主键', width: 60,
            // 改表不支持主键变更（MySQL 删主键牵连自增列，复杂度高收益低），建表时可勾
            render: (_v: unknown, r: ColRow, i: number) => (
                <Checkbox checked={r.pk} disabled={alter}
                          onChange={e => patchRow(i, {pk: e.target.checked})}/>
            ),
        },
        ...(mysql ? [{
            title: '自增', width: 60,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Checkbox checked={r.auto} disabled={lockedOf(r)}
                          onChange={e => patchRow(i, {auto: e.target.checked})}/>
            ),
        }] : []),
        {
            title: '默认值', width: 150,
            render: (_v: unknown, r: ColRow, i: number) => (
                <Input size="small" value={r.default} placeholder="0 / 'x' / CURRENT_TIMESTAMP"
                       disabled={lockedOf(r)}
                       onChange={e => patchRow(i, {default: e.target.value})}/>
            ),
        },
        ...(mysql ? [{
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
                {mysql && !alter && (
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
            {alter && !mysql && (
                <Alert type="info" showIcon style={{marginBottom: 8}}
                       message="SQLite 仅支持新增/删除列、修改列名（已有列的其他属性已锁定）"/>
            )}
            <Table
                size="small"
                rowKey={(_, i) => String(i)}
                columns={cols}
                dataSource={rows}
                pagination={false}
                scroll={{y: 320}}
            />
            <Typography.Text type="secondary" style={{display: 'block', margin: '12px 0 4px'}}>
                SQL 预览
            </Typography.Text>
            {previewError
                ? <Alert type="warning" showIcon message={previewError}/>
                : <pre style={{
                    margin: 0, padding: 8, maxHeight: 140, overflow: 'auto',
                    background: '#fafafa', fontSize: 12,
                }}>{preview}</pre>}
        </Modal>
    )
}
