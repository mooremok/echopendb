import {useCallback, useEffect, useState} from 'react'
import {Alert, App as AntApp, Button, Space, Spin, Tabs, Table, Tag, Typography} from 'antd'
import {CopyOutlined, ReloadOutlined} from '@ant-design/icons'
import {api, ColumnInfo, errMsg, TableDetail as TableDetailData} from '../api'
import DataGrid from './DataGrid'
import TableDesigner from './TableDesigner'

interface Props {
    dsId: string
    dbName: string
    tableName: string
    mysql: boolean
    isView: boolean
    view: string // 受控的内层页签：cols | index | ddl | data
    onView: (v: string) => void
    onSchemaChanged: () => void // 改表成功后通知外部刷新对象树
}

// 表/视图页签：列、索引、DDL、数据 四个子页，一次 GetTableInfo 取齐结构信息
export default function TableDetail({dsId, dbName, tableName, mysql, isView, view, onView, onSchemaChanged}: Props) {
    const {message} = AntApp.useApp()
    const [info, setInfo] = useState<TableDetailData | null>(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [designerOpen, setDesignerOpen] = useState(false)

    const reload = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            setInfo(await api.getTableInfo(dsId, dbName, tableName))
        } catch (e) {
            setError(errMsg(e))
        } finally {
            setLoading(false)
        }
    }, [dsId, dbName, tableName])

    useEffect(() => {
        void reload()
    }, [reload])

    if (error !== null) {
        return (
            <div style={{padding: 16}}>
                <Alert
                    type="error" showIcon message="加载失败" description={error}
                    action={<Button size="small" onClick={() => void reload()}>重试</Button>}
                />
            </div>
        )
    }
    if (info === null) {
        return <div style={{height: '100%', display: 'grid', placeItems: 'center'}}><Spin/></div>
    }

    const colTableColumns = [
        {
            title: '列名', dataIndex: 'name', width: 180,
            render: (v: string, c: ColumnInfo) => (
                <span>
                    {c.key === 'PRI' && <Tag color="gold" style={{marginInlineEnd: 4}}>PK</Tag>}
                    {v}
                </span>
            ),
        },
        {title: '类型', dataIndex: 'type', width: 150},
        {title: '可空', dataIndex: 'nullable', width: 60, render: (v: boolean) => (v ? '是' : '否')},
        {title: '键', dataIndex: 'key', width: 70, render: (v: string) => v || '-'},
        {
            title: '默认值', dataIndex: 'default', width: 140,
            render: (v: string | null) => v == null ? <span style={{color: 'var(--text-3)'}}>NULL</span> : v,
        },
        {title: '额外', dataIndex: 'extra', width: 160, render: (v: string) => v || '-'},
        {title: '注释', dataIndex: 'comment', render: (v: string) => v || '-'},
    ]

    const indexTableColumns = [
        {title: '名称', dataIndex: 'name', width: 200},
        {title: '类型', dataIndex: 'type', width: 100, render: (v: string) => v || '-'},
        {title: '唯一', dataIndex: 'unique', width: 60, render: (v: boolean) => (v ? '是' : '否')},
        {title: '列', dataIndex: 'columns', render: (v: string[]) => v.join(', ')},
    ]

    return (
        <div style={{height: '100%', display: 'flex', flexDirection: 'column', gap: 8}}>
            <Space>
                <Button icon={<ReloadOutlined/>} onClick={() => void reload()} loading={loading}>刷新</Button>
                {!isView && (
                    <Button onClick={() => setDesignerOpen(true)}>修改表</Button>
                )}
                <Typography.Text type="secondary">
                    {tableName}{isView ? '（视图）' : ''}
                </Typography.Text>
            </Space>
            <Tabs
                className="fill-tabs fill-tabs-grow"
                activeKey={view}
                onChange={onView}
                size="small"
                items={[
                    {
                        key: 'cols', label: `列 (${info.columns.length})`,
                        children: (
                            <div style={{height: '100%', overflow: 'auto'}}>
                                <Table size="small" rowKey="name" pagination={false}
                                       columns={colTableColumns} dataSource={info.columns}/>
                            </div>
                        ),
                    },
                    {
                        key: 'index', label: `索引 (${info.indexes.length})`,
                        children: (
                            <div style={{height: '100%', overflow: 'auto'}}>
                                <Table size="small" rowKey="name" pagination={false}
                                       columns={indexTableColumns} dataSource={info.indexes}/>
                            </div>
                        ),
                    },
                    {
                        key: 'ddl', label: 'DDL',
                        children: (
                            <div style={{height: '100%', overflow: 'auto'}}>
                                <Button
                                    size="small" icon={<CopyOutlined/>} style={{marginBottom: 8}}
                                    onClick={() => {
                                        void navigator.clipboard.writeText(info.ddl)
                                        message.success('已复制')
                                    }}
                                >
                                    复制
                                </Button>
                                <pre className="sql-preview" style={{maxHeight: 'none', whiteSpace: 'pre-wrap'}}>
                                    {info.ddl}
                                </pre>
                            </div>
                        ),
                    },
                    {
                        key: 'data', label: '数据',
                        children: (
                            <DataGrid dsId={dsId} dbName={dbName} tableName={tableName} mysql={mysql}
                                      pkCols={info.columns.filter(c => c.key === 'PRI').map(c => c.name)}
                                      colTypes={Object.fromEntries(info.columns.map(c => [c.name, c.type]))}/>
                        ),
                    },
                ]}
            />
            {!isView && (
                <TableDesigner
                    open={designerOpen}
                    mysql={mysql}
                    alter
                    dsId={dsId}
                    dbName={dbName}
                    table={tableName}
                    columns={info.columns}
                    onCancel={() => setDesignerOpen(false)}
                    onSaved={() => {
                        setDesignerOpen(false)
                        void reload()
                        onSchemaChanged()
                    }}
                />
            )}
        </div>
    )
}
