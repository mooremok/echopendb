import {useCallback, useEffect, useState} from 'react'
import {Alert, Layout, Typography, App as AntApp} from 'antd'
import {DatabaseOutlined, RobotOutlined} from '@ant-design/icons'
import {api, DataSource, errMsg} from './api'
import ConnectionPanel from './components/ConnectionPanel'
import DataSourceModal from './components/DataSourceModal'

const {Sider, Content} = Layout

export default function App() {
    const {message} = AntApp.useApp()
    const [dataSources, setDataSources] = useState<DataSource[]>([])
    const [loadError, setLoadError] = useState<string | null>(null)
    const [modalOpen, setModalOpen] = useState(false)
    const [editing, setEditing] = useState<DataSource | null>(null)

    const load = useCallback(async () => {
        try {
            const list = await api.listDataSources()
            setDataSources(list)
            setLoadError(null)
        } catch (e) {
            setLoadError(errMsg(e))
        }
    }, [])

    useEffect(() => {
        load()
    }, [load])

    async function handleDelete(id: string) {
        try {
            await api.deleteDataSource(id)
            message.success('已删除')
            await load()
        } catch (e) {
            message.error(`删除失败：${e}`)
        }
    }

    return (
        <Layout style={{height: '100vh'}}>
            <Sider width={280} theme="light" style={{borderRight: '1px solid #f0f0f0', overflow: 'auto'}}>
                <div style={{padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8}}>
                    <DatabaseOutlined style={{color: '#1677ff'}}/>
                    <Typography.Text strong>EchoOpenDB</Typography.Text>
                </div>
                <div style={{padding: '0 12px 12px'}}>
                    {loadError !== null && (
                        <Alert type="error" showIcon message={loadError} style={{marginBottom: 8}}/>
                    )}
                    <ConnectionPanel
                        items={dataSources}
                        onCreate={() => {
                            setEditing(null)
                            setModalOpen(true)
                        }}
                        onEdit={(ds) => {
                            setEditing(ds)
                            setModalOpen(true)
                        }}
                        onDelete={handleDelete}
                    />
                </div>
            </Sider>
            <Content style={{overflow: 'auto', background: '#fff'}}>
                <Typography.Text type="secondary" style={{padding: 16, display: 'block'}}>
                    工作区（阶段 3 起实现：SQL 工作台、表管理）
                </Typography.Text>
            </Content>
            <Sider width={320} theme="light" style={{borderLeft: '1px solid #f0f0f0', overflow: 'auto'}}>
                <div style={{padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8}}>
                    <RobotOutlined style={{color: '#1677ff'}}/>
                    <Typography.Text strong>AI 助手</Typography.Text>
                </div>
                <Typography.Text type="secondary" style={{padding: '0 16px'}}>
                    AI 面板（阶段 6 实现）
                </Typography.Text>
            </Sider>
            <DataSourceModal
                open={modalOpen}
                initial={editing}
                onCancel={() => setModalOpen(false)}
                onSaved={async () => {
                    setModalOpen(false)
                    await load()
                }}
            />
        </Layout>
    )
}
