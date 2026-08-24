import {Button, Empty, List, Popconfirm, Tag} from 'antd'
import {DeleteOutlined, EditOutlined, PlusOutlined} from '@ant-design/icons'
import {DataSource} from '../api'

interface Props {
    items: DataSource[]
    onCreate: () => void
    onEdit: (ds: DataSource) => void
    onDelete: (id: string) => void
}

export default function ConnectionPanel({items, onCreate, onEdit, onDelete}: Props) {
    return (
        <div>
            <Button type="primary" block icon={<PlusOutlined/>} onClick={onCreate}>
                新建数据源
            </Button>
            {items.length === 0 ? (
                <Empty style={{marginTop: 48}} description="暂无数据源"/>
            ) : (
                <List
                    size="small"
                    dataSource={items}
                    style={{marginTop: 8}}
                    renderItem={(ds) => (
                        <List.Item
                            actions={[
                                <Button key="edit" type="text" size="small" icon={<EditOutlined/>}
                                        onClick={() => onEdit(ds)}/>,
                                <Popconfirm
                                    key="delete"
                                    title={`删除数据源「${ds.name}」？`}
                                    description="仅删除本工具中的连接配置，不影响数据库本身"
                                    okText="删除"
                                    cancelText="取消"
                                    onConfirm={() => onDelete(ds.id)}
                                >
                                    <Button type="text" size="small" danger icon={<DeleteOutlined/>}/>
                                </Popconfirm>,
                            ]}
                        >
                            <span style={{cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis'}}
                                  onClick={() => onEdit(ds)}>
                                <Tag color={ds.type === 'mysql' ? 'blue' : 'green'}>
                                    {ds.type === 'mysql' ? 'MySQL' : 'SQLite'}
                                </Tag>
                                {ds.name}
                            </span>
                        </List.Item>
                    )}
                />
            )}
        </div>
    )
}
