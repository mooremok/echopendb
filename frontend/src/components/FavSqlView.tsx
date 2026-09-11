import {useCallback, useEffect, useState} from 'react'
import {
    App as AntApp,
    Button,
    Empty,
    Input,
    Modal,
    Radio,
    Select,
    Spin,
    Tag,
    Typography,
} from 'antd'
import {DeleteOutlined, EditOutlined, PlusOutlined} from '@ant-design/icons'
import {api, errMsg, SqlFav} from '../api'
import type {Dialect} from '../sqlTemplates'
import {DIALECT_LABEL, toDialect} from '../sqlTemplates'

// 收藏来源方言的候选（与数据源方言一致）
const FAV_DIALECTS: Dialect[] = ['mysql', 'postgres', 'sqlite']

// 系统设置「SQL 收藏」分区：查看 / 管理 / 编辑收藏的 SQL。
// 收藏编辑弹窗（FavEditModal）同时供 SQL 工作台右键「收藏选中语句」复用：
// 新增时解析 SQL 预填引用的表，库名与方言由调用方带进来。

export default function FavSqlView() {
    const {message, modal} = AntApp.useApp()
    const [favs, setFavs] = useState<SqlFav[] | null>(null)
    // null = 弹窗关闭；id 空 = 新增
    const [editFav, setEditFav] = useState<SqlFav | null>(null)

    const load = useCallback(async () => {
        try {
            setFavs(await api.listSqlFavs())
        } catch (e) {
            message.error(errMsg(e))
        }
    }, [message])

    useEffect(() => {
        void load()
    }, [load])

    function del(f: SqlFav) {
        modal.confirm({
            title: `删除收藏「${f.name}」？`,
            okText: '删除',
            okButtonProps: {danger: true},
            cancelText: '取消',
            onOk: async () => {
                try {
                    await api.deleteSqlFav(f.id)
                    setFavs(prev => prev ? prev.filter(x => x.id !== f.id) : prev)
                } catch (e) {
                    message.error(errMsg(e))
                }
            },
        })
    }

    if (favs === null) {
        return <div style={{height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
            <Spin/>
        </div>
    }
    return (
        <div style={{height: '100%', overflowY: 'auto', padding: '16px 24px 24px'}}>
            <div style={{maxWidth: 640}}>
                <Typography.Title level={5} style={{marginTop: 0}}>SQL 收藏</Typography.Title>
                <Typography.Paragraph type="secondary" style={{fontSize: 12, marginTop: -4, marginBottom: 8}}>
                    在 SQL 工作台选中语句右键即可收藏。收藏会记录来源库和引用的表，
                    导入时可把库表引用改写成当前工作台的库与表。
                </Typography.Paragraph>
                <Button icon={<PlusOutlined/>} style={{marginBottom: 8}}
                        onClick={() => setEditFav(new SqlFav({dialect: 'mysql', mysql: true, tables: []}))}>新增收藏</Button>
                {favs.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有收藏"/>
                ) : favs.map(f => (
                    <div key={f.id}
                         style={{display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--hairline)'}}>
                        <div style={{flex: 1, minWidth: 0}}>
                            <Typography.Text strong>{f.name}</Typography.Text>
                            <Typography.Paragraph type="secondary" ellipsis={{rows: 1}} style={{marginBottom: 0}}>
                                <Tag bordered={false} style={{marginRight: 6}}>
                                    {DIALECT_LABEL[toDialect(f.dialect ?? (f.mysql ? 'mysql' : 'sqlite'))]}
                                </Tag>
                                {[f.db, ...(f.tables ?? [])].filter(Boolean).join(' · ')}
                            </Typography.Paragraph>
                        </div>
                        <Button size="small" icon={<EditOutlined/>} onClick={() => setEditFav(f)}/>
                        <Button size="small" danger icon={<DeleteOutlined/>} onClick={() => del(f)}/>
                    </div>
                ))}
            </div>
            <FavEditModal
                open={editFav !== null}
                fav={editFav}
                onCancel={() => setEditFav(null)}
                onSaved={load}
            />
        </div>
    )
}

// 收藏编辑弹窗：新增（id 空）时解析 SQL 预填表和名称；编辑时保留已存值
export function FavEditModal({open, fav, onCancel, onSaved}: {
    open: boolean
    fav: SqlFav | null
    onCancel: () => void
    onSaved?: () => void
}) {
    const {message} = AntApp.useApp()
    const [name, setName] = useState('')
    const [db, setDb] = useState('')
    const [tables, setTables] = useState<string[]>([])
    const [sql, setSql] = useState('')
    const [dialect, setDialect] = useState<Dialect>('mysql')

    useEffect(() => {
        if (!open || !fav) return
        setName(fav.name ?? '')
        setDb(fav.db ?? '')
        setTables(fav.tables ?? [])
        setSql(fav.sql ?? '')
        setDialect(toDialect(fav.dialect ?? (fav.mysql ? 'mysql' : 'sqlite')))
        if (!fav.id && (fav.sql ?? '').trim() !== '') {
            // 新增：解析选中语句预填表引用；名称给个「动词 · 表名」的初值
            void api.parseSqlRefs(fav.sql).then(refs => {
                setTables(refs.tables ?? [])
                const kw = fav.sql.trim().split(/[\s(]+/)[0]?.toUpperCase() || 'SQL'
                setName(refs.tables?.length ? `${kw} · ${refs.tables[0]}` : kw)
            }).catch(() => {
                // 解析失败不拦收藏，表留空让用户手填
            })
        }
    }, [open, fav])

    async function save() {
        if (!fav) return
        if (!name.trim() || !sql.trim()) {
            message.warning('名称和 SQL 都要填')
            return
        }
        try {
            // 时间字段不传：后端 Save 自己填（空字符串过 JSON 桥会炸 time.Time 的解析）
            await api.saveSqlFav(new SqlFav({
                id: fav.id, name: name.trim(), sql, db: db.trim(), tables,
                dialect, mysql: dialect === 'mysql',
            }))
            message.success(fav.id ? '已保存' : '已收藏')
            onSaved?.()
            onCancel()
        } catch (e) {
            message.error(errMsg(e))
        }
    }

    return (
        <Modal
            open={open}
            title={fav?.id ? '编辑收藏' : '收藏 SQL'}
            okText="保存"
            cancelText="取消"
            width={640}
            onCancel={onCancel}
            onOk={() => void save()}
        >
            <Typography.Text type="secondary">名称</Typography.Text>
            <Input value={name} autoFocus onChange={e => setName(e.target.value)} style={{marginBottom: 8}}
                   placeholder="例如：查用户及其角色"/>
            <div style={{display: 'flex', gap: 8, marginBottom: 8}}>
                <div style={{flex: 1}}>
                    <Typography.Text type="secondary">来源库</Typography.Text>
                    <Input value={db} onChange={e => setDb(e.target.value)} placeholder="收藏时所在的库"/>
                </div>
                <div>
                    <Typography.Text type="secondary">来源类型</Typography.Text>
                    <Radio.Group value={dialect} onChange={e => setDialect(e.target.value as Dialect)}>
                        {FAV_DIALECTS.map(d => (
                            <Radio.Button key={d} value={d}>{DIALECT_LABEL[d]}</Radio.Button>
                        ))}
                    </Radio.Group>
                </div>
            </div>
            <Typography.Text type="secondary">引用的表（已按语句解析，可增删；导入时按表做映射）</Typography.Text>
            <Select
                mode="tags"
                style={{width: '100%', marginBottom: 8}}
                value={tables}
                onChange={setTables}
                open={false}
                suffixIcon={null}
                tokenSeparators={[',', '\n']}
                placeholder="例如：users, roles"
            />
            <Typography.Text type="secondary">SQL</Typography.Text>
            <Input.TextArea
                rows={8}
                value={sql}
                onChange={e => setSql(e.target.value)}
                className="mono-grid"
                placeholder="SELECT ..."
            />
        </Modal>
    )
}
