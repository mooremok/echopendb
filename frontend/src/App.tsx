import {useCallback, useEffect, useRef, useState} from 'react'
import type {PointerEvent as ReactPointerEvent} from 'react'
import {Alert, Layout, Typography, App as AntApp} from 'antd'
import {DatabaseOutlined, RobotOutlined} from '@ant-design/icons'
import {api, DataSource, errMsg} from './api'
import type {SQLKind} from './sqlTemplates'
import ObjectTree from './components/ObjectTree'
import DataSourceModal from './components/DataSourceModal'
import Workbench from './components/Workbench'
import type {WorkbenchHandle} from './components/Workbench'

const {Sider, Content} = Layout

// 记住的侧栏宽度不合法时回默认值
function loadSiderWidth(): number {
    const v = Number(localStorage.getItem('siderWidth'))
    return Number.isFinite(v) && v >= 220 && v <= 560 ? v : 320
}

export default function App() {
    const {message} = AntApp.useApp()
    const [dataSources, setDataSources] = useState<DataSource[]>([])
    const [loadError, setLoadError] = useState<string | null>(null)
    const [modalOpen, setModalOpen] = useState(false)
    const [editing, setEditing] = useState<DataSource | null>(null)
    const [siderWidth, setSiderWidth] = useState<number>(loadSiderWidth)

    // 拖动过程直接写 Sider 的 DOM 样式、完全绕开 React（工作台里的 CodeMirror/结果表格
    // 扛不住每帧一次重渲染），松手才提交一次状态与 DOM 对齐。
    // Sider 的宽度由 flex/width/minWidth/maxWidth 四个内联样式共同决定，必须一起写。
    const siderRef = useRef<HTMLDivElement>(null)

    function startResize(e: ReactPointerEvent<HTMLDivElement>) {
        e.preventDefault()
        const el = siderRef.current
        if (!el) return
        const startX = e.clientX
        const startW = siderWidth
        let lastW = startW
        let raf = 0
        document.body.classList.add('sidebar-resizing')
        const apply = () => {
            raf = 0
            el.style.flex = `0 0 ${lastW}px`
            el.style.width = `${lastW}px`
            el.style.minWidth = `${lastW}px`
            el.style.maxWidth = `${lastW}px`
        }
        const move = (ev: globalThis.PointerEvent) => {
            lastW = Math.min(560, Math.max(220, startW + ev.clientX - startX))
            // rAF 合并高频 pointermove，一帧最多写一次样式
            if (raf === 0) raf = requestAnimationFrame(apply)
        }
        const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
            document.body.classList.remove('sidebar-resizing')
            if (raf !== 0) cancelAnimationFrame(raf)
            apply()
            setSiderWidth(lastW)
            localStorage.setItem('siderWidth', String(lastW))
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
    }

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

    // 传给 ObjectTree 的回调必须引用稳定（useCallback），否则 memo 失效，
    // 拖拽侧栏时每帧都会连带整棵树重渲染
    const handleDelete = useCallback(async (id: string) => {
        try {
            await api.deleteDataSource(id)
            message.success('已删除')
            await load()
        } catch (e) {
            message.error(`删除失败：${e}`)
        }
    }, [message, load])

    const handleCreate = useCallback(() => {
        setEditing(null)
        setModalOpen(true)
    }, [])

    const handleEdit = useCallback((ds: DataSource) => {
        setEditing(ds)
        setModalOpen(true)
    }, [])

    const workbenchRef = useRef<WorkbenchHandle>(null)
    // 对象树右键「生成 SQL」→ 工作台切换目标并填入模板
    const handleGenSQL = useCallback((t: { dsId: string; dbName: string; tableName: string }, kind: SQLKind) => {
        workbenchRef.current?.applyTemplate(t.dsId, t.dbName, t.tableName, kind)
    }, [])

    return (
        <Layout style={{height: '100vh'}}>
            <Sider ref={siderRef} width={siderWidth} theme="light"
                   style={{position: 'relative', borderRight: '1px solid #f0f0f0'}}>
                <div style={{height: '100%', overflow: 'auto'}}>
                    <div style={{padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8}}>
                        <DatabaseOutlined style={{color: '#1677ff'}}/>
                        <Typography.Text strong>EchoOpenDB</Typography.Text>
                    </div>
                    <div style={{padding: '0 12px 12px'}}>
                        {loadError !== null && (
                            <Alert type="error" showIcon message={loadError} style={{marginBottom: 8}}/>
                        )}
                        <ObjectTree
                            items={dataSources}
                            onCreate={handleCreate}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                            onGenSQL={handleGenSQL}
                        />
                    </div>
                </div>
                <div className="sider-resizer" onPointerDown={startResize}/>
            </Sider>
            <Content style={{overflow: 'hidden', background: '#fff', padding: 8, minHeight: 0}}>
                <Workbench ref={workbenchRef} dataSources={dataSources}/>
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
